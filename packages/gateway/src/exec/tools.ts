/**
 * The shell as the model sees it: `bash` and the job tools. All five are thin views of the JobManager, so a command
 * that outlives its wait is not killed. Detaching doesn't by itself request a new reply.
 *
 * Results are plain text with fixed markers (`[exit code: N]`, `[still running ...]`), which say what to do next.
 */

import { defineTool, LiveDoc, type ToolExecutionResult } from "@earendil-works/pi-durable";
import { bool, int, num, obj, oneOf, opt, type Static, str } from "@earendil-works/pi-schema";
import { withdrawJob } from "../job-delivery.ts";
import { withGuidelines } from "../tool-prompt.ts";
import { trackGoalWork } from "../workflow-state.ts";
import type { JobEnd, JobInfo, JobManager, JobRead } from "./jobs.ts";
import type { ExecPolicy } from "./policy.ts";
import { sandboxVerdict } from "./sandbox.ts";

export const JOB_OUTPUT = "job_output";
export const JOB_INPUT = "job_input";
export const JOB_KILL = "job_kill";
export const JOB_LIST = "job_list";
/** Tools that only look at jobs: they never need approval and are fine while planning. */
export const JOB_READ_TOOLS = new Set([JOB_OUTPUT, JOB_LIST]);

const DEFAULT_WAIT_SECONDS = 120;
const MAX_WAIT_SECONDS = 600;
/** What one result carries; the rest stays in the job's log file. */
const RESULT_BYTES = 30 * 1024;
const RESULT_LINES = 2000;

const BASH_RESULT = obj(
	{
		output: str({ description: "Combined stdout and stderr so far: its end, as the model sees it" }),
		exitCode: opt(num({ description: "Absent while the command is still running, or when it was stopped" })),
		jobId: str({ description: "For job_output and job_kill" }),
		background: bool({ description: "The command is still running" }),
		completion: opt(
			oneOf(["collect", "steer", "notify"], {
				description: "collect: use job_output; steer: current reply only; notify: may start a later reply",
			}),
		),
	},
	{ open: true },
);

const SANDBOX_NOTE =
	"Commands run in a sandbox: they can change files only in the working directory, temporary folders and package caches, and cannot read the user's keys. When a command needs more (git push over SSH, installing something system-wide, writing elsewhere), run it again with `unsandboxed: true` and a `justification`; the user is asked. Do not use it for commands that work inside the sandbox.";
const DENIED_NOTE =
	"[sandbox: this may have failed because the sandbox blocked it. If the command needs to write outside the working directory or read protected files, run it again with unsandboxed: true and a justification.]";
const RUNNER_NOTE = "[sandbox: the sandbox could not start this command; it did not run.]";

export interface ShellHost {
	jobs: JobManager;
	/** The session a conversation belongs to, where it works and under what policy. */
	session(conversationId: unknown): {
		sessionId: string;
		branch?: string | number;
		cwd: string;
		planning?: boolean;
		quiet?: boolean;
		policy: ExecPolicy;
	};
	/** Commands are held to their policy by the operating system, so the model is told how to ask its way out. */
	sandboxed(): boolean;
	shellPath(): string | undefined;
	commandPrefix(): string | undefined;
}

/** The tail of `text` that fits a result, and a note on what was left out. */
export function clip(text: string, skippedBytes: number, logPath: string): string {
	let body = text;
	let cut = skippedBytes > 0;
	if (Buffer.byteLength(body) > RESULT_BYTES) {
		body = Buffer.from(body).subarray(-RESULT_BYTES).toString("utf8");
		// Start on a whole line.
		body = body.slice(body.indexOf("\n") + 1);
		cut = true;
	}
	const lines = body.split("\n");
	if (lines.length > RESULT_LINES) {
		body = lines.slice(-RESULT_LINES).join("\n");
		cut = true;
	}
	return cut ? `[earlier output left out; all of it is in ${logPath}]\n${body}` : body;
}

export function describeEnd(end: JobEnd): string {
	if (end.kind === "exited")
		return end.exitCode === null ? `[ended by signal ${end.signal ?? "unknown"}]` : `[exit code: ${end.exitCode}]`;
	if (end.kind === "failed") return `[could not start: ${end.message}]`;
	const who = {
		model: "job_kill",
		user: "the user",
		abort: "the user stopping this turn",
		session: "its session ending",
		shutdown: "the gateway shutting down",
	};
	return `[stopped by ${who[end.by]}]`;
}

