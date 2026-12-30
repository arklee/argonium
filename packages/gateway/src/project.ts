/**
 * Durable's conversation view -> the protocol's SessionState. A pure function: the gateway's whole picture of a
 * session is this projection of committed state, so nothing here may depend on what the process has seen before.
 *
 * Durable's types stay in this file and in engine.ts; the rest of the gateway speaks protocol types.
 */

import type {
	AskAnswer,
	AskPrompt,
	AssistantBlock,
	FileDiff,
	ImageData,
	Interaction,
	InteractionResult,
	ModelInfo,
	PermissionMode,
	PermissionRule,
	PlanModeState,
	SessionState,
	ToolCallState,
	ToolDisplay,
	TranscriptItem,
	UsageInfo,
} from "@argonium/shared";
import { createEmptySessionState } from "@argonium/shared";
import { type JobInfo, processIdOf } from "./exec/jobs.ts";
import { changesFiles } from "./file-operations.ts";
import { PATCH, patchFiles } from "./patch.ts";
import { grantLabel } from "./permissions.ts";
import { CONTINUATION } from "./workflow-state.ts";

/** The parts of Durable's view this projection reads, as plain JSON. */
export interface DurableView {
	entries: readonly DurableEntry[];
	docs: Record<string, unknown>;
}
/** A person's message placed with its author (sessions.ts); `pi.user` is one without. */
export const USER_ENTRY = "argonium.user";
/** Word from outside the conversation (a background job ended): the model reads it as input, people see a notice. */
export const JOB_ENTRY = "argonium.job";
export function isShellNotice(entry?: { kind?: unknown; data?: unknown }) {
	return entry?.kind === JOB_ENTRY && (entry.data as { shell?: unknown } | undefined)?.shell === true;
}
export function isUserEntry(entry: { kind: string; model?: readonly DurableMessage[] }) {
	if (entry.kind !== "pi.user") return entry.kind === USER_ENTRY;
	const content = entry.model?.[0]?.content;
	return !(
		Array.isArray(content) &&
		content.length === CONTINUATION.length &&
		CONTINUATION.every(({ text }, i) => content[i]?.type === "text" && content[i].text === text)
	);
}
const authorOf = (entry: DurableEntry) => {
	const author = (entry.data as { author?: unknown } | undefined)?.author;
	return typeof author === "string" ? author : undefined;
};

export interface DurableEntry {
	id: number | string;
	kind: string;
	data?: unknown;
	model?: readonly DurableMessage[];
}
export interface DurableMessage {
	role: string;
	content?: unknown;
	timestamp?: number;
	provider?: string;
	model?: string;
	stopReason?: string;
	errorMessage?: string;
	usage?: {
		input: number;
		output: number;
		cacheRead: number;
		cacheWrite: number;
		totalTokens: number;
		cost?: { total: number };
	};
	toolCallId?: string;
	toolName?: string;
	isError?: boolean;
	durationMs?: number;
	details?: {
		todo?: ToolCallState["todo"];
		filePath?: string;
		diff?: string;
		diffs?: FileDiff[];
		calls?: NestedCall[];
		imageModel?: ToolCallState["imageModel"];
		prompts?: AskPrompt[];
		answers?: AskAnswer[];
		cancelled?: boolean;
		planDecision?: "implement" | "implement_fresh" | "revise";
		feedback?: string;
	};
}
/** A call a script made, as its result lists it (`CodemodeToolDetails`). */
interface NestedCall {
	id: number;
	name: string;
	subject?: { path?: string };
	/** Compact JSON, cut for display. */
	args: string;
	status: "running" | "ok" | "error" | "cancelled";
	durationMs?: number;
	error?: string;
}
interface LiveDoc {
	run?: { taskId: number | string };
	generation?: { message?: DurableMessage; retry?: { from: number; at: number; error: string } };
	tools?: { callId: string; name: string; status: string; output?: string; taskId?: number | string }[];
	/** Calls made by running tool calls (a script's), parents before children. */
	nestedTools?: {
		callId: string;
		parentCallId: string;
		taskId?: number | string;
		name: string;
		status: string;
		output?: string;
		arguments?: unknown;
		summary?: { isError?: boolean; error?: string };
	}[];
	compactions?: unknown[];
	compactionFailure?: { error?: string };
	runFailure?: { reason: string; detail?: string };
}
interface InboxDoc {
	items?: { id?: unknown; mode: string; content?: unknown; entry?: { kind: string; data?: unknown } }[];
}

/** Pi also records an intentional stop or an empty continuation as an unanswered run. */
export function unansweredResult(reason: string) {
	if (reason === "aborted") return "stopped";
	return reason === "reset" || reason === "nothing_to_answer" ? "completed" : "error";
}

