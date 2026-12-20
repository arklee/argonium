/**
 * Argon's own transcript model. The backend translates pi messages and events into these
 * types; frontends never see pi types directly, so a pi upgrade only touches the backend adapter.
 */

/** pi display diff for one file (lines start with "+", "-" or " ", then a line number). */
export interface FileDiff {
	/** Path as named by the tool, matching display.files[].path; source path for a move. */
	path: string;
	diff: string;
	/** Only a successful edit with a gateway-held, verifiable original may carry this handle. */
	undoId?: string;
	/** The original diff stays visible after undo. */
	undone?: boolean;
}

/** Net change of one file over a turn. */
export interface TurnFileChange {
	/** Path as the first tool that changed it named it (matches FileDiff.path of that call). */
	path: string;
	/**
	 * Display diff from the file as it was before the turn's first change to it to the file after the last one.
	 * Absent when it could not be computed (binary, too large, unreadable): show that call's own diffs instead.
	 */
	diff?: string;
}

/**
 * Net file changes of one turn (a run of consecutive assistant items), from a baseline taken before each file's
 * first change: a file edited several times shows one diff, and a change undone later shows none.
 */
export interface TurnDiff {
	id: string;
	/** Every tool call (top-level or nested) whose file changes it covers, including ones whose net change is nil. */
	toolCallIds: string[];
	/** Files whose content differs from the baseline, in the order first changed. */
	files: TurnFileChange[];
}

export interface UsageInfo {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	totalTokens: number;
	costTotal: number;
}

export type SubagentRunStatus = "queued" | "running" | "done" | "failed" | "aborted";

/** Lifecycle of a background-capable subagent (docs/subagents.md). */
export type SubagentStatus = "queued" | "running" | "completed" | "failed" | "stopped" | "interrupted";

/**
 * Where a finished round's result stands with the parent's model: `pending` waits in the outbox, `held`
 * waits for the next turn because the parent's last run was stopped or failed, `delivered` was sent as a
 * notice, `read` was fetched with get_subagent_result first, `inline` was a foreground tool result.
 */
export type SubagentDelivery = "pending" | "held" | "delivered" | "read" | "inline";

/** One delegation owned by a parent session (`SessionState.subagents`). */
export interface SubagentRecord {
	/** External sessions have no Pi transcript path. Only the latest task and report are published. */
	external?: { transport: "cli" | "acp"; resumable: boolean; task: string; report?: string };
	/** Short id, unique within the parent session. */
	id: string;
	/** Name the user and the model address it by: the caller's `name`, otherwise the type numbered (`explore-2`). */
	handle: string;
	/** Agent type (definition name). */
	agent: string;
	agentDisplayName?: string;
	/** Badge color from the agent definition: a named color or `#rrggbb`. */
	agentColor?: string;
	/** 3-5 word label given by the caller (or derived from the text for `@` mentions). */
	description: string;
	/** The first task text. */
	prompt: string;
	/** `tool`: started by the model's Agent call; `mention`: started by the user with `@type`. */
	origin: "tool" | "mention";
	/** Agent tool call that started it, in the parent transcript. */
	toolCallId?: string;
	/** Current (or last) round's mode. Foreground can only move to background. */
	mode: "foreground" | "background";
	status: SubagentStatus;
	/** 1-based; each continuation starts a new round in the same child session. */
	round: number;
	/** Child session was forked from the parent's history. */
	inheritContext: boolean;
	/** Loaded child session id while it is loaded. */
	sessionId?: string;
	/** Opaque backend path of the child session file (for sessions.open). */
	sessionPath?: string;
	/** "provider/id" label. */
	model?: string;
	thinkingLevel?: string;
	createdAt: number;
	/** Current round's start. */
	startedAt?: number;
	/** Current round's end. */
	endedAt?: number;
	/** Totals across rounds. */
	tokens?: number;
	toolUses?: number;
	/** Turns in the current round, and its limit. */
	turns?: number;
	maxTurns?: number;
	/** One line on what it is doing now (running only), e.g. "bash: npm test". */
	activity?: string;
	/** It has a pending interaction (tool approval etc.) in the parent's queue. */
	waitingApproval?: boolean;
	/** Start of the last round's final report; the full text comes from get_subagent_result. */
	resultPreview?: string;
	error?: string;
	/** Files changed in the last round. */
	changedFiles?: { path: string; added: number; removed: number }[];
	failedCommands?: number;
	/** Set once a round has finished. */
	delivery?: SubagentDelivery;
	/** Notes for the caller, e.g. "stopped at the turn limit", "agent model ignored when forking". */
	notes?: string[];
}

/** `notice` items with variant "subagent". */
export interface SubagentNoticeInfo {
	/** `started`: the user started or steered one with `@`; `results`: finished rounds were sent to the model. */
	event: "started" | "results";
	subagentIds: string[];
	/** Results queued for the next turn instead of starting one (the parent's last run was stopped or failed). */
	held?: boolean;
}