const seconds = (job: JobInfo) => Math.max(1, Math.round(((job.endedAt ?? Date.now()) - job.startedAt) / 1000));

function report(job: JobInfo, read: JobRead | undefined, tail: string) {
	const output = clip(read?.text ?? "", read?.skippedBytes ?? 0, job.logPath).replace(/\n+$/, "");
	return [output, tail].filter(Boolean).join("\n");
}

export function createShellTools(host: ShellHost) {
	const visible = (job: JobInfo, conversationId: unknown) =>
		job.owner === undefined || job.owner === String(conversationId);
	const owned = (conversationId: unknown, id: string) => {
		const { sessionId } = host.session(conversationId);
		const job = host.jobs.get(id);
		return job?.sessionId === sessionId && visible(job, conversationId) ? job : undefined;
	};
	const unknownJob = (id: string) => ({
		isError: true,
		output: [{ type: "text" as const, text: `No job ${id} in this session. job_list shows the ones there are.` }],
	});

	const bashParameters = obj({
		command: str({ minLength: 1, description: "The command to run." }),
		timeout: opt(
			int({
				minimum: 1,
				maximum: MAX_WAIT_SECONDS,
				description: `Foreground wait in seconds (default ${DEFAULT_WAIT_SECONDS}). On expiry the command keeps running; collect it with job_output. No automatic notification.`,
			}),
		),
		tty: opt(
			bool({
				description:
					"Allocate a PTY for interactive programs. Defaults to false. Use with run_in_background to send input.",
			}),
		),
		run_in_background: opt(
			bool({ description: "Detach after a 1s startup check. By default, notify only during this reply." }),
		),
		wake_on_completion: opt(
			bool({
				description: "With run_in_background, allow a later reply only for a user-requested follow-up (default false).",
			}),
		),
		goal_wait: opt(
			bool({
				description:
					"With run_in_background during /goal, wait at the next answer for a required exit result. Not for services or PTYs.",
			}),
		),
		...(host.sandboxed()
			? {
					unsandboxed: opt(
						bool({ description: "Run outside the sandbox. The user is asked first; give a justification." }),
					),
					justification: opt(str({ description: "One sentence for the user: why this must run outside the sandbox." })),
				}
			: {}),
	});
	const bash = defineTool({
		name: "bash",
		// Purpose is presentation metadata in the assistant message. Ignore even malformed values before validation.
		prepareArguments(input) {
			const args = input as Static<typeof bashParameters> & { description?: unknown };
			if (!args || typeof args !== "object" || Array.isArray(args) || !("description" in args)) return args;
			const { description: _, ...execution } = args;
			return execution;
		},
		outputLimits: { retain: "tail" },
		// What a script gets from `tools.bash()`: a value also for a failed command, so it can look at the exit code.
		structuredOutputSchema: BASH_RESULT,
		description: [
			"Run a bash command in the working directory and return its combined stdout and stderr, then `[exit code: N]`.",
			`If still running, ${JOB_OUTPUT} waits for the result or reads new output; ${JOB_KILL} stops the job. For a REPL use tty: true with run_in_background: true and send keystrokes with ${JOB_INPUT}.`,
			"Long output is cut to its end; the result says where the whole of it is.",
			...(host.sandboxed() ? [SANDBOX_NOTE] : []),
		].join("\n"),
		parameters: bashParameters,
		async execute(args, api, ctx): Promise<ToolExecutionResult> {
			const session = host.session(api.conversationId);
			const { sessionId, cwd } = session;
			// Asked for and approved (the gate let the call through): this one command runs under no restriction.
			const policy: ExecPolicy =
				session.policy.mode !== "read-only" && !session.planning && (args as { unsandboxed?: boolean }).unsandboxed
					? { ...session.policy, mode: "full-access" }
					: session.policy;
			const prefix = session.policy.mode === "read-only" || session.planning ? undefined : host.commandPrefix()?.trim();
			const job = host.jobs.start({
				sessionId,
				command: prefix ? `${prefix}\n${args.command}` : args.command,
				cwd,
				policy,
				shellPath: host.shellPath(),
				callId: api.callId,
				owner: String(api.conversationId),
				branch: session.branch,
				displayCommand: args.command,
				tty: args.tty,
			});
			// Output shows as it comes; the Harness keeps the end of it within the tool's limits.
			const stop = host.jobs.follow(job.id, (text) => api.output(text));
			const say = (line: string) =>
				api.output(`${api.retainedOutput().text.endsWith("\n") || !api.retainedOutput().text ? "" : "\n"}${line}\n`);
			try {
				// A background command that fails at once (a typo, a missing program) should say so here, not in a later notice.
				const wait = args.run_in_background ? 1000 : (args.timeout ?? DEFAULT_WAIT_SECONDS) * 1000;
				await host.jobs.wait(job.id, wait, ctx.abortSignal, "foreground");
				const moved = host.jobs.requested(job.id);
				const requested = args.run_in_background || moved;
				// Read before the final end check: an exit during this await still belongs to the foreground.
				const submission =
					requested && !ctx.abortSignal?.aborted && !host.jobs.get(job.id)?.end
						? (await api.snapshot(LiveDoc, api.conversationId, ctx))?.run?.inputs[0]
						: undefined;
				let now = host.jobs.get(job.id) ?? job;
				if (!now.end && ctx.abortSignal?.aborted && !args.run_in_background && !moved) {
					// The user stopped the turn while it waited on this command: the command goes with it.
					host.jobs.kill(job.id, "abort");
					await host.jobs.wait(job.id, 2000);
					now = host.jobs.get(job.id) ?? now;
				}
				if (api.retainedOutput().truncated)
					api.diagnostic({ severity: "info", code: "full_output", message: `Full output: ${now.logPath}` });
				if (now.end) {
					say(describeEnd(now.end));
					const exitCode = now.end.kind === "exited" ? now.end.exitCode : null;
					const verdict = now.sandboxed ? sandboxVerdict(api.retainedOutput().text, exitCode) : undefined;
					if (verdict === "denied")
						say(
							policy.mode === "read-only" ? "[sandbox: This command is restricted to read-only access.]" : DENIED_NOTE,
						);
					if (verdict === "runner") say(RUNNER_NOTE);
					return {
						isError: now.end.kind !== "exited" || exitCode !== 0,
						details: { jobId: job.id, background: false, exitCode },
						structuredOutput: {
							output: api.retainedOutput().text,
							...(exitCode === null ? {} : { exitCode }),
							jobId: job.id,
							background: false,
						},
					};
				}
				const beforeNotice = api.retainedOutput().text;
				// A subagent reports through its own result, never by waking its parent with a shell exit.
				const goalWait = args.run_in_background && args.goal_wait && !args.tty && session.quiet;
				const wake = args.run_in_background && args.wake_on_completion && !session.quiet;
				const completion =
					!requested || session.branch !== api.conversationId ? "collect" : goalWait || wake ? "notify" : "steer";
				host.jobs.markBackground(job.id, completion, session.quiet, submission);
				if (completion === "notify" && goalWait) await trackGoalWork(api, { kind: "job", id: job.id }, ctx);
				say(
					requested
						? `[running in the background as job ${job.id}]`
						: `[still running after ${seconds(now)}s; job ${job.id}]`,
				);
				const collect = `${JOB_OUTPUT} with job_id: "${job.id}" and wait_seconds: ${DEFAULT_WAIT_SECONDS}`;
				say(
					completion === "notify"
						? `Completion will be reported unless you collect it first. To wait, use ${collect}.`
						: completion === "steer"
							? `Completion can join this reply only. For required results wait with ${collect}.`
							: `No automatic notification. To collect the result, use ${collect}.`,
				);
				if (args.tty) say(`Interactive PTY: ${JOB_INPUT} sends literal characters. Include a newline to submit.`);
				else if (/(?:\[[yn]\/[yn]\]|\(yes\/no\)|password:|press (?:any key|enter))\s*[:?]?\s*$/i.test(beforeNotice))
					say("This command may be waiting for input. Stop it and retry with non-interactive flags or tty: true.");
				return {
					details: { jobId: job.id, background: true, completion, exitCode: null },
					structuredOutput: { output: api.retainedOutput().text, jobId: job.id, background: true, completion },
				};
			} finally {
				stop();
			}
		},
	});

	const jobOutput = defineTool({
		name: JOB_OUTPUT,
		description:
			"Collect new output and status from a running or recently finished command. Set `wait_seconds` to wait for exit instead of polling. Collecting a result cancels its queued notification.",
		parameters: obj({
			job_id: str({ minLength: 1 }),
			wait_seconds: opt(int({ minimum: 1, maximum: MAX_WAIT_SECONDS })),
		}),
		async execute(args, api, ctx) {
			const job = owned(api.conversationId, args.job_id);
			if (!job) return unknownJob(args.job_id);
			if (args.wait_seconds) await host.jobs.wait(job.id, args.wait_seconds * 1000, ctx.abortSignal, "output");
			const now = host.jobs.get(job.id) ?? job;
			const tail = now.end ? describeEnd(now.end) : `[still running, ${seconds(now)}s so far]`;
			const read = await host.jobs.collect(job.id, () =>
				api.commit((tx) => withdrawJob(tx, api.conversationId, job.id), ctx),
			);
			return { output: [{ type: "text", text: report(now, read, tail) || tail }] };
		},
	});

	const jobInput = defineTool({
		name: JOB_INPUT,
		description:
			"Send literal text or control characters to your running background PTY (bash with tty: true). Include a newline to submit. Read the response with job_output. Do not send secrets.",
		parameters: obj({ job_id: str({ minLength: 1 }), chars: str({ minLength: 1 }) }),
		async execute(args, api) {
			const job = owned(api.conversationId, args.job_id);
			if (!job || job.owner !== String(api.conversationId)) return unknownJob(args.job_id);
			const session = host.session(api.conversationId);
			if (session.planning || session.policy.mode === "read-only")
				return {
					isError: true,
					output: [{ type: "text" as const, text: "Terminal input is disabled in read-only and Plan Mode." }],
				};
			try {
				host.jobs.input(job.id, args.chars);
				return { output: [{ type: "text" as const, text: `Input sent to job ${job.id}.` }] };
			} catch (error) {
				return {
					isError: true,
					output: [{ type: "text" as const, text: error instanceof Error ? error.message : String(error) }],
				};
			}
		},
	});
	const jobKill = defineTool({
		name: JOB_KILL,
		description: "Stop a background job and everything it started.",
		parameters: obj({ job_id: str({ minLength: 1 }) }),
		async execute(args, api) {
			const job = owned(api.conversationId, args.job_id);
			if (!job) return unknownJob(args.job_id);
			if (job.end)
				return { output: [{ type: "text", text: `Job ${job.id} had already ended. ${describeEnd(job.end)}` }] };
			host.jobs.kill(job.id, "model");
			await host.jobs.wait(job.id, 3000);
			return { output: [{ type: "text", text: report(job, host.jobs.read(job.id), `[job ${job.id} stopped]`) }] };
		},
	});

	const jobList = defineTool({
		name: JOB_LIST,
		description:
			"List this conversation's running and recently finished background jobs, including uncollected results.",
		parameters: obj({}),
		async execute(_args, api) {
			const { sessionId } = host.session(api.conversationId);
			const jobs = host.jobs.list(sessionId).filter((job) => job.background && visible(job, api.conversationId));
			const lines = jobs.map((job) => {
				const status = job.end ? describeEnd(job.end) : `[running, ${seconds(job)}s; ${job.completion}]`;
				const label = (job.displayCommand ?? job.command).trimEnd().split("\n").at(-1)?.slice(0, 120);
				return `${job.id}  ${job.tty ? "[tty] " : ""}${status}${job.uncollected ? " [uncollected]" : ""}  ${label}`;
			});
			return { output: [{ type: "text", text: lines.join("\n") || "No background jobs." }] };
		},
	});

	return [
		withGuidelines(
			bash,
			"Use file editing tools instead of shell redirects or scripts for manual edits so changes appear in turn review. For generators and formatters, check and report the affected files.",
			"Run bash commands with non-interactive flags when possible. Do not detach with & or nohup. Use job_output to finish a pending check rather than rerunning it. Verify exit codes before reporting success.",
		),
		jobOutput,
		jobInput,
		jobKill,
		jobList,
	];
}

/** What a session is told when a job it left running ends. */
export function endNotice(job: JobInfo, read: JobRead | undefined): string {
	const output = read ? read.text.replace(/\n+$/, "") : `Read the output with ${JOB_OUTPUT} (job_id: "${job.id}").`;
	const label = (job.displayCommand ?? job.command).trimEnd().split("\n").at(-1)?.slice(0, 120);
	const head = `[background job ${job.id} ended after ${seconds(job)}s] ${job.end ? describeEnd(job.end) : ""}\n$ ${label}`;
	return output ? `${head}\n${output}` : head;
}