export function userText(data: unknown, content: unknown) {
	const entry = data as { skillCommand?: unknown; goalCommand?: unknown } | undefined;
	const command = entry?.skillCommand ?? entry?.goalCommand;
	return typeof command === "string" ? command : textOf(content);
}

/** Job and subagent notices share the inbox but must not be editable or withdrawn by the composer. */
function queuedUserInputs(view: DurableView) {
	const inbox = (view.docs["pi.inbox"] ?? {}) as InboxDoc;
	return (inbox.items ?? []).filter(
		(item) => (item.mode === "steer" || item.mode === "followUp") && (!item.entry || isUserEntry(item.entry)),
	);
}

export interface PendingApproval {
	taskId: string;
	callId: string;
	name: string;
	arguments: unknown;
	createdAt: number;
	/** What "allow for this session" and "always allow" would cover. */
	suggestedRule?: PermissionRule;
	/** What the call would change, for file-changing tools. */
	diffs?: FileDiff[];
	/** Gateway-only identities of the files at the time this approval was requested. */
	files?: { path: string; version: string }[];
	/** The call was made by a subagent: the conversation it runs in. */
	subagent?: string;
	/** An `ask` call: its questions. The answer is not an approval. */
	ask?: AskPrompt[];
	/** An `exit_plan_mode` call: the plan waiting for approval. */
	plan?: { plan: string; planPath: string; title?: string };
	/** The model asked to run this command outside the sandbox, and why. */
	unsandboxed?: boolean;
	justification?: string;
}

export interface SessionMeta {
	sessionId: string;
	sessionPath: string;
	cwd: string;
	name?: string;
	permissionMode: PermissionMode;
	planMode: PlanModeState;
	/** What the gateway knows about a model: its thinking levels and context window. */
	modelInfo(model: { provider: string; modelId: string }): ModelInfo | undefined;
	/** Where each user message sits among its edited versions, given how many user messages the transcript has. */
	branchPoints(userMessages: number): SessionState["userBranches"];
	/** The change a file-changing call was about to make, worked out before it ran (diffs.ts). */
	previewOf(toolCallId: string): FileDiff[] | undefined;
	editOf?(toolCallId: string, index?: number): FileDiff | undefined;
	/** The session's background jobs, oldest first: running ones and those that ended recently (exec/jobs.ts). */
	jobs?(): readonly JobInfo[];
	/** The session's subagents, oldest first (subagents.ts). */
	subagents?(): SessionState["subagents"];
}

const RUN_FAILURES: Record<string, string> = {
	no_model: "The session's model is not available. Pick another model, or sign in to its provider again.",
	interrupted: "The gateway stopped while the model was answering.",
	faulted: "The run stopped on an internal error.",
	orphaned: "The run could not be resumed.",
	restart_limit: "The run was cut off too many times in a row and was stopped.",
	turn_limit: "The run reached its limit of tool rounds.",
};

// Durable publishes immutable committed entries. A new entry object (even with the same id),
// different collision suffix or branch never inherits an unrelated row. Never cache pi.live,
// approvals or job state.
type MessageRow = Extract<TranscriptItem, { kind: "assistant" | "user" }>;
type Resume = NonNullable<Extract<TranscriptItem, { kind: "assistant" }>["todoResume"]>;
const committedRows = new WeakMap<DurableEntry, { message: DurableMessage; row: MessageRow }>();

// Keep one committed projection per root, not one per growing prefix. The entries array
// itself can be reused, truncated or rebuilt; compare every immutable entry in order.
interface History {
	resume?: Resume;
	entries: readonly DurableEntry[];
	messages: (DurableMessage | undefined)[];
	items: TranscriptItem[];
	tools: Record<string, ToolCallState>;
	seen: Set<string>;
	users: number;
	contextTokens: number | null;
	lastUsage?: UsageInfo;
	previews: Map<string, FileDiff[] | undefined>;
	edits: { id: string; index?: number; value?: FileDiff }[];
}
const histories = new WeakMap<DurableEntry, History>();

function historyOf(entries: readonly DurableEntry[], meta: SessionMeta) {
	const history = entries[0] && histories.get(entries[0]);
	if (!history || history.entries.length !== entries.length) return;
	for (let i = 0; i < entries.length; i++) {
		const entry = entries[i]!;
		if (entry !== history.entries[i] || entry.model?.at(-1) !== history.messages[i]) return;
	}
	// These lookups can change independently of Durable, including absent -> available.
	for (const [id, value] of history.previews) {
		const current = meta.previewOf(id);
		if (value?.length !== current?.length || value?.some((diff, i) => diff !== current?.[i])) return;
	}
	for (const { id, index, value } of history.edits) if (meta.editOf?.(id, index) !== value) return;
	return history;
}

