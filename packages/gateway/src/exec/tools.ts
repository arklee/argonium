/**
 * The shell as the model sees it: `bash` and the job tools. All five are thin views of the JobManager, so a command
 * that outlives its wait is not killed: it goes on as a background job, and its end is told to the session.
 *
 * Results are plain text with fixed markers (`[exit code: N]`, `[still running ...]`), which say what to do next.
 */

import { defineTool } from "@earendil-works/pi-durable";
import { bool, int, num, obj, opt, type Static, str } from "@earendil-works/pi-schema";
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
		background: bool({ description: "The command is still running as a background job" }),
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
	const owned = (conversationId: unknown, id: string) => {
		const { sessionId } = host.session(conversationId);
		const job = host.jobs.get(id);
		return job?.sessionId === sessionId ? job : undefined;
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
				description: `Seconds to wait before the command goes on in the background. Default ${DEFAULT_WAIT_SECONDS}.`,
			}),
		),
		tty: opt(
			bool({
				description:
					"Allocate a PTY for interactive programs. Defaults to false. Use with run_in_background to send input.",
			}),
		),
		run_in_background: opt(bool({ description: "Start the command as a background job and return at once." })),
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
			`A command still running after \`timeout\` seconds (default ${DEFAULT_WAIT_SECONDS}) is not stopped: it becomes a background job, and you are told when it ends. Set \`run_in_background\` for dev servers, watchers and other commands that do not end by themselves, or to keep working during a long build or test run; do not use \`&\` or \`nohup\` for that.`,
			`Read a job's new output with ${JOB_OUTPUT}, stop it with ${JOB_KILL}. Prefer non-interactive flags. For a REPL use tty: true with run_in_background: true and send keystrokes with ${JOB_INPUT}.`,
			"Long output is cut to its end; the result says where the whole of it is.",
			...(host.sandboxed() ? [SANDBOX_NOTE] : []),
		].join("\n"),
		parameters: bashParameters,
		async execute(args, api, ctx) {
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
				host.jobs.markBackground(job.id);
				say(
					args.run_in_background || moved
						? `[running in the background as job ${job.id}]`
						: `[still running after ${seconds(now)}s; moved to background job ${job.id}]`,
				);
				say(`You will be told when it ends. ${JOB_OUTPUT} reads its new output, ${JOB_KILL} stops it.`);
				if (args.tty) say(`Interactive PTY: ${JOB_INPUT} sends literal characters. Include a newline to submit.`);
				else if (/(?:\[[yn]\/[yn]\]|\(yes\/no\)|password:|press (?:any key|enter))\s*[:?]?\s*$/i.test(beforeNotice))
					say("This command may be waiting for input. Stop it and retry with non-interactive flags or tty: true.");
				return {
					details: { jobId: job.id, background: true, exitCode: null },
					structuredOutput: { output: api.retainedOutput().text, jobId: job.id, background: true },
				};
			} finally {
				stop();
			}
		},
	});

	const jobOutput = defineTool({
		name: JOB_OUTPUT,
		description:
			"Read what a background job has printed since you last read it, and whether it is still running. With `wait_seconds`, wait up to that long for the job to end first; use it instead of calling again and again.",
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
			return { output: [{ type: "text", text: report(now, host.jobs.read(job.id), tail) || tail }] };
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
		description: "List this session's background jobs: running ones and those that ended recently.",
		parameters: obj({}),
		async execute(_args, api) {
			const { sessionId } = host.session(api.conversationId);
			const jobs = host.jobs.list(sessionId).filter((job) => job.background);
			const lines = jobs.map(
				(job) =>
					`${job.id}  ${job.tty ? "[tty] " : ""}${job.end ? describeEnd(job.end) : `[running, ${seconds(job)}s]`}  ${job.command.split("\n").at(-1)?.slice(0, 120)}`,
			);
			return { output: [{ type: "text", text: lines.join("\n") || "No background jobs." }] };
		},
	});

	return [bash, jobOutput, jobInput, jobKill, jobList];
}

/** What a session is told when a job it left running ends. */
export function endNotice(job: JobInfo, read: JobRead | undefined): string {
	const output = clip(read?.text ?? "", read?.skippedBytes ?? 0, job.logPath).replace(/\n+$/, "");
	const head = `[background job ${job.id} ended after ${seconds(job)}s] ${job.end ? describeEnd(job.end) : ""}\n$ ${job.command.split("\n").at(-1)}`;
	return output ? `${head}\n${output}` : head;
}
