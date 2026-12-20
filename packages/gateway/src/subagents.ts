/**
 * Subagents: a task handed to another conversation, which works on it alone and reports back.
 *
 * A subagent is background work of its session, like a job (exec/jobs.ts), and lives by the same rules: it belongs
 * to the session, not to the call or the reply that started it; when it ends the session is told, unless the user
 * stopped the reply, in which case the note waits for their next message; it goes when its session goes. Pi conversations
 * survive restarts. External processes are interrupted and never automatically replayed.
 *
 * What is kept: one record per subagent in the session's index entry, written when it starts and when a round ends.
 * The record is what clients see (`SessionState.subagents`); only Pi children have a transcript path.
 */

import { randomBytes } from "node:crypto";
import type { SubagentRecord } from "@argonium/shared";
import { DEFAULT_MAX_TURNS } from "./agents.ts";
import type { ExternalResult, ExternalTransport } from "./external-agents.ts";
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
	transport?: ExternalTransport;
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
	/** This round was launched without permission to start an independent reply. */
	passive?: boolean;
	/** Opaque id belonging to the external harness. Never a Pi conversation id. */
	externalSessionId?: string;
	lastSteerKey?: string;
	conversationId?: number | string;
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

export const approvalKey = (sessionId: string, record: StoredSubagent) =>
	record.external ? `external:${sessionId}:${record.id}` : String(record.conversationId);

interface RoundOutcome extends Partial<ExternalResult> {
	stopped?: boolean;
	interrupted?: boolean;
	error?: string;
	turns?: number;
	atLimit?: boolean;
	limitNote?: string;
}

interface SubagentRunner {
	run(sessionId: string, record: StoredSubagent, fresh: boolean): Promise<RoundOutcome>;
	abort(sessionId: string, record: StoredSubagent): Promise<void>;
	steer(record: StoredSubagent, text: string, requestId: string): Promise<void>;
}

const interrupted = (): RoundOutcome => ({
	interrupted: true,
	error: "Gateway restarted during an external task. Check the workspace before retrying.",
});

export interface SubagentHost {
	agentNames?(sessionId: string): string[];
	planning?(sessionId: string): boolean;
	checkExternal(sessionId: string, agent: string, transport: ExternalTransport): void;
	runExternal(
		sessionId: string,
		record: StoredSubagent,
		signal: AbortSignal,
		activity: (text: string) => void,
	): Promise<ExternalResult>;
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
	tell(
		sessionId: string,
		text: string,
		wake: boolean,
		requestId: string,
		subagentId: string,
		round: number,
	): Promise<void>;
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
	{
		conversationId: _c,
		result: _r,
		externalSessionId: _external,
		lastSteerKey: _steer,
		passive: _passive,
		...record
	}: StoredSubagent,
	waitingApproval: boolean,
): SubagentRecord => ({
	...record,
	...(record.external && _r ? { external: { ...record.external, report: _r } } : {}),
	...(waitingApproval && record.status === "running" ? { waitingApproval: true } : {}),
});

/** Serialize read/modify/write of a parent's list. Different parents, and the agents themselves, still run in parallel. */
export function perParent() {
	const tails = new Map<string, Promise<void>>();
	return async <T>(parent: string, action: () => Promise<T>): Promise<T> => {
		const previous = tails.get(parent);
		let resolve!: () => void;
		const promise = new Promise<void>((done) => {
			resolve = done;
		});
		tails.set(parent, promise);
		try {
			await previous;
			return await action();
		} finally {
			resolve();
			if (tails.get(parent) === promise) tails.delete(parent);
		}
	};
}

