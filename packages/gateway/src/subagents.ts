/**
 * Subagents: a task handed to another conversation, which works on it alone and reports back.
 *
 * A subagent is background work of its session, like a job (exec/jobs.ts), and lives by the same rules: it belongs
 * to the session, not to the call or the reply that started it; when it ends the session is told, unless the user
 * stopped the reply, in which case the note waits for their next message; it goes when its session goes. Unlike a
 * process it survives a restart: its conversation is durable and picks up where it was, and `resume()` waits for it
 * again.
 *
 * What is kept: one record per subagent in the session's index entry, written when it starts and when a round ends.
 * The record is what clients see (`SessionState.subagents`); its conversation holds the transcript.
 */

import { randomBytes } from "node:crypto";
import type { SubagentRecord } from "@argonium/shared";
import { DEFAULT_MAX_TURNS } from "./agents.ts";
import type { DurableView } from "./project.ts";
import { textOf } from "./project.ts";
import type { Worktree } from "./worktrees.ts";

/** Running at once per session, unless Settings say otherwise. More are refused: the model does the work itself, or waits for one to end. */
export const MAX_RUNNING = 8;
/** What a notice carries of a report; the whole of it is read with get_subagent_result. */
const NOTICE_REPORT_CHARS = 8000;
const PREVIEW_CHARS = 300;
/** Turns past its limit a subagent gets to write its report before it is stopped. */
const GRACE_TURNS = 3;

/** The type a subagent is started as (agents.ts), as far as running it goes. */
export interface AgentSpec {
	name: string;
	readOnly: boolean;
	systemPrompt: string;
	tools?: string[];
	maxTurns?: number;
	displayName?: string;
	color?: string;
}

/** What the index keeps of a subagent: the record clients see, and what finds its conversation and report again. */
export interface StoredSubagent extends SubagentRecord {
	conversationId: number | string;
	/** The last round's whole report. */
	result?: string;
	/** Of its type, as it was when it started: a type edited later does not change one that is running. */
	readOnly?: boolean;
	systemPrompt?: string;
	tools?: string[];
	/** What the last round left in its worktree, for the model. */
	worktreeLeft?: string;
	/** Its own git worktree, when it was started with one and that could be made (worktrees.ts). */
	worktree?: Worktree;
	/** How many replies its conversation held when the round began: the round's turns are counted from there. */
	turnBase?: number;
	startKey?: string;
	/** What a later round was started with; the first round's is `prompt`. */
	roundPrompt?: string;
}

interface Conversation {
	id: unknown;
	submit(draft: object, context: unknown): Promise<{ wait(context: unknown): Promise<{ status: string }> }>;
	abort(context: unknown): Promise<unknown>;
	watch(context: unknown, options: object): Promise<{ value: unknown; stop(): Promise<void> }>;
}

export interface SubagentHost {
	context: unknown;
	/** A new conversation for a subagent of `sessionId`, with the model its parent runs on. */
	/**
	 * With `forkAt`, it starts from the session's conversation as it was before the call of that id, if there is a
	 * before. With `worktree`, in a git worktree of that name, if one can be made; `note` says why not.
	 */
	create(
		sessionId: string,
		options: { model: unknown; thinking?: string; tools?: string[]; forkAt?: string; worktree?: string },
	): Promise<{ conversation: Conversation; forked: boolean; worktree?: Worktree; note?: string }>;
	/** What it left in its worktree, in words for the model; a worktree with nothing in it is removed. */
	settleWorktree(worktree: Worktree): string;
	ensureWorktree(worktree: Worktree): void;
	conversation(id: number | string): Promise<Conversation | undefined>;
	stored(sessionId: string): StoredSubagent[];
	/** Write the session's subagents; `child` also makes the conversation answer to the session's permissions. */
	store(
		sessionId: string,
		subagents: StoredSubagent[],
		child?: {
			conversationId: number | string;
			readOnly: boolean;
			tools?: string[];
			cwd?: string;
			id: string;
			name: string;
		},
	): Promise<void>;
	sessions(): string[];
	/** How many of a session's may run at once. */
	limit(): number;
	/** Tell the session's model something, once per `requestId`. Without `wake` it is only written down. */
	tell(sessionId: string, text: string, wake: boolean, requestId: string, subagentId: string): Promise<void>;
	/** The user stopped the reply: nothing starts one until they speak again. */
	quiet(sessionId: string): boolean;
	/** Calls of this conversation waiting for the user are moot. */
	dropApprovals(sessionId: string, conversationId: number | string): void;
	waitingApproval(conversationId: number | string): boolean;
	changed(sessionId: string): void;
	log(...parts: unknown[]): void;
}