/** One subagent run inside a `subagent` tool call, rendered as a live status card. */
export interface SubagentRunItem {
	/** 1-based slot index when running multiple tasks in parallel. */
	index?: number;
	agent: string;
	/** UI label from the agent definition's `display_name` (cosmetic; `agent` stays the type). */
	agentDisplayName?: string;
	/** Badge color from the agent definition (`color`): a named color or `#rrggbb`. */
	agentColor?: string;
	/** Memorable run name given by the caller (`name` param); addressable as `@name` for resume. */
	runName?: string;
	task: string;
	status: SubagentRunStatus;
	/** Loaded child session id, when available. */
	sessionId?: string;
	/** Opaque backend-side path of the child session file (for `sessions.open`). */
	sessionPath?: string;
	model?: string;
	thinkingLevel?: string;
	tokens?: number;
	durationMs?: number;
	changedFileCount?: number;
	failedCommandCount?: number;
	error?: string;
}

/**
 * How a tool call should be shown (decisions D13). The backend describes each call by meaning, not by
 * tool name, so a new tool that fits an existing kind needs no frontend change. Frontends render by
 * `kind`, may override per tool (source + name), and must treat an unknown `kind` like "generic",
 * using `title` / `summary` and the raw args and output.
 */
export type ToolDisplay = ToolDisplayBase &
	/** `background`: the call asked to run in the background from the start (`run_in_background`). */
	(
		| { kind: "shell"; command: string; cwd?: string; background?: boolean }
		| { kind: "file_read"; path: string; offset?: number; limit?: number }
		/** One entry per file, so multi-file patches fit. Diffs live in `ToolCallState.diffs`, matched by `files[].path`. */
		| { kind: "file_change"; files: { path: string; op?: "add" | "update" | "delete" | "move"; movePath?: string }[] }
		/** content: grep-like; files: find-like; list: ls-like. */
		| { kind: "search"; mode: "content" | "files" | "list"; pattern?: string; path?: string }
		/** Code that calls other tools (a script entry). Its nested calls are shown under it. */
		| { kind: "script"; language: string; source: string }
		/** Resumes a script that yielded (`wait`); the calls it dispatches are nested under it like a script's. */
		| { kind: "script_wait"; cellId?: string }
		/**
		 * Acts on a background process started by a shell call (decisions D62): `poll` reads new output, `write` sends
		 * input (`input`, as typed), `stop` ends it. `processId` matches `ExecProcess.id`.
		 */
		| { kind: "process"; action: "poll" | "write" | "stop"; processId?: number; input?: string }
		/** One or more isolated subagent runs launched by the `subagent` tool. */
		/** Legacy synchronous `subagent` tool (sessions recorded before D47). */
		| { kind: "subagent"; mode: "single" | "parallel"; runs: SubagentRunItem[] }
		/** `Agent` tool call (D47): live data comes from `SessionState.subagents` by id. */
		| { kind: "agent"; subagentId?: string; agent: string; description: string }
		| { kind: "generic" }
	);

export interface ToolDisplayBase {
	/** Short label for the card header, usually the tool name. */
	title: string;
	/** One line describing this call, e.g. the command or the path. */
	summary?: string;
	/**
	 * While the arguments stream (decisions D62): the argument whose partial string value is this kind's main text
	 * (shell `command`, script `source`, file_read `path`), so clients can show it live between display updates.
	 * Ignored once the call is complete.
	 */
	streamArg?: string;
}

export type ToolDisplayKind = ToolDisplay["kind"];

export type AssistantBlock =
	| { type: "text"; text: string }
	| { type: "thinking"; text: string; redacted?: boolean }
	| {
			type: "toolCall";
			toolCallId: string;
			name: string;
			args: unknown;
			argsText?: string;
			/** Set once the call is complete (not while its arguments stream). */
			display?: ToolDisplay;
			/** Where the tool comes from (pi's ToolInfo.sourceInfo.source); absent when the tool is gone. */
			source?: string;
	  };

export type ToolStatus = "pending" | "running" | "done" | "error" | "blocked";

/** The pipe can outlive the tool invocation and even the agent run. */
export interface ExecProcess {
	id: number;
	startedAt: number;
	output: string;
	status: "running" | "stopped" | "exited" | "failed";
	exitCode?: number;
	durationMs?: number;
}

/** A running background command, listed even when its tool row is on another branch ("codex.process"). */
export interface BackgroundProcess {
	id: number;
	toolCallId: string;
	command: string;
	startedAt: number;
}

export type InteractionResult =
	| { kind: "ask"; questions: { title: string; answer: string; notes?: string }[]; cancelled: boolean }
	| { kind: "plan"; decision: "implement" | "implement_fresh" | "revise"; feedback?: string };

/** A turn's task list at this point in its history, without live editing authority. */
export type TodoSnapshot = {
	/** Stable across edits; absent on old recordings. */
	listId?: string;
	/** First durable submission of the execution that adopted this list, not the latest tool call. */
	runId?: string;
	items: {
		id?: string;
		step: string;
		description?: string;
		status: "pending" | "in_progress" | "completed" | "skipped" | "failed";
	}[];
	explanation?: string;
};