export function createSubagents(host: SubagentHost) {
	const launch = perParent();
	const mutate = perParent();
	const external = new Map<string, AbortController>();
	let closing = false;
	const activity = new Map<string, string>();
	type WaitReason = "foreground" | "output" | "completion";
	const waiters = new Map<string, Set<{ reason: WaitReason; done(): void }>>();
	const wait = (key: string, reason: WaitReason, signal?: AbortSignal) =>
		new Promise<void>((resolve) => {
			if (!attached.has(key) || signal?.aborted) return resolve();
			const done = () => {
				signal?.removeEventListener("abort", done);
				waiters.get(key)?.delete(waiter);
				resolve();
			};
			const waiter = { reason, done };
			if (!waiters.has(key)) waiters.set(key, new Set());
			waiters.get(key)!.add(waiter);
			signal?.addEventListener("abort", done, { once: true });
		});
	/** Rounds this process is waiting on. */
	const attached = new Set<string>();
	const stopping = new Set<string>();

	const find = (sessionId: string, target: string) => {
		const wanted = target.trim().toLowerCase();
		const all = host.stored(sessionId);
		return (
			all.find((record) => record.id === wanted) ?? all.findLast((record) => record.handle.toLowerCase() === wanted)
		);
	};
	// Construct replacements only after acquiring the parent lock. A round may have ended while waiting.
	const update = (sessionId: string, id: string, change: (current: StoredSubagent) => StoredSubagent | undefined) =>
		mutate(sessionId, async () => {
			const all = host.stored(sessionId);
			const at = all.findIndex((record) => record.id === id);
			if (at < 0) return;
			const next = change(all[at]!);
			if (!next) return;
			await host.store(sessionId, all.with(at, next));
			host.changed(sessionId);
			return next;
		});
	const insert = (sessionId: string, record: StoredSubagent, child?: Parameters<SubagentHost["store"]>[2]) =>
		mutate(sessionId, async () => {
			await host.store(sessionId, [...host.stored(sessionId), record], child);
			host.changed(sessionId);
		});
	const handleFor = (sessionId: string, agent: string, name?: string) => {
		const taken = new Set([
			"main",
			agent,
			...(host.agentNames?.(sessionId) ?? []),
			...host.stored(sessionId).flatMap((record) => [record.handle.toLowerCase(), record.id]),
		]);
		const base =
			(name?.trim() || agent)
				.toLowerCase()
				.replace(/[^a-z0-9-]+/g, "-")
				.replace(/^-+|-+$/g, "") || agent;
		if (!taken.has(base)) return base;
		for (let n = 1; ; n++) if (!taken.has(`${base}-${n}`)) return `${base}-${n}`;
	};

	const nativeRound = async (sessionId: string, started: StoredSubagent) => {
		const id = started.id;
		const conversation = await host.conversation(started.conversationId!);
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
			await update(sessionId, id, (current) =>
				current.round === started.round && current.status === "running" ? { ...current, turnBase: base } : undefined,
			);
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
		let view: DurableView;
		try {
			await submission.wait(host.context);
			// Something said to it while it worked is answered in the same run: the round ends when it is idle.
			for (;;) {
				view = await read();
				if ((view.docs["pi.live"] as { run?: unknown } | undefined)?.run === undefined) break;
				await new Promise((resolve) => setTimeout(resolve, 300));
			}
		} finally {
			ended = true;
			await guard;
		}
		const last =
			repliesIn(view) > base
				? view.entries.findLast((entry) => entry.kind === "pi.assistant")?.model?.at(-1)
				: undefined;
		const report = textOf(last?.content).trim();
		const limitNote =
			over === "stopped"
				? `Stopped at the turn limit (${limit} turns).`
				: over === "told"
					? `Told to wrap up at the turn limit (${limit} turns).`
					: undefined;
		return {
			report,
			stopped: over === "stopped" || last?.stopReason === "aborted",
			atLimit: over === "stopped",
			error: last?.stopReason === "error" || !report ? (last?.errorMessage ?? "It ended without a report.") : undefined,
			turns: repliesIn(view) - base,
			limitNote,
			toolUses: view.entries.filter((entry) => entry.kind === "pi.tool-result").length,
		};
	};

	const pi: SubagentRunner = {
		run: nativeRound,
		async abort(_, record) {
			const conversation = await host.conversation(record.conversationId!);
			await conversation?.abort(host.context);
		},
		async steer(record, text, requestId) {
			const conversation = await host.conversation(record.conversationId!);
			if (!conversation) throw new Error("its conversation is gone");
			await conversation.submit(
				{ type: "input", content: text, whenBusy: "steer", requestId: `subagent:${record.id}:steer:${requestId}` },
				host.context,
			);
		},
	};
	const local: SubagentRunner = {
		async run(sessionId, record, fresh) {
			if (!fresh || closing) return interrupted();
			const key = `${sessionId}:${record.id}`;
			const controller = new AbortController();
			external.set(key, controller);
			let last = 0;
			try {
				return await host.runExternal(sessionId, record, controller.signal, (text) => {
					if (typeof text !== "string" || controller.signal.aborted || Date.now() - last < 300) return;
					last = Date.now();
					activity.set(key, text.slice(0, 160));
					host.changed(sessionId);
				});
			} catch (error) {
				if (closing && controller.signal.aborted && !stopping.has(key)) return interrupted();
				throw error;
			}
		},
		async abort(sessionId, record) {
			external.get(`${sessionId}:${record.id}`)?.abort();
		},
		async steer() {
			throw new Error("Wait for this external agent to finish before continuing.");
		},
	};
	const runnerFor = (record: StoredSubagent) => (record.external ? local : pi);

	/** A restarted gateway can reattach a Pi submission. Never replay a non-idempotent external command. */
	const follow = async (sessionId: string, id: string, fresh = false) => {
		const key = `${sessionId}:${id}`;
		if (attached.has(key)) return;
		attached.add(key);
		try {
			const started = find(sessionId, id);
			if (started?.status !== "running") return;
			let outcome: RoundOutcome;
			try {
				outcome = await runnerFor(started).run(sessionId, started, fresh);
			} catch (error) {
				outcome = stopping.has(key) ? {} : { error: error instanceof Error ? error.message : String(error) };
			}
			const { report, limitNote } = outcome;
			const closed = await update(sessionId, id, (record) => {
				if (record.status !== "running" || record.round !== started.round) return;
				const stopped = stopping.has(key) || outcome.stopped;
				const background = record.mode === "background";
				const wasRead = [...(waiters.get(key) ?? [])].some((waiter) => waiter.reason === "output");
				const left = record.worktree ? host.settleWorktree(record.worktree) : undefined;
				return {
					...record,
					...(outcome.turns !== undefined ? { turns: outcome.turns } : {}),
					...(limitNote ? { notes: [...(record.notes ?? []), limitNote] } : {}),
					...(left ? { worktreeLeft: left } : {}),
					status: stopped ? "stopped" : outcome.interrupted ? "interrupted" : outcome.error ? "failed" : "completed",
					endedAt: Date.now(),
					toolUses: (record.external ? (record.toolUses ?? 0) : 0) + (outcome.toolUses ?? 0),
					...(report ? { result: report, resultPreview: report.slice(0, PREVIEW_CHARS) } : {}),
					...(outcome.error ? { error: outcome.error } : {}),
					...(record.external && outcome.sessionId
						? { externalSessionId: outcome.sessionId, external: { ...record.external, resumable: true } }
						: {}),
					delivery: !background
						? "inline"
						: wasRead
							? "read"
							: record.passive || host.quiet(sessionId)
								? "held"
								: "delivered",
				};
			});
			if (!closed) return;
			activity.delete(key);
			host.dropApprovals(sessionId, approvalKey(sessionId, closed));
			const stopped = closed.status === "stopped";
			if (
				(closed.delivery === "held" || closed.delivery === "delivered") &&
				!(stopped && stoppedBy.get(key) === "model")
			)
				await host.tell(
					sessionId,
					noticeOf(closed),
					closed.delivery === "delivered" && (!stopped || outcome.atLimit === true),
					`subagent:${id}:${closed.round}:done`,
					id,
					closed.round,
				);
		} catch (error) {
			host.log(`subagent ${id} of ${sessionId}:`, error);
		} finally {
			stopping.delete(key);
			stoppedBy.delete(key);
			external.delete(key);
			attached.delete(key);
			for (const waiter of waiters.get(key) ?? []) waiter.done();
			waiters.delete(key);
		}
	};
	const stoppedBy = new Map<string, "model" | "user">();

	return {
		reporting: (sessionId: string, id: string) => attached.has(`${sessionId}:${id}`),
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
			return launch(sessionId, async () => {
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
				if (agent.transport && closing) throw new Error("Gateway is closing.");
				if (agent.transport) host.checkExternal(sessionId, agent.name, agent.transport);
				const handle = handleFor(sessionId, agent.name, options.name);
				const child = agent.transport
					? undefined
					: await host.create(sessionId, {
							...(options.worktree ? { worktree: `${handle}-${id}` } : {}),
							model: options.model,
							...(options.thinking ? { thinking: options.thinking } : {}),
							...(agent.tools ? { tools: agent.tools } : {}),
							...(options.inheritContext && options.toolCallId ? { forkAt: options.toolCallId } : {}),
						});
				const { forked = false, worktree, note: worktreeNote } = child ?? {};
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
					...(agent.transport
						? { external: { transport: agent.transport, task: options.prompt, resumable: false } }
						: { maxTurns: options.maxTurns ?? agent.maxTurns ?? DEFAULT_MAX_TURNS }),
					...(forked ? {} : { turnBase: 0 }),
					origin: options.origin ?? "tool",
					...(options.startKey ? { startKey: options.startKey } : {}),
					...(agent.systemPrompt ? { systemPrompt: agent.systemPrompt } : {}),
					...(agent.tools ? { tools: agent.tools } : {}),
					description: options.description?.trim() || options.prompt.trim().split(/\s+/).slice(0, 5).join(" "),
					prompt: options.prompt,
					...(options.toolCallId ? { toolCallId: options.toolCallId } : {}),
					mode: options.background ? "background" : "foreground",
					...(host.quiet(sessionId) ? { passive: true } : {}),
					status: "running",
					round: 1,
					inheritContext: forked,
					...(notes.length ? { notes } : {}),
					createdAt: now,
					startedAt: now,
					...(child ? { conversationId: child.conversation.id as number | string } : {}),
				};
				await insert(
					sessionId,
					record,
					agent.transport
						? undefined
						: {
								conversationId: record.conversationId!,
								readOnly: agent.readOnly,
								...(agent.tools ? { tools: agent.tools } : {}),
								...(worktree ? { cwd: worktree.cwd } : {}),
								id: record.id,
								name: `${record.handle}: ${record.description}`,
							},
				);
				void follow(sessionId, record.id, true);
				return record;
			});
		},

		/** Only the launching tool returns early on a move to the background. */
		settled(sessionId: string, id: string, reason: WaitReason = "completion", signal?: AbortSignal): Promise<void> {
			const record = find(sessionId, id);
			if (record?.status !== "running" || (reason === "foreground" && record.mode === "background"))
				return Promise.resolve();
			void follow(sessionId, record.id);
			return wait(`${sessionId}:${record.id}`, reason, signal);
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
				await runnerFor(record).abort(sessionId, record);
				stopped++;
			}
			return stopped;
		},

		/**
		 * Say something to one: a running one takes it after its current tool; one that has ended starts another
		 * round with it, in the same conversation, so it remembers what it did.
		 */
		async steer(sessionId: string, target: string, text: string, requestId: string): Promise<"steered" | "resumed"> {
			return launch(sessionId, async (): Promise<"steered" | "resumed"> => {
				const record = find(sessionId, target);
				if (!record) throw new Error(`No subagent ${target} in this session.`);
				if (host.planning?.(sessionId) && (!record.readOnly || record.external))
					throw new Error("In Plan Mode, start a new read-only investigation instead of steering a writable agent.");
				if (record.external && record.lastSteerKey === requestId) return "resumed";
				if (record.status === "running") {
					await runnerFor(record).steer(record, text, requestId);
					return "steered";
				}
				if (record.external) {
					if (closing) throw new Error("Gateway is closing.");
					if (!record.externalSessionId) throw new Error("No resumable external session. Start a new task.");
					host.checkExternal(sessionId, record.agent, record.external.transport);
				}
				// A client may continue as soon as the completed record appears, before its notice was sent.
				await wait(`${sessionId}:${record.id}`, "completion");
				const running = host.stored(sessionId).filter((other) => other.status === "running").length;
				if (running >= host.limit())
					throw new Error(`${running} subagents are already running, which is the limit. Wait for one to finish.`);
				await update(sessionId, record.id, (current) => {
					const {
						endedAt: _e,
						error: _x,
						delivery: _d,
						turnBase: _b,
						turns: _n,
						result: _r,
						resultPreview: _p,
						...kept
					} = current;
					return {
						...kept,
						status: "running",
						mode: "background",
						round: current.round + 1,
						passive: host.quiet(sessionId),
						roundPrompt: text,
						...(current.external ? { external: { ...current.external, task: text }, lastSteerKey: requestId } : {}),
						startedAt: Date.now(),
					};
				});
				void follow(sessionId, record.id, true);
				return "resumed";
			});
		},

		/** Stop waiting for foreground ones: they go on in the background, and report like any other. */
		async background(sessionId: string, target?: string): Promise<number> {
			const targets = target === undefined ? host.stored(sessionId) : [find(sessionId, target)];
			let moved = 0;
			for (const record of targets) {
				if (!record) continue;
				const movedRecord = await update(sessionId, record.id, (current) =>
					current.round === record.round && current.status === "running" && current.mode === "foreground"
						? { ...current, mode: "background" }
						: undefined,
				);
				if (!movedRecord) continue;
				for (const waiter of waiters.get(`${sessionId}:${record.id}`) ?? [])
					if (waiter.reason === "foreground") waiter.done();
				moved++;
			}
			return moved;
		},

		/** Reports that waited because the user had stopped the reply: marked as given. Returns their subagents. */
		async takeHeld(sessionId: string, include = (_record: StoredSubagent) => true): Promise<StoredSubagent[]> {
			return mutate(sessionId, async () => {
				const list = host.stored(sessionId);
				const held = list.filter((record) => record.delivery === "held" && include(record));
				if (held.length === 0) return [];
				await host.store(
					sessionId,
					list.map((record) => (held.includes(record) ? { ...record, delivery: "delivered" } : record)),
				);
				host.changed(sessionId);
				return held;
			});
		},

		list(sessionId: string): SubagentRecord[] {
			return host.stored(sessionId).map((record) => {
				const live = activity.get(`${sessionId}:${record.id}`);
				return {
					...publicOf(record, host.waitingApproval(approvalKey(sessionId, record))),
					...(live ? { activity: live } : {}),
				};
			});
		},

		async closeExternal() {
			closing = true;
			await Promise.all(
				[...external].map(async ([key, controller]) => {
					controller.abort();
					await wait(key, "completion");
				}),
			);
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
		"- `run_in_background` defaults to true: you can work while the subagent runs. Its report arrives automatically. Set false to wait inline.",
		"- If you need a pending report to finish, use get_subagent_result with wait: true. Do not poll, sleep or guess the result.",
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