export function projectSession(
	view: DurableView,
	meta: SessionMeta,
	approvals: readonly PendingApproval[],
): SessionState {
	const state = createEmptySessionState(meta);
	if (meta.name !== undefined) state.name = meta.name;
	const live = (view.docs["pi.live"] ?? {}) as LiveDoc;
	const pending = (view.docs["argonium.selection"] as { next?: unknown } | undefined)?.next;
	const agent = (pending ?? view.docs["pi.agent"]) as
		| { model?: { provider: string; modelId: string }; thinkingLevel?: string }
		| undefined;

	const history = historyOf(view.entries, meta);
	const items: TranscriptItem[] = history ? history.items.slice() : [];
	let contextTokens = history?.contextTokens ?? null;
	if (history?.lastUsage) state.lastUsage = history.lastUsage;
	let users = history?.users ?? 0;
	const tools: Record<string, ToolCallState> = history ? { ...history.tools } : {};
	const seen = history?.seen ?? new Set<string>();
	const previews = history?.previews ?? new Map<string, FileDiff[] | undefined>();
	const edits: History["edits"] = history?.edits ?? [];
	const previewOf = (id: string) => {
		// Nested patches review each slot separately. Replacing a slot in the
		// same preview array must also invalidate that derived list.
		const value = meta.previewOf(id)?.slice();
		previews.set(id, value);
		return value;
	};
	const editOf = (id: string, index?: number) => {
		const value = meta.editOf?.(id, index);
		edits.push({ id, index, value });
		return value;
	};
	const unique = (id: string, streaming = false) => {
		let candidate = id;
		for (let n = 2; seen.has(candidate); n++) candidate = `${id}.${n}`;
		// Only one live row follows the committed prefix. Never reserve its id in the cache.
		if (!streaming) seen.add(candidate);
		return candidate;
	};
	let resume = history?.resume;
	let carriedAt = -1;
	const addAssistant = (message: DurableMessage, streaming: boolean, entryId?: string, entry?: DurableEntry) => {
		const id = unique(`a${message.timestamp ?? entryId ?? items.length}`, streaming);
		const saved = entry && committedRows.get(entry);
		const cached =
			saved?.message === message &&
			saved.row.kind === "assistant" &&
			saved.row.id === id &&
			saved.row.entryId === entryId
				? saved.row
				: undefined;
		const blocks = cached?.blocks ?? assistantBlocks(message.content);
		for (const block of blocks) {
			if (block.type !== "toolCall" || tools[block.toolCallId]) continue;
			tools[block.toolCallId] = { toolCallId: block.toolCallId, name: block.name, args: block.args, status: "pending" };
		}
		const usage = cached?.usage ?? usageOf(message);
		if (usage && !streaming) {
			state.lastUsage = usage;
			const tokens = usage.totalTokens || usage.input + usage.cacheRead + usage.cacheWrite + usage.output;
			if (tokens > 0 && message.stopReason !== "aborted" && message.stopReason !== "error") contextTokens = tokens;
		}
		if (cached && !resume && !cached.todoResume) {
			items.push(cached);
			return;
		}
		const row: MessageRow = {
			kind: "assistant",
			...(resume && { todoResume: resume }),
			// A streamed answer and its committed entry carry the same message timestamp, so the item keeps its id
			// when the entry replaces the live message.
			id,
			...(entryId === undefined ? {} : { entryId }),
			blocks,
			...(message.provider === undefined ? {} : { provider: message.provider }),
			...(message.model === undefined ? {} : { model: message.model }),
			...(streaming || message.stopReason === undefined ? {} : { stopReason: message.stopReason }),
			...(message.errorMessage === undefined ? {} : { errorMessage: message.errorMessage }),
			...(usage === undefined || streaming ? {} : { usage }),
			streaming,
			timestamp: message.timestamp ?? 0,
			...(streaming || message.timestamp === undefined || message.durationMs === undefined
				? {}
				: { completedAt: message.timestamp + message.durationMs }),
		};
		if (resume) carriedAt = items.length;
		resume = undefined;
		items.push(row);
		if (entry) committedRows.set(entry, { message, row });
	};

	for (const entry of history ? [] : view.entries) {
		if (entry.kind === "argonium.task-stop") {
			const last = items.at(-1);
			if (last?.kind === "assistant" && last.stopReason === "toolUse")
				items[items.length - 1] = { ...last, stopReason: "aborted" };
			resume = undefined;
			continue;
		}
		if (entry.kind === "argonium.task-resume") {
			resume = entry.data as Resume;
			continue;
		}
		if (entry.kind === "argonium.task-carry") {
			const { user, callId, snapshot } = entry.data as {
				user: string;
				callId: string;
				snapshot: NonNullable<ToolCallState["todo"]>;
			};
			carriedAt = items.findLastIndex((item) => item.kind === "user" && item.entryId === user);
			const item = items[carriedAt];
			if (item?.kind === "user") items[carriedAt] = { ...item, todoCarry: { callId, snapshot } };
			continue;
		}
		if (entry.kind === "argonium.task-edit") {
			const { callId, todo } = entry.data as { callId?: string; todo: ToolCallState["todo"] };
			const tool = callId ? tools[callId] : undefined;
			if (tool?.todo) tool.todo = todo;
			const item = items[carriedAt];
			if (todo && callId && item?.kind === "user" && item.todoCarry?.callId === callId)
				items[carriedAt] = { ...item, todoCarry: { callId, snapshot: todo } };
			if (todo && callId && item?.kind === "assistant" && item.todoResume?.callId === callId)
				items[carriedAt] = { ...item, todoResume: { callId, snapshot: todo } };
			if (todo && callId && resume?.callId === callId) resume = { callId, snapshot: todo };
			continue;
		}
		if (entry.kind === "pi.compaction" || entry.kind === "pi.reset") contextTokens = null;
		// A late, turn-local completion is retained for the UI only. It must never
		// appear as input to another question or advance the model's output cursor.
		const receipt =
			entry.kind === JOB_ENTRY ? (entry.data as { receipt?: string; timestamp?: number } | undefined) : undefined;
		const message =
			entry.model?.[entry.model.length - 1] ??
			(receipt?.receipt ? { role: "user", content: receipt.receipt, timestamp: receipt.timestamp } : undefined);
		if (!message) continue;
		const entryId = String(entry.id);
		if (isUserEntry(entry)) {
			resume = undefined;
			users++;
			const author = authorOf(entry);
			const id = unique(`u${entryId}`);
			const saved = committedRows.get(entry);
			if (
				saved?.message === message &&
				saved.row.kind === "user" &&
				saved.row.id === id &&
				saved.row.author === author &&
				saved.row.entryId === entryId
			) {
				items.push(saved.row);
				continue;
			}
			const row: MessageRow = {
				kind: "user",
				id,
				entryId,
				text: userText(entry.data, message.content),
				imageCount: countImages(message.content),
				timestamp: message.timestamp ?? 0,
				...(author ? { author } : {}),
			};
			items.push(row);
			committedRows.set(entry, { message, row });
		} else if (entry.kind === "pi.assistant") {
			addAssistant(message, false, entryId, entry);
		} else if (entry.kind === "pi.tool-result" && message.toolCallId) {
			const previous = tools[message.toolCallId];
			const name = previous?.name ?? message.toolName ?? "";
			const details = message.details;
			const original = (previous?.args as { path?: unknown } | undefined)?.path;
			const path =
				(name === "edit" || name === "read") && typeof details?.filePath === "string" ? details.filePath : original;
			let args = previous?.args;
			if (path !== original && previous) {
				// Clients render the assistant block's file link. Leave the cached model entry untouched.
				args = { ...(previous.args as object), path };
				const matches = (block: AssistantBlock) => block.type === "toolCall" && block.toolCallId === message.toolCallId;
				const index = items.findLastIndex((row) => row.kind === "assistant" && row.blocks.some(matches));
				const row = items[index];
				if (row?.kind === "assistant") {
					const display = toolDisplay(name, args);
					items[index] = {
						...row,
						blocks: row.blocks.map((block) => (matches(block) ? { ...block, args, display } : block)),
					};
				}
			}
			let interactionResult: InteractionResult | undefined;
			if (!message.isError && name === "ask" && details?.prompts) {
				const questions = details.prompts.map((prompt) => {
					const answer = details.answers?.find((a) => a.id === prompt.id);
					const choices = answer?.selections.map((id) => prompt.choices.find((c) => c.id === id)?.label) ?? [];
					return {
						title: prompt.title,
						answer: [...choices, answer?.customAnswer ?? answer?.text].filter(Boolean).join(", "),
						...(answer?.notes && { notes: answer.notes }),
					};
				});
				interactionResult = { kind: "ask", questions, cancelled: !!details.cancelled };
			}
			if (!message.isError && name === "exit_plan_mode" && details?.planDecision)
				interactionResult = {
					kind: "plan",
					decision: details.planDecision,
					...(details.feedback && { feedback: details.feedback }),
				};
			// `edit` reports the change it made; for `write` the preview taken before it ran is the change.
			const reviewed = (id: string, diffs?: FileDiff[]) => diffs?.map((diff, i) => editOf(id, i) ?? diff);
			const edit = previous?.name === "edit" ? editOf(message.toolCallId) : undefined;
			const diffs = edit
				? [edit]
				: message.details?.diff && typeof path === "string"
					? [{ path, diff: message.details.diff }]
					: name === PATCH
						? reviewed(message.toolCallId, details?.diffs)
						: previewOf(message.toolCallId);
			tools[message.toolCallId] = {
				toolCallId: message.toolCallId,
				name,
				...(interactionResult && { interactionResult }),
				...(!message.isError &&
					(name === "update_plan" || name === "edit_tasks") &&
					details?.todo && { todo: details.todo }),
				...(name === "codex_imagegen" && details?.imageModel && { imageModel: details.imageModel }),
				args,
				status: message.isError ? "error" : "done",
				output: textOf(message.content),
				imageCount: countImages(message.content),
				...(message.durationMs === undefined ? {} : { durationMs: message.durationMs }),
				...(diffs && !message.isError ? { diffs } : {}),
			};
			// What a script did is kept as a list on its result: the calls, not their output.
			for (const call of message.details?.calls ?? []) {
				const id = `${message.toolCallId}/c${call.id}`;
				let args: unknown;
				try {
					args = JSON.parse(call.args);
				} catch {
					// Cut for display: no longer JSON.
				}
				if ((call.name === "write" || call.name === "edit") && typeof call.subject?.path === "string") {
					args = { ...(args as object), path: call.subject.path };
				}
				const display = args === undefined ? undefined : toolDisplay(call.name, args);
				const nestedEdit = call.status === "ok" && call.name === "edit" ? editOf(id) : undefined;
				const nestedDiffs = nestedEdit
					? [nestedEdit]
					: call.status === "ok" && changesFiles(call.name)
						? call.name === PATCH
							? reviewed(id, previewOf(id))
							: previewOf(id)
						: undefined;
				tools[id] = {
					toolCallId: id,
					parentToolCallId: message.toolCallId,
					name: call.name,
					args: args ?? call.args,
					status: call.status === "ok" ? "done" : "error",
					...(call.error ? { output: call.error } : {}),
					...(call.durationMs === undefined ? {} : { durationMs: call.durationMs }),
					...(nestedDiffs ? { diffs: nestedDiffs } : {}),
					...(display ? { display } : {}),
				};
			}
		} else if (entry.kind === JOB_ENTRY) {
			const about = entry.data as
				| {
						subagent?: unknown;
						held?: unknown;
						event?: unknown;
						jobIds?: string[];
						calls?: Record<string, string>;
						callId?: string;
				  }
				| undefined;
			// Separate by trusted block boundaries, never by a header that a command could print.
			const shell =
				isShellNotice(entry) && Array.isArray(message.content)
					? message.content.map((block, i) => {
							const id = about?.jobIds?.[i];
							const toolCallId = id ? about?.calls?.[id] : about?.callId;
							return { ...noticeText(textOf([block]).trimStart()), ...(toolCallId && { toolCallId }) };
						})
					: undefined;
			const first = shell?.[0];
			items.push({
				kind: "notice",
				id: unique(`n${entryId}`),
				entryId,
				...(typeof about?.subagent === "string"
					? {
							variant: "subagent" as const,
							subagent: {
								event: about.event === "started" ? ("started" as const) : ("results" as const),
								subagentIds: [about.subagent],
								...(about.held === true && about.event !== "started" ? { held: true } : {}),
							},
						}
					: { variant: "info" as const }),
				...(first ? { title: first.title, text: first.text } : noticeText(textOf(message.content))),
				...(shell
					? { shell: { toolCallId: first?.toolCallId, additional: shell.slice(1) } }
					: about?.callId
						? { shell: { toolCallId: about.callId, passive: true, additional: [] } }
						: {}),
				timestamp: message.timestamp ?? 0,
			});
		} else if (entry.kind === "pi.compaction" || entry.kind === "pi.reset") {
			// Older messages stay on screen; the notice marks where the model's context now begins.
			const compaction = entry.kind === "pi.compaction";
			const text = textOf(message.content);
			items.push({
				kind: "notice",
				id: unique(`n${entryId}`),
				entryId,
				variant: compaction ? "compaction" : "info",
				title: compaction ? "Context compacted" : "New context",
				...(text ? { text } : {}),
				timestamp: message.timestamp ?? 0,
			});
		}
	}

	if (!history && view.entries[0]) {
		histories.set(view.entries[0], {
			resume,
			entries: view.entries.slice(),
			messages: view.entries.map((entry) => entry.model?.at(-1)),
			items: items.slice(),
			tools: { ...tools },
			seen,
			users,
			contextTokens,
			lastUsage: state.lastUsage,
			previews,
			edits,
		});
	}
	const partial = live.generation?.message;
	if (partial) addAssistant(partial, true);

	for (const slot of live.tools ?? []) {
		const previous = tools[slot.callId];
		if (slot.status === "done" || previous?.status === "done" || previous?.status === "error") continue;
		tools[slot.callId] = {
			toolCallId: slot.callId,
			name: previous?.name ?? slot.name,
			args: previous?.args,
			status: slot.status === "running" ? "running" : "pending",
			...(slot.output === undefined ? {} : { output: slot.output }),
			...(meta.previewOf(slot.callId) ? { diffs: meta.previewOf(slot.callId) } : {}),
		};
	}

	for (const slot of live.nestedTools ?? []) {
		// Only under a call that is still running; a finished script's calls come from its result.
		const parent = tools[slot.parentCallId];
		if (!parent || parent.status === "done" || parent.status === "error") continue;
		const display = toolDisplay(slot.name, slot.arguments);
		const ended = slot.status === "done";
		tools[slot.callId] = {
			toolCallId: slot.callId,
			parentToolCallId: slot.parentCallId,
			name: slot.name,
			args: slot.arguments,
			status: ended ? (slot.summary?.isError ? "error" : "done") : slot.status === "running" ? "running" : "pending",
			...(slot.output === undefined ? {} : { output: slot.output }),
			...(ended && slot.summary?.error ? { output: slot.summary.error } : {}),
			...(display ? { display } : {}),
		};
	}

	// A background job shows on the call that started it and, while it runs, in the session's list of processes,
	// where it can be stopped whatever the transcript shows.
	const processes: NonNullable<SessionState["processes"]> = [];
	const jobs: NonNullable<SessionState["jobs"]> = [];
	for (const job of meta.jobs?.() ?? []) {
		if (!job.visible && !job.background) continue;
		const status = !job.end
			? "running"
			: job.end.kind === "killed"
				? "stopped"
				: job.end.kind === "exited" && job.end.exitCode === 0
					? "exited"
					: "failed";
		jobs.push({
			id: job.id,
			command: job.displayCommand ?? job.command,
			cwd: job.cwd,
			toolCallId: job.callId,
			startedAt: job.startedAt,
			endedAt: job.endedAt,
			permissionMode: job.permissionMode,
			sandboxed: job.sandboxed,
			tty: !!job.tty,
			background: job.background,
			...(job.completion ? { completion: job.completion } : {}),
			...(job.uncollected ? { uncollected: true } : {}),
			status,
			...(job.end?.kind === "exited" && job.end.exitCode !== null ? { exitCode: job.end.exitCode } : {}),
			...(job.end?.kind === "failed" ? { error: job.end.message } : {}),
		});
		if (!job.background) continue;
		const id = processIdOf(job.id);
		const callId = job.callId ?? "";
		const tool = tools[callId];
		if (tool) {
			tools[callId] = {
				...tool,
				process: {
					id,
					startedAt: job.startedAt,
					output: tool.output ?? "",
					status,
					...(job.end?.kind === "exited" && job.end.exitCode !== null ? { exitCode: job.end.exitCode } : {}),
					...(job.endedAt === undefined ? {} : { durationMs: job.endedAt - job.startedAt }),
				},
			};
		}
		if (!job.end)
			processes.push({
				id,
				toolCallId: callId,
				command: job.command.split("\n").at(-1) ?? "",
				startedAt: job.startedAt,
			});
	}
	if (jobs.length) state.jobs = jobs;
	if (processes.length > 0) state.processes = processes;
	const subagents = meta.subagents?.();
	if (subagents?.length) state.subagents = subagents;

	state.items = items;
	for (const id in tools) {
		const tool = tools[id]!;
		if (!tool.source && ["web_search", "url_context", "codex_imagegen"].includes(tool.name))
			tools[id] = { ...tool, source: "builtin" };
	}
	state.tools = tools;
	state.status = live.run === undefined ? "idle" : "running";
	const failure = state.status === "idle" ? live.runFailure : undefined;
	const failed = failure !== undefined && unansweredResult(failure.reason) === "error";
	if (state.status === "idle" && failed) state.lastRunOutcome = "error";
	else if (state.status === "idle" && (failure || items.some((item) => item.kind === "assistant")))
		state.lastRunOutcome = "completed";
	const last = items[items.length - 1];
	// A failed model request already shows its error on the answer; the other reasons have nothing in the transcript.
	if (failure && failed && !(last?.kind === "assistant" && last.errorMessage)) {
		const message =
			failure.reason === "model_error"
				? (failure.detail ?? "The model request failed.")
				: (RUN_FAILURES[failure.reason] ?? failure.reason);
		state.diagnostics.push({ id: `run:${failure.reason}`, level: "error", source: "model", message });
	}
	if (live.compactionFailure?.error) {
		state.diagnostics.push({
			id: "compaction",
			level: "warning",
			source: "model",
			message: `Compaction failed: ${live.compactionFailure.error}`,
		});
	}
	state.permissionMode = meta.permissionMode;
	state.planMode = meta.planMode;
	const userBranches = meta.branchPoints(users);
	if (userBranches) state.userBranches = userBranches;
	if (agent?.model) {
		state.model = { provider: agent.model.provider, id: agent.model.modelId };
		const info = meta.modelInfo(agent.model);
		state.availableThinkingLevels = info?.thinkingLevels ?? [];
		const level = agent.thinkingLevel ?? "off";
		// A level the model does not have (it was set for another model) shows as the model's lowest.
		state.thinkingLevel =
			state.availableThinkingLevels.length === 0 || state.availableThinkingLevels.includes(level)
				? level
				: state.availableThinkingLevels[0]!;
		if (info?.contextWindow) {
			// The last answer's request is the best measure of what the next one starts from.
			const tokens = contextTokens;
			state.contextUsage = {
				tokens,
				contextWindow: info.contextWindow,
				percent: tokens === null ? null : Math.min(100, Math.round((tokens / info.contextWindow) * 1000) / 10),
			};
		}
	}
	state.compacting = (live.compactions?.length ?? 0) > 0;
	const retry = live.generation?.retry;
	if (retry) state.retry = { attempt: retry.from, maxAttempts: retry.from, errorMessage: retry.error };
	const inputs = queuedUserInputs(view);
	const steering = inputs.filter((item) => item.mode === "steer");
	const followUp = inputs.filter((item) => item.mode === "followUp");
	const queued = [...steering, ...followUp];
	state.queue = {
		steering: steering.map((item) => userText(item.entry?.data, item.content)),
		followUp: followUp.map((item) => userText(item.entry?.data, item.content)),
	};
	if (queued.length) {
		state.queue.pending = {
			runId: live.run ? String(live.run.taskId) : null,
			ids: queued.map((item) => String(item.id)),
			hasImages: queued.some((item) => countImages(item.content) > 0),
		};
	}
	state.pendingInteractions = approvals.map(approvalInteraction);
	return state;
}