/** Skipped work isn't a success or part of the denominator. Failures still need attention. */
export function todoProgress(items: TodoSnapshot["items"]) {
	let done = 0;
	let skipped = 0;
	let failed = 0;
	for (const { status } of items) {
		if (status === "completed") done++;
		else if (status === "skipped") skipped++;
		else if (status === "failed") failed++;
	}
	const total = items.length - skipped;
	return { done, total, skipped, failed, finished: items.length > 0 && done === total };
}

export interface ToolCallState {
	todo?: TodoSnapshot;
	/** Structured human response for the transcript, independent of the model-facing text. */
	interactionResult?: InteractionResult;
	process?: ExecProcess;
	toolCallId: string;
	name: string;
	args: unknown;
	status: ToolStatus;
	/** Tool namespaces this running call is actually waiting for, not all connecting servers. */
	waitingNamespaces?: string[];
	/** Text output; while running this holds the latest partial output. */
	output?: string;
	/** Number of images in the result (images are not sent inline yet). */
	imageCount?: number;
	imageModel?: { requested: string; reported?: string };
	durationMs?: number;
	/**
	 * Per-file previews and results in pi's display diff format (lines start with "+", "-" or " ", then a line number).
	 * A preview before the tool runs, replaced by the actual change when it has finished.
	 */
	diffs?: FileDiff[];
	/**
	 * Set for calls another tool made (e.g. a codemode script); ids look like `<parent id>/<n>`. Such
	 * calls have no transcript block, so they carry their own display and source.
	 */
	parentToolCallId?: string;
	display?: ToolDisplay;
	source?: string;
	/** Source recorded at execution time. Older histories may only have the current registry hint. */
	recordedSource?: string;
	/** What the tool's own renderers (pi's renderCall / renderResult) draw, when it has them (decisions D27). */
	extensionView?: ExtensionToolView;
}

/**
 * Lines a pi extension renderer produced, rendered headlessly at 100 columns with pi's dark theme. They
 * keep ANSI SGR sequences (colors, bold, …); clients show them as a styled monospace block.
 */
export interface ExtensionToolView {
	call?: string[];
	result?: string[];
}

export type TranscriptItem =
	| {
			kind: "user";
			/** A steer actually delivered inside the execution, never merely queued. */
			todoCarry?: { callId: string; snapshot: TodoSnapshot };
			id: string;
			/** Persisted session entry ID; matches `id` for loaded history and is attached once saved for live items. */
			entryId?: string;
			text: string;
			imageCount: number;
			timestamp: number;
			/** Id of the person who wrote it (capability "users"). Absent: unknown, or from before people existed. */
			author?: string;
	  }
	| {
			kind: "assistant";
			/** Explicit Continue starts a new execution without inventing a user message. */
			todoResume?: { callId: string; snapshot: TodoSnapshot };
			id: string;
			/** Persisted session entry ID; matches `id` for loaded history and is attached once saved for live items. */
			entryId?: string;
			blocks: AssistantBlock[];
			provider?: string;
			model?: string;
			stopReason?: string;
			errorMessage?: string;
			usage?: UsageInfo;
			streaming: boolean;
			/** When the request started (pi's message timestamp). */
			timestamp: number;
			/** When the message finished streaming. Absent while streaming and for history recorded before Argon kept it. */
			completedAt?: number;
			/**
			 * Milliseconds from the first streamed token to the end of the message, for output speed
			 * (usage.output / generationMs). Absent when unknown.
			 */
			generationMs?: number;
	  }
	| {
			/** Non-chat entries such as compaction summaries, user bash runs, extension messages. */
			kind: "notice";
			id: string;
			/** Persisted session entry ID; matches `id` for loaded history and is attached once saved for live items. */
			entryId?: string;
			variant: "compaction" | "branchSummary" | "bash" | "custom" | "error" | "info" | "subagent";
			/** subagent only. */
			subagent?: SubagentNoticeInfo;
			/** Shell results recorded together. The first uses this notice's title and text. */
			shell?: {
				/** Original launch, persisted even after the live job leaves the task panel. */
				toolCallId?: string;
				/** Recorded without continuing the assistant's turn. */
				passive?: boolean;
				additional: { title: string; text?: string; toolCallId?: string }[];
			};
			title: string;
			text?: string;
			/** Model usage reported for a compaction or branch summary. */
			usage?: UsageInfo;
			/** compaction only: the older history is an opaque server checkpoint, with no readable summary. */
			remoteCheckpoint?: boolean;
			/**
			 * custom only: what the extension's message or entry renderer draws (ANSI lines, as in
			 * ExtensionToolView). Shown instead of `text` when present.
			 */
			lines?: string[];
			timestamp: number;
	  };

export type TranscriptItemKind = TranscriptItem["kind"];