/** A subagent's part of its system prompt: the rules every one gets, then what its type says. */
export const subagentPrompt = (record: Pick<StoredSubagent, "readOnly" | "systemPrompt">) =>
	[subagentRules(record.readOnly === true), ...(record.systemPrompt ? [record.systemPrompt] : [])].join("\n\n");

/** What a subagent is told about being one, in its system prompt. */
export const subagentRules = (readOnly: boolean) =>
	[
		"You are a subagent. Another agent handed you one task and will see only your final report, not this conversation.",
		"",
		"- Nobody answers questions while you work. Where the task is unclear, take the most reasonable reading, go on, and say which you took.",
		"- Do the task yourself; you cannot start subagents.",
		readOnly
			? "- Only read: gather what is asked for and report what you found. Change no files and nothing in the repository."
			: "- Others may be changing this repository at the same time. Touch only what the task gives you, and prefer looking at git over committing or switching branches unless told to.",
		"- Your permissions are fixed. When a call is refused, do not try it again in other words: say in your report what was blocked.",
		"",
		"End with a short report, in the language of the task, that is not a question:",
		"1. Status: done, partly done, or blocked.",
		"2. What you found or changed: paths, one line each.",
		"3. What you checked: the commands you ran and how they went.",
		"4. What is left, or needs the other agent's decision.",
		"Keep it under about 15 lines. Give paths and conclusions, not logs or whole files.",
	].join("\n");

const publicOf = (
	{ conversationId: _c, result: _r, ...record }: StoredSubagent,
	waitingApproval: boolean,
): SubagentRecord => ({
	...record,
	...(waitingApproval && record.status === "running" ? { waitingApproval: true } : {}),
});