export function approvalInteraction(approval: PendingApproval): Interaction {
	const base = { id: `approval:${approval.taskId}`, createdAt: approval.createdAt, toolCallId: approval.callId };
	if (approval.ask) return { ...base, kind: "ask", prompts: approval.ask };
	if (approval.plan) return { ...base, kind: "plan_approval", ...approval.plan };
	const display = toolDisplay(approval.name, approval.arguments);
	const rule = approval.suggestedRule;
	return {
		kind: "tool_approval",
		id: `approval:${approval.taskId}`,
		createdAt: approval.createdAt,
		toolCallId: approval.callId,
		toolName: approval.name,
		args: approval.arguments,
		...(display ? { display } : {}),
		...(approval.diffs ? { diffs: approval.diffs } : {}),
		...(rule ? { suggestedRule: rule, sessionGrantLabel: grantLabel(rule) } : { onceOnly: true }),
		...(approval.unsandboxed ? { unsandboxed: true } : {}),
		...(approval.justification ? { justification: approval.justification } : {}),
	};
}

/** Task ids of tool calls parked before running, the ones an approval can still answer. */
export function sleepingTaskIds(view: DurableView): Set<string> {
	const live = (view.docs["pi.live"] ?? {}) as LiveDoc;
	const ids = new Set<string>();
	// A script's calls park like any other.
	for (const slot of [...(live.tools ?? []), ...(live.nestedTools ?? [])])
		if (slot.status === "sleeping" && slot.taskId !== undefined) ids.add(String(slot.taskId));
	return ids;
}

