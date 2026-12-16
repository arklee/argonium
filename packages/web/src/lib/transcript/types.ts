/**
 * The transcript's reading model (decisions D45). A pure view of SessionState in two steps:
 *
 *   build.ts  SessionState items + tools → Turn[]   (scripts flattened, groups cut, summaries counted)
 *   rows.ts   Turn[] + the user's open choices → Row[]   (what the virtual list shows)
 *
 * Components only draw rows; every rule about grouping, folding and live status lives in these two
 * files and their tests.
 */

import type { ToolCallState, ToolDisplay, TranscriptItem } from "@argonium/shared";

export type AssistantItem = Extract<TranscriptItem, { kind: "assistant" }>;
export type UserItem = Extract<TranscriptItem, { kind: "user" }>;
export type NoticeItem = Extract<TranscriptItem, { kind: "notice" }>;
export type Tools = Record<string, ToolCallState>;

/**
 * One tool call as the transcript shows it: a top-level call (from its assistant block) or a call a
 * script made (from its ToolCallState). `display` is always resolved (backend's, else inferred
 * from the streaming arguments).
 */
export interface CallRef {
	toolCallId: string;
	name: string;
	args: unknown;
	argsText?: string;
	display: ToolDisplay;
	source?: string;
}

/** A member of a process group. */
export type Step =
	| { type: "thought"; key: string; text: string; streaming: boolean }
	| { type: "call"; key: string; call: CallRef }
	/**
	 * A script whose calls are already listed before it as ordinary steps: one quiet line
	 * ("the N steps above ran via a script") that opens the script and its output.
	 */
	| { type: "script"; key: string; call: CallRef; count: number };

/** `process`: acting on a background command (its `CategoryCount.title` is the action). */
export type ToolCategory = "read" | "search" | "list" | "command" | "edit" | "process" | "other";

export interface CategoryCount {
	category: ToolCategory;
	/** Tool title, for "other". */
	title?: string;
	count: number;
}

export interface GroupSummary {
	/** Calls by category, in first-seen order. Edits count files; script steps count nothing. */
	counts: CategoryCount[];
	/**
	 * What the group is doing now, only while it is live: the latest running (else pending) call, else a
	 * streaming thought (`title` is its latest bold heading). Undefined between steps.
	 */
	active?: { type: "call"; call: CallRef } | { type: "thinking"; title?: string };
	/** Calls that ended in error or were blocked. */
	failed: number;
}

/** Thoughts and calls between two boundaries (a reply, a pinned call, or the turn's ends). */
export interface Group {
	/** The key of the assistant block its first step came from: stable while the group grows. */
	key: string;
	steps: Step[];
	/** Still growing: the turn's last entry while the turn runs. */
	live: boolean;
	summary: GroupSummary;
}

export type TurnEntry =
	| { type: "group"; group: Group }
	/**
	 * Visible assistant text. `final`: the finished turn's answer (text of its last message after that
	 * message's last tool call); always false while the turn runs.
	 */
	| { type: "reply"; key: string; text: string; streaming: boolean; final: boolean }
	/** A call that must stay in view (its renderer has an inline view: images, sources, subagents). */
	| { type: "pinned"; key: string; call: CallRef }
	/** A notice that continued the turn instead of ending it: subagent results (decisions D55). */
	| { type: "notice"; key: string; item: NoticeItem };

export type TurnStatus = "running" | "done" | "failed" | "stopped";

export interface Turn {
	/** The first assistant item's id. */
	id: string;
	user?: UserItem;
	items: AssistantItem[];
	entries: TurnEntry[];
	status: TurnStatus;
	/** The last message's error, for "failed". */
	errorMessage?: string;
	/** The user message's time, else the first request's. */
	startedAt: number;
	/** The last message's end, once the turn is not running and it is known. */
	endedAt?: number;
	/** Output tokens per second over the messages that report both. */
	tokensPerSecond?: number;
	/**
	 * Entries before this index belong to stretches of the turn that already ended normally (decisions D55):
	 * only they fold. All entries for a turn that ended normally, none for a single stretch still running.
	 */
	settled: number;
	/** Working time of the settled stretches, without the waits between them. */
	settledMs?: number;
	/** Working time of every stretch that is not running. */
	workMs?: number;
	/** When the last stretch started: the user message, else the notice that continued the turn. */
	liveStartedAt: number;
}

/** A transcript item that is not part of a turn. */
export type Segment = { type: "item"; item: UserItem | NoticeItem } | { type: "turn"; turn: Turn };

export interface BuildOptions {
	/** The session is running: the last turn (if it is the last segment) is "running". */
	running: boolean;
	/** Whether a call stands as a pinned entry instead of a group step (the UI decides from its renderers). */
	isPinned: (call: CallRef, tools: Tools) => boolean;
}

/** The user's open/closed choices, by turn id and by group key. Missing = the default. */
export interface OpenChoices {
	turns: ReadonlyMap<string, boolean>;
	groups: ReadonlyMap<string, boolean>;
}

/** The one live line at the bottom of a running transcript. */
export type LiveStatus =
	| { type: "retry"; attempt: number; maxAttempts: number; errorMessage: string }
	| { type: "compacting" }
	/** `message`: an extension's working message. */
	| { type: "working"; message?: string };

export type Row =
	| { kind: "user"; key: string; item: UserItem }
	| { kind: "notice"; key: string; item: NoticeItem }
	/** "Worked for 1m 12s": only for a finished ("done") turn that has something to fold. */
	| { kind: "turnHeader"; key: string; turn: Turn; open: boolean }
	/**
	 * `folded`: present on rows a finished turn's fold controls; true while the turn is folded (the row stays
	 * in the list, drawn shut, so folding animates).
	 */
	| { kind: "group"; key: string; turn: Turn; group: Group; open: boolean; folded?: boolean }
	| { kind: "reply"; key: string; turn: Turn; reply: Extract<TurnEntry, { type: "reply" }>; folded?: boolean }
	| { kind: "pinned"; key: string; turn: Turn; call: CallRef }
	/** A notice inside a turn (decisions D55): one process-style line. */
	| { kind: "turnNotice"; key: string; turn: Turn; item: NoticeItem; folded?: boolean }
	/** After a turn that is not running: failure / stopped notice, actions, time and changes. */
	| { kind: "footer"; key: string; turn: Turn; last: boolean }
	/** While the session works: timer and what it waits on. Always the last row. */
	| { kind: "status"; key: "status"; status: LiveStatus; startedAt?: number };

export type RowKind = Row["kind"];