export function createSubagents(host: SubagentHost) {
	const waiters = new Map<string, Set<() => void>>();
	/** Rounds this process is waiting on. */
	const attached = new Set<string>();
	const stopping = new Set<string>();
	/** Someone is waiting for the result with a tool: it gets the report there, not in a notice as well. */
	const awaited = new Set<string>();

	const find = (sessionId: string, target: string) => {
		const wanted = target.trim().toLowerCase();
		const all = host.stored(sessionId);
		return (
			all.find((record) => record.id === wanted) ?? all.findLast((record) => record.handle.toLowerCase() === wanted)
		);
	};
	const write = async (sessionId: string, record: StoredSubagent, child?: Parameters<SubagentHost["store"]>[2]) => {
		const all = host.stored(sessionId);
		const at = all.findIndex((other) => other.id === record.id);
		await host.store(sessionId, at === -1 ? [...all, record] : all.with(at, record), child);
		host.changed(sessionId);
	};
	const handleFor = (sessionId: string, agent: string, name?: string) => {
		const taken = new Set(host.stored(sessionId).map((record) => record.handle.toLowerCase()));
		const base =
			(name?.trim() || agent)
				.toLowerCase()
				.replace(/[^a-z0-9-]+/g, "-")
				.replace(/^-+|-+$/g, "") || agent;
		if (!taken.has(base)) return base;
		for (let n = 2; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
	};

	/** Wait for the round to end, then record how it went and tell whoever is owed the report. */
	const follow = async (sessionId: string, id: string) => {
		const key = `${sessionId}:${id}`;
		if (attached.has(key)) return;
		attached.add(key);
		try {
			const started = find(sessionId, id);
			if (started?.status !== "running") return;
			const conversation = await host.conversation(started.conversationId);
			if (!conversation) throw new Error("its conversation is gone");
			if (started.worktree && started.round > 1) host.ensureWorktree(started.worktree);
			const read = async () => {
				const watch = await conversation.watch(host.context, { min: 5000, max: 10000 });
				const value = watch.value as DurableView;
				await watch.stop();
				return value;
			};
			const repliesIn = (value: DurableView) => value.entries.filter((entry) => entry.kind === "pi.assistant").length;
			let base = started.turnBase;
			if (base === undefined) {
				base = repliesIn(await read());
				await write(sessionId, { ...started, turnBase: base });
			}
			// The same request id finds the same submission again: after a restart this waits, and sends nothing twice.
			const submission = await conversation.submit(
				{
					type: "input",
					content:
						started.round > 1
							? (started.roundPrompt ?? started.prompt)
							: started.inheritContext
								? // Its instructions are the session's, word for word, so the provider's cache of them holds: what
									// it is told about being a subagent comes with the task.
									`${subagentPrompt(started)}\n\nEverything above is the conversation you were split off from, for what it tells you. Do not continue it: do this task.\n\nYour task:\n${started.prompt}`
								: started.prompt,
					requestId: `subagent:${id}:${started.round}`,
				},
				host.context,
			);
			// A round has so many turns. At the limit it is told to stop and report; if it goes on regardless, it is stopped.
			const limit = started.maxTurns ?? DEFAULT_MAX_TURNS;
			let over: "told" | "stopped" | undefined;
			let ended = false;
			const guard = (async () => {
				while (!ended) {
					await new Promise((resolve) => setTimeout(resolve, 1000));
					if (ended) return;
					const turns = repliesIn(await read()) - base;
					if (turns >= limit + GRACE_TURNS) {
						over = "stopped";
						await conversation.abort(host.context);
						return;
					}
					if (turns >= limit && !over) {
						over = "told";
						await conversation.submit(
							{
								type: "input",
								content: `[You have used your ${limit} turns. Stop working now and write your final report: what is done, what is not, and what you found.]`,
								whenBusy: "steer",
								requestId: `subagent:${id}:${started.round}:limit`,
							},
							host.context,
						);
					}
				}
			})().catch((error) => host.log(`subagent ${id}: turn limit:`, error));
			await submission.wait(host.context);
			// Something said to it while it worked is answered in the same run: the round ends when it is idle.
			let view: DurableView;
			for (;;) {
				view = await read();
				if ((view.docs["pi.live"] as { run?: unknown } | undefined)?.run === undefined) break;
				await new Promise((resolve) => setTimeout(resolve, 300));
			}
			ended = true;
			await guard;
			const last = view.entries.findLast((entry) => entry.kind === "pi.assistant")?.model?.at(-1);
			const report = textOf(last?.content).trim();
			const stopped = stopping.delete(key) || over === "stopped" || last?.stopReason === "aborted";
			const failed = !stopped && (last?.stopReason === "error" || !report);
			const record = find(sessionId, id) ?? started;
			const background = record.mode === "background";
			const wasRead = awaited.delete(key);
			const limitNote =
				over === "stopped"
					? `Stopped at the turn limit (${limit} turns).`
					: over === "told"
						? `Told to wrap up at the turn limit (${limit} turns).`
						: undefined;
			const left = record.worktree ? host.settleWorktree(record.worktree) : undefined;
			const closed: StoredSubagent = {
				...record,
				turns: repliesIn(view) - base,
				...(limitNote ? { notes: [...(record.notes ?? []), limitNote] } : {}),
				...(left ? { worktreeLeft: left } : {}),
				status: stopped ? "stopped" : failed ? "failed" : "completed",
				endedAt: Date.now(),
				toolUses: view.entries.filter((entry) => entry.kind === "pi.tool-result").length,
				...(report ? { result: report, resultPreview: report.slice(0, PREVIEW_CHARS) } : {}),
				...(failed ? { error: last?.errorMessage ?? "It ended without a report." } : {}),
				delivery: !background ? "inline" : wasRead ? "read" : host.quiet(sessionId) ? "held" : "delivered",
			};
			host.dropApprovals(sessionId, record.conversationId);
			await write(sessionId, closed);
			// One the model stopped itself needs no telling; one the user stopped is noted, like a stopped job.
			if (background && !wasRead && !(stopped && stoppedBy.get(key) === "model"))
				await host.tell(
					sessionId,
					noticeOf(closed),
					closed.delivery === "delivered" && (!stopped || over === "stopped"),
					`subagent:${id}:${closed.round}:done`,
					id,
				);
			stoppedBy.delete(key);
		} catch (error) {
			host.log(`subagent ${id} of ${sessionId}:`, error);
			const record = find(sessionId, id);
			if (record?.status === "running")
				await write(sessionId, {
					...record,
					status: "failed",
					endedAt: Date.now(),
					error: error instanceof Error ? error.message : String(error),
				}).catch(() => undefined);
		} finally {
			attached.delete(key);
			for (const waiter of waiters.get(key) ?? []) waiter();
			waiters.delete(key);
		}
	};
	const stoppedBy = new Map<string, "model" | "user">();

	return {
		/** Start one. The same tool call starts the same subagent: a call run again after a restart finds it. */
		async start(options: {
			sessionId: string;
			prompt: string;
			description?: string;
			agent: AgentSpec;
			name?: string;
			toolCallId?: string;
			background: boolean;
			model: unknown;
			/** "provider/id", for people to see. */
			modelLabel?: string;
			/** Start from what the session's conversation holds, instead of from nothing. Needs `toolCallId`. */
			inheritContext?: boolean;
			notes?: string[];
			maxTurns?: number;
			/** Work in a git worktree of its own. */
			worktree?: boolean;
			/** `mention`: the user started it from the composer. */
			origin?: "tool" | "mention";
			/** Starting twice with the same key starts one. */
			startKey?: string;
			thinking?: string;
		}): Promise<StoredSubagent> {
			const { sessionId } = options;
			const existing = host
				.stored(sessionId)
				.find(
					(record) =>
						(options.toolCallId !== undefined && record.toolCallId === options.toolCallId) ||
						(options.startKey !== undefined && record.startKey === options.startKey),
				);
			if (existing) {
				void follow(sessionId, existing.id);
				return existing;
			}
			const running = host.stored(sessionId).filter((record) => record.status === "running").length;
			if (running >= host.limit())
				throw new Error(
					`${running} subagents are already running, which is the limit. Do this task yourself, or wait for one to finish.`,
				);
			const { agent } = options;
			const id = randomBytes(4).toString("hex").slice(0, 6);
			const handle = handleFor(sessionId, agent.name, options.name);
			const {
				conversation,
				forked,
				worktree,
				note: worktreeNote,
			} = await host.create(sessionId, {
				...(options.worktree ? { worktree: `${handle}-${id}` } : {}),
				model: options.model,
				...(options.thinking ? { thinking: options.thinking } : {}),
				...(agent.tools ? { tools: agent.tools } : {}),
				...(options.inheritContext && options.toolCallId ? { forkAt: options.toolCallId } : {}),
			});
			const notes = [
				...(options.notes ?? []),
				...(options.inheritContext && !forked
					? ["There was nothing to inherit yet: it started from the task alone."]
					: []),
				...(worktree ? [`Works in its own worktree ${worktree.path}, on branch ${worktree.branch}.`] : []),
				...(worktreeNote ? [worktreeNote] : []),
			];
			const now = Date.now();
			const record: StoredSubagent = {
				id,
				handle,
				...(worktree ? { worktree } : {}),
				agent: agent.name,
				...(agent.displayName ? { agentDisplayName: agent.displayName } : {}),
				...(agent.color ? { agentColor: agent.color } : {}),
				...(options.modelLabel ? { model: options.modelLabel } : {}),
				...(options.thinking ? { thinkingLevel: options.thinking } : {}),
				readOnly: agent.readOnly,
				maxTurns: options.maxTurns ?? agent.maxTurns ?? DEFAULT_MAX_TURNS,
				...(forked ? {} : { turnBase: 0 }),
				origin: options.origin ?? "tool",
				...(options.startKey ? { startKey: options.startKey } : {}),
				...(agent.systemPrompt ? { systemPrompt: agent.systemPrompt } : {}),
				...(agent.tools ? { tools: agent.tools } : {}),
				description: options.description?.trim() || options.prompt.trim().split(/\s+/).slice(0, 5).join(" "),
				prompt: options.prompt,
				...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
				mode: options.background ? "background" : "foreground",
				status: "running",
				round: 1,
				inheritContext: forked,
				...(notes.length ? { notes } : {}),
				createdAt: now,
				startedAt: now,
				conversationId: conversation.id as number | string,
			};
			await write(sessionId, record, {
				conversationId: record.conversationId,
				readOnly: agent.readOnly,
				...(agent.tools ? { tools: agent.tools } : {}),
				...(worktree ? { cwd: worktree.cwd } : {}),
				id: record.id,
				name: `${record.handle}: ${record.description}`,
			});
			void follow(sessionId, record.id);
			return record;
		},

		/** Resolves when the subagent's round has ended, or `signal` fired. */
		settled(sessionId: string, id: string, signal?: AbortSignal): Promise<void> {
			const record = find(sessionId, id);
			if (record?.status !== "running" || signal?.aborted) return Promise.resolve();
			const key = `${sessionId}:${record.id}`;
			void follow(sessionId, record.id);
			return new Promise((resolve) => {
				const done = () => {
					signal?.removeEventListener("abort", done);
					waiters.get(key)?.delete(done);
					resolve();
				};
				if (!waiters.has(key)) waiters.set(key, new Set());
				waiters.get(key)!.add(done);
				signal?.addEventListener("abort", done, { once: true });
			});
		},

		/** The model is waiting for this one's result with a tool call. */
		expect(sessionId: string, id: string) {
			awaited.add(`${sessionId}:${id}`);
		},

		find,

		/** Stop a running one, or with no target every running one. Returns how many were stopped. */
		async stop(sessionId: string, target: string | undefined, by: "model" | "user"): Promise<number> {
			const targets = target === undefined ? host.stored(sessionId) : [find(sessionId, target)];
			let stopped = 0;
			for (const record of targets) {
				if (record?.status !== "running") continue;
				const key = `${sessionId}:${record.id}`;
				stopping.add(key);
				stoppedBy.set(key, by);
				const conversation = await host.conversation(record.conversationId);
				await conversation?.abort(host.context);
				stopped++;
			}
			return stopped;
		},

		/**
		 * Say something to one: a running one takes it after its current tool; one that has ended starts another
		 * round with it, in the same conversation, so it remembers what it did.
		 */
		async steer(sessionId: string, target: string, text: string, requestId: string): Promise<"steered" | "resumed"> {
			const record = find(sessionId, target);
			if (!record) throw new Error(`No subagent ${target} in this session.`);
			if (record.status === "running") {
				const conversation = await host.conversation(record.conversationId);
				if (!conversation) throw new Error("its conversation is gone");
				await conversation.submit(
					{ type: "input", content: text, whenBusy: "steer", requestId: `subagent:${record.id}:steer:${requestId}` },
					host.context,
				);
				return "steered";
			}
			const running = host.stored(sessionId).filter((other) => other.status === "running").length;
			if (running >= host.limit())
				throw new Error(`${running} subagents are already running, which is the limit. Wait for one to finish.`);
			const { endedAt: _e, error: _x, delivery: _d, turnBase: _b, turns: _n, ...kept } = record;
			await write(sessionId, {
				...kept,
				status: "running",
				mode: "background",
				round: record.round + 1,
				roundPrompt: text,
				startedAt: Date.now(),
			});
			void follow(sessionId, record.id);
			return "resumed";
		},

		/** Stop waiting for foreground ones: they go on in the background, and report like any other. */
		async background(sessionId: string, target?: string): Promise<number> {
			const targets = target === undefined ? host.stored(sessionId) : [find(sessionId, target)];
			let moved = 0;
			for (const record of targets) {
				if (record?.status !== "running" || record.mode !== "foreground") continue;
				await write(sessionId, { ...record, mode: "background" });
				for (const waiter of [...(waiters.get(`${sessionId}:${record.id}`) ?? [])]) waiter();
				moved++;
			}
			return moved;
		},

		/** Reports that waited because the user had stopped the reply: marked as given. Returns their subagents. */
		async takeHeld(sessionId: string): Promise<StoredSubagent[]> {
			const held = host.stored(sessionId).filter((record) => record.delivery === "held");
			if (held.length === 0) return [];
			await host.store(
				sessionId,
				host
					.stored(sessionId)
					.map((record) => (record.delivery === "held" ? { ...record, delivery: "delivered" } : record)),
			);
			host.changed(sessionId);
			return held;
		},

		list(sessionId: string): SubagentRecord[] {
			return host.stored(sessionId).map((record) => publicOf(record, host.waitingApproval(record.conversationId)));
		},

		/** After a start: wait again for what was running when the gateway went down. Its conversation went on by itself. */
		resume() {
			for (const sessionId of host.sessions())
				for (const record of host.stored(sessionId)) if (record.status === "running") void follow(sessionId, record.id);
		},
	};
}

export type Subagents = ReturnType<typeof createSubagents>;

/** The id a subagent's conversation is opened by, as a session of its own. */
export const subagentSessionId = (sessionId: string, id: string) => `${sessionId}~${id}`;

const seconds = (record: SubagentRecord) =>
	Math.max(1, Math.round(((record.endedAt ?? Date.now()) - (record.startedAt ?? record.createdAt)) / 1000));

/** What the session's model is told when a background subagent's round ends. The first line is the gateway's. */
export function noticeOf(record: StoredSubagent): string {
	const head = `[subagent ${record.handle} (id ${record.id}, ${record.agent}) ${record.status} after ${seconds(record)}s, ${record.toolUses ?? 0} tool calls]`;
	if (record.worktreeLeft)
		return noticeOf({ ...record, worktreeLeft: undefined }).replace("]\n", `]\n${record.worktreeLeft}\n`);
	if (!record.result) return `${head}\n${record.error ?? "It left no report."}`;
	const cut = record.result.length > NOTICE_REPORT_CHARS;
	return [
		head,
		"Its report, in its own words (the user does not see it):",
		cut ? record.result.slice(0, NOTICE_REPORT_CHARS) : record.result,
		...(cut ? [`[report cut short; get_subagent_result with agent_id ${record.id} has all of it]`] : []),
	].join("\n");
}

/** What a tool call that asked about a subagent gets back. */
export function describe(record: StoredSubagent): string {
	const head = `${record.handle} (id ${record.id}, ${record.agent}): ${record.status}${record.status === "running" ? `, ${seconds(record)}s so far` : ` after ${seconds(record)}s, ${record.toolUses ?? 0} tool calls`}`;
	if (record.status === "running") return `${head}\nIt has not reported yet. You will be told when it does.`;
	return `${head}${record.worktreeLeft ? `\n${record.worktreeLeft}` : ""}\n\n${record.result ?? record.error ?? "It left no report."}`;
}

export const agentToolDescription = () =>
	[
		"Start a subagent: another agent with its own context that works on one task and reports back.",
		"",
		"The agent types you can start (`subagent_type`, default general-purpose) are listed under <agent-types> in your instructions.",
		"",
		"When to use it:",
		"- Broad searches and investigations whose intermediate output you do not need in your own context.",
		"- Independent pieces of work that can run side by side: start them in one message, with several Agent calls.",
		"- Not for one known file or a quick lookup: use your own tools.",
		"",
		"Running:",
		"- `run_in_background` defaults to true: the call returns at once and you are told when the subagent finishes. Go on with other work meanwhile. Do not poll, sleep, or call get_subagent_result in a loop, and never guess or make up a result that has not arrived. When nothing is left but waiting, end your turn.",
		"- Set `run_in_background` to false only when your very next step depends on the result; the call then waits for the subagent.",
		'- Subagents that change files at the same time must not touch the same files. Say in each prompt which files are its own, or give each `isolation: "worktree"`: it then works in a git worktree of its own, from the commit that is checked out (changes not committed here are not in it), and you are told the branch its changes are on, to look at and merge. A worktree left without changes is removed.',
		"- steer_subagent corrects a running subagent, or gives a finished one more to do in the same conversation (it remembers what it did). stop_subagent ends one whose work is no longer needed.",
		"",
		"Writing the prompt:",
		"- The subagent sees nothing of this conversation unless `inherit_context` is true. Give it everything: the goal, the paths that matter, the constraints, what done looks like, and what to report.",
		"- Say whether it should change files or only look.",
		"- `inherit_context: true` starts it from a copy of this conversation as it stood before this message of yours, on your model. Use it when the task leans on much that was gathered here; the prompt can then be short.",
		"",
		"After it reports:",
		"- The report is written for you; the user does not see it. Tell them what matters in your own words.",
		"- Take the report as a claim: check changes that matter (read the diff, run the tests) before telling the user they are done.",
	].join("\n");