function assistantBlocks(content: unknown): AssistantBlock[] {
	if (typeof content === "string") return content ? [{ type: "text", text: content }] : [];
	if (!Array.isArray(content)) return [];
	const blocks: AssistantBlock[] = [];
	for (const raw of content as Record<string, unknown>[]) {
		if (raw.type === "text") blocks.push({ type: "text", text: String(raw.text ?? "") });
		else if (raw.type === "thinking") {
			blocks.push({ type: "thinking", text: String(raw.thinking ?? ""), ...(raw.redacted ? { redacted: true } : {}) });
		} else if (raw.type === "toolCall") {
			const name = String(raw.name ?? "");
			const args = raw.arguments ?? {};
			const display = toolDisplay(name, args);
			const media = ["web_search", "url_context", "codex_imagegen"].includes(name);
			blocks.push({
				type: "toolCall",
				toolCallId: String(raw.id),
				name,
				args,
				...(media && { source: "builtin" }),
				...(display ? { display } : {}),
			});
		}
	}
	return blocks;
}

/** How the built-in coding tools read in a client: a command, a file read, a file change. */
export function toolDisplay(name: string, args: unknown): ToolDisplay | undefined {
	const input = (args ?? {}) as Record<string, unknown>;
	const path = typeof input.path === "string" ? input.path : undefined;
	if (name === "bash" && typeof input.command === "string")
		return {
			kind: "shell",
			title: "bash",
			command: input.command,
			...(input.run_in_background === true ? { background: true } : {}),
		};
	if (
		["job_input", "job_output", "job_kill"].includes(name) &&
		typeof input.job_id === "string" &&
		/^[a-f0-9]{6}$/.test(input.job_id)
	)
		return {
			kind: "process",
			title: name,
			action: name === "job_input" ? "write" : name === "job_kill" ? "stop" : "poll",
			processId: processIdOf(input.job_id),
			...(typeof input.chars === "string" ? { input: input.chars } : {}),
		};
	if (name === "Agent" && typeof input.prompt === "string")
		return {
			kind: "agent",
			title: "Agent",
			agent: typeof input.subagent_type === "string" ? input.subagent_type : "general-purpose",
			description:
				typeof input.description === "string" && input.description.trim()
					? input.description
					: input.prompt.trim().split(/\s+/).slice(0, 5).join(" "),
		};
	if (name === "codemode" && typeof input.code === "string")
		return { kind: "script", title: "script", language: "javascript", source: input.code };
	if (name === "read" && path)
		return {
			kind: "file_read",
			title: "read",
			path,
			...(typeof input.offset === "number" ? { offset: input.offset } : {}),
			...(typeof input.limit === "number" ? { limit: input.limit } : {}),
		};
	if (name === PATCH) {
		try {
			return { kind: "file_change", title: PATCH, files: patchFiles(input) };
		} catch {
			return undefined; // A streamed or truncated patch may not yet parse.
		}
	}
	if (name === "write" && path) return { kind: "file_change", title: "write", files: [{ path, op: "add" }] };
	if (name === "edit" && path) return { kind: "file_change", title: "edit", files: [{ path, op: "update" }] };
	return undefined;
}

export function usageOf(message: DurableMessage): UsageInfo | undefined {
	const usage = message.usage;
	if (!usage) return undefined;
	return {
		input: usage.input,
		output: usage.output,
		cacheRead: usage.cacheRead,
		cacheWrite: usage.cacheWrite,
		totalTokens: usage.totalTokens,
		costTotal: usage.cost?.total ?? 0,
	};
}

function noticeText(content: string) {
	const [title = "", ...rest] = content.split("\n");
	return { title, ...(rest.length ? { text: rest.join("\n") } : {}) };
}

export function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return (content as Record<string, unknown>[])
		.map((block) => (block.type === "text" ? String(block.text ?? "") : ""))
		.join("");
}

function countImages(content: unknown): number {
	return Array.isArray(content)
		? (content as Record<string, unknown>[]).filter((block) => block.type === "image").length
		: 0;
}

/** Ids of the inputs queued behind the running work, the ones `sessions.clearQueue` withdraws. */
export function queuedSubmissionIds(view: DurableView): unknown[] {
	return queuedUserInputs(view).map((item) => item.id);
}

/** The images of a user message (by transcript item id) or of a tool result (by tool call id). */
export function imagesOf(view: DurableView, target: { itemId?: string; toolCallId?: string }): ImageData[] {
	for (const entry of view.entries) {
		const message = entry.model?.[entry.model.length - 1];
		if (!message) continue;
		const wanted =
			(isUserEntry(entry) && target.itemId === `u${entry.id}`) ||
			(entry.kind === "pi.tool-result" && target.toolCallId !== undefined && message.toolCallId === target.toolCallId);
		if (!wanted || !Array.isArray(message.content)) continue;
		return (message.content as Record<string, unknown>[])
			.filter((block) => block.type === "image" && typeof block.data === "string")
			.map((block) => ({ mimeType: String(block.mimeType ?? "image/png"), data: String(block.data) }));
	}
	return [];
}

/** The entry just before a transcript item's, or undefined when the item is the first thing in the transcript. */
export function entryBefore(view: DurableView, entryId: string): { found: boolean; previous?: string } {
	let previous: string | undefined;
	for (const entry of view.entries) {
		if (String(entry.id) === entryId) return { found: true, ...(previous === undefined ? {} : { previous }) };
		previous = String(entry.id);
	}
	return { found: false };
}

export function lastEntryId(view: DurableView): string | undefined {
	const last = view.entries[view.entries.length - 1];
	return last === undefined ? undefined : String(last.id);
}

/** Whether the conversation's last run ended because it was stopped. */
export function lastRunAborted(view: DurableView): boolean {
	return ((view.docs["pi.live"] ?? {}) as LiveDoc).runFailure?.reason === "aborted";
}
