/**
 * Argonium wire protocol (client <-> gateway).
 *
 * Rules (see CLAUDE.md):
 * - Everything here must be JSON-serializable. No functions, class instances, Dates, Buffers.
 * - The backend is always treated as remote, even when it runs on localhost.
 * - Paths are opaque strings that belong to the backend's environment; clients never do IO with them.
 */

import type {
	BackgroundProcess,
	ExtensionToolView,
	FileDiff,
	SubagentRecord,
	ToolCallState,
	ToolDisplay,
	ToolDisplayKind,
	TranscriptItem,
	TurnDiff,
	UsageInfo,
} from "./transcript.ts";

/**
 * Version policy (docs/remote.md "版本兼容"): additive changes (new methods, optional fields, event
 * types, capabilities) keep the version; peers ignore what they do not know. Only a change that an
 * older peer would misread bumps PROTOCOL_VERSION, and MIN_PROTOCOL_VERSION moves only when this build
 * drops support for the older protocol. Peers connect when their [min, version] ranges overlap.
 */
export const PROTOCOL_VERSION = 5;
export const MIN_PROTOCOL_VERSION = 5;

/**
 * Optional features a backend announces in `welcome`. Clients enable a feature only when the backend
 * lists it and fall back (or say "remote too old") otherwise; never compare argonVersion.
 * - "heartbeat": answers `ping` frames with `pong`.
 * - "settings.prompt": owner-only system prompt defaults and versioned overrides.
 * - "network.proxy": owner-managed HTTP(S) policy for model and AI service requests.
 * - "permissions.scopes": session, project and gateway permission rules.
 * - "system.notifications": live notification events and sessions.list.includeEmptyId for click routing.
 * - "upload.chunked": files.uploadBegin / uploadChunk / uploadCommit / uploadAbort.
 * - "interaction.ask": structured questions; also announced by clients in hello. Without it the
 *   backend presents asks as editor interactions with a JSON answer template.
 * - "fs.tree": fs.listDir understands `tree` (decisions D26). Without it, the side panel's file tree
 *   falls back to plain listings (no dotfiles, no gitignore filtering).
 * - "fs.places": `fs.places` (home folder, disks and mounted volumes to start browsing from) and
 *   `fs.listDir`'s `markRepos` (`DirEntry.isRepo`).
 * - "fs.listDir.includeHidden": fs.listDir can include dot-prefixed entries in plain listings.
 * - "fs.findFiles": fs.findFiles, fuzzy file search for Quick Open (decisions D43). Without it the client
 *   hides Quick Open.
 * - "fs.write": fs.writeFile (decisions D42, docs/editor.md) and `FileContent.hash`. Without it the side
 *   panel's editor is read-only.
 * - "git": read-only Git methods and `git_changed`. Absent when
 *   git is not installed on the backend machine.
 * - "git.write": owner-only local staging and commits, guarded by the last status revision.
 * - "terminal": terminal.* methods and `terminal_event` frames (decisions D26). Absent when the PTY
 *   module cannot load on the backend machine.
 * - "terminal.startDir": terminal.create accepts `startDir` (declared together with "terminal").
 * - "ui.extensions": generic per-session extension GUI calls, state, and events (D28).
 * - "subagents": built-in subagent tool, read-only child session inspection, and `subagents.list`.
 * - "subagents.manage": creating, editing, and deleting/resetting user subagent presets (`subagents.save`, `subagents.delete`).
 * - "subagents.customize": the custom-subagents switch (`subagents.setCustomize`, `subagents.list` result's
 *   `customize` / `agentsDir`).
 * - "subagents.steer": `sessions.prompt { streamingBehavior: "steer" }` is accepted on a read-only subagent
 *   session while its run is in progress (it redirects the child after its current tool).
 * - "subagents.mention": `subagents.mention` (a leading `@agent` in the composer runs that agent directly).
 * - "subagents.async": background subagents (D47, docs/subagents.md): `SessionState.subagents`, the
 *   `subagent_changed` event, `subagents.steer` / `stop` / `background` / `deliver`, `Interaction.subagent`,
 *   `SubagentSettings.maxConcurrent` / `inheritContext`, and the extended `subagents.mention` dispositions.
 *   Backends with it no longer declare "subagents.steer" (a child session's composer uses `subagents.steer`).
 * - "planMode": Plan Mode (decisions D50, docs/plan-mode.md): `SessionState.planMode`, the `plan_mode_changed`
 *   event, `sessions.setPlanMode`, `plan_approval` interactions.
 * - "providers.instances": a provider is something the user added, of a type (`providers.types / add / update /
 *   setEnabled / references`, `ProviderInfo.type`).
 * - "models.maxThinking": persists the `max` thinking level for models, defaults and subagent overrides.
 *   Older backends may advertise `max` in a session even though they cannot remember that choice.
 * - "providers.account": plugin account usage/quota reads (`providers.accountUsage`) and daily check-ins
 *   (`providers.checkin`), plus `ProviderInfo.accountFeatures`. Check-ins are manual only.
 * - "providers.multiAccount": plugin accounts can be added (`accounts.add`) and renamed or removed
 *   (`accounts.rename / remove`, `ProviderInfo.baseProvider / accountLabel / multiAccount`). Each account is
 *   its own provider instance whose models are `<account provider id>/<model id>`. There is no account pool.
 * - "sessions.worker.v1": multi-worker connections survive individual restarts. Developer clients use
 *   welcome.workers and worker_changed to reopen affected sessions and discard previous generations.
 * - "workers.manage.v1": dedicated local owner connection for worker status and retry during outages.
 * - "sessions.tree": visual session tree inspection, navigation (`sessions.getTree`,
 *   `sessions.navigateTree`), entry bookmarking (`sessions.setEntryLabel`), and cloning from a
 *   specific leaf (`sessions.clone { leafId }`).
 * - "sessions.contextBreakdown": heuristic context composition and autocompact headroom (`sessions.getContextBreakdown`).
 * - "sessions.predictPrompt": opt-in, temporary next-message samples after a live reply.
 * - "codex.process": background command state and sessions.stopProcess (always announced since protocol 5)
 * - "sessions.skills": per-session skill choices (`SessionState.skills`, `skills_changed`, `sessions.setSkillEnabled`).
 * - "sessions.reloadResources": reload pi resources for one session without reloading other sessions.
 * - "aiServices" allows the owner to list, configure and check gateway search, voice and image sources.
 * - "audio.transcribe" supports `audio.transcriptionStatus` and `audio.start / append / finish / cancel`.
 *   The client records and the gateway streams or uploads audio to the selected transcription service.
 * - "browser.modes": `BrowserSettings.mode` / `autoLaunch` and the `browser.status` / `browser.launch` methods
 *   (decisions D61). Without it the client shows the legacy `provider` / `headless` settings.
 * - "browser.launch": local Desktop only, manually managed Chrome with a fixed profile and endpoint.
 *   Does not imply support for the legacy mode settings or agent access.
 */
export type Capability =
	| "sessions.worker.v1"
	| "workers.manage.v1"
	| "sync.chord.v1"
	| "collaboration.roles"
	| "collaboration.owner"
	| "collaboration.member"
	| "aiServices"
	// Features a gateway may not have at all; their settings pages show only when advertised.
	| "plugins"
	| "mcp"
	| "settings.prompt"
	| "network.proxy"
	| "permissions.scopes"
	| "projects.trust"
	| "devices"
	/** People with devices of their own, administrators, and per-project access (users.*, `author`, `createdBy`). */
	| "users"
	| "heartbeat"
	| "upload.chunked"
	| "system.notifications"
	| "interaction.ask"
	| "fs.tree"
	| "fs.tree.includeIgnored"
	| "fs.listDir.includeHidden"
	| "fs.places"
	| "fs.manage"
	| "fs.write"
	| "fs.findFiles"
	| "fs.search"
	| "fs.inlineImage"
	| "git"
	| "git.write"
	| "git.commitDiff"
	| "git.commitFiles"
	| "terminal"
	| "terminal.startDir"
	| "terminal.rename"
	| "ui.extensions"
	| "subagents"
	| "subagents.manage"
	| "subagents.customize"
	| "subagents.steer"
	| "subagents.mention"
	| "subagents.async"
	| "planMode"
	| "models.maxThinking"
	| "models.preferences"
	| "providers.instances"
	| "providers.account"
	| "providers.multiAccount"
	| "sessions.continue"
	| "sessions.undoEdits"
	| "sessions.sendPending"
	| "sessions.tree"
	| "sessions.history"
	| "sessions.treeSummary"
	| "sessions.contextBreakdown"
	| "sessions.predictPrompt"
	| "jobs.inspect"
	| "codex.process"
	| "sessions.skills"
	| "sessions.reloadResources"
	| "audio.live"
	| "skydive.offer"
	| "audio.transcribe"
	| "onboarding"
	| "browser.modes"
	| "browser.status"
	| "browser.launch"
	| "browser.stop"
	/** Folderless sessions: `sessions.create { folderless }`, `sessions.folderlessInfo` (decisions D53). */
	| "sessions.folderless";

// ---------------------------------------------------------------------------
// Domain types
// ---------------------------------------------------------------------------

export interface EnvironmentInfo {
	/** Stable id of the backend environment (persisted on the backend machine). */
	id: string;
	name: string;
	hostname: string;
	platform: string;
	homeDir: string;
	/**
	 * Default parent directory of folderless sessions' directories, used when `ArgonSettings.folderlessRoot`
	 * is unset (capability "sessions.folderless", decisions D53). Display only.
	 */
	folderlessDefaultRoot?: string;
	argonVersion: string;
	piVersion: string;
	/** Whether the OS sandbox (decisions D15) works on the backend machine. */
	sandbox: SandboxSupport;
}

/**
 * Outbound HTTP/HTTPS proxy policy for gateway requests.
 * - auto (default): use HTTP(S)_PROXY / NO_PROXY from the gateway's environment.
 * - direct: bypass all proxies, ignoring environment variables.
 * - manual: route HTTP and HTTPS requests through `url` (http:// or https://), bypassing `noProxy`.
 */
export interface ProxySetting {
	mode: "auto" | "direct" | "manual";
	/** HTTP/HTTPS proxy URL for manual mode (e.g. "http://127.0.0.1:7890"). */
	url?: string;
	/** Comma-separated bypass list for manual mode (e.g. "localhost,127.0.0.1,.internal"). */
	noProxy?: string;
}

export interface ProxyStatus {
	/** Effective HTTP/HTTPS proxy URL currently in use (password redacted), or undefined when direct. */
	effectiveUrl?: string;
	/** Effective NO_PROXY bypass rules currently in use. */
	effectiveNoProxy?: string;
	/**
	 * Where the effective proxy came from:
	 * - "none": direct connection (mode is "direct", or no HTTP/HTTPS proxy is configured/detected)
	 * - "manual": from `ArgonSettings.proxy.url`
	 * - "environment": from this environment's HTTP(S)_PROXY variables
	 */
	source: "none" | "manual" | "environment";
}

/**
 * OS sandbox availability on the backend machine. Only macOS (Seatbelt) is implemented; elsewhere
 * `supported` is false and the "ask" permission mode is unavailable (sessions run in "auto").
 * `supported` true with `reason` set means the platform supports it but initialization failed:
 * shell commands are refused (fail-closed) until it is fixed.
 */
export interface SandboxSupport {
	supported: boolean;
	mechanism?: "seatbelt" | "bwrap" | "windows-acl" | "mxc";
	enforcement?: "full" | "partial";
	networkIsolation?: boolean;
	/** Includes network isolation for read-only commands even when workspace commands can connect. */
	readOnlyShell?: boolean;
	reason?: string;
}

export interface ModelRef {
	provider: string;
	id: string;
}

export interface ModelInfo extends ModelRef {
	/** The account label of the provider instance. */
	providerName?: string;
	name: string;
	reasoning: boolean;
	/** In display order. Absent on older backends. */
	thinkingLevels?: ThinkingLevel[];
	contextWindow?: number;
	/** Supports provider-native web search (the built-in `web_search` tool). Absent from older backends. */
	webSearch?: boolean;
}

export const THINKING_LEVELS = ["off", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
export type KnownThinkingLevel = (typeof THINKING_LEVELS)[number];
export type ThinkingLevel = KnownThinkingLevel | (string & {});

export function isKnownThinkingLevel(value: unknown): value is KnownThinkingLevel {
	return THINKING_LEVELS.some((level) => level === value);
}

/**
 * "read-only": reading files (outside read-deny) is automatic; file writes and shell commands run
 * in a read-only OS sandbox (or ask when no OS sandbox is available).
 * "workspace-write": file writes inside writable roots and sandboxed shell commands run without
 * asking; anything leaving the sandbox asks.
 * "full-access": no sandbox, nothing asks.
 */
export type PermissionMode = "read-only" | "workspace-write" | "full-access";

export function normalizePermissionMode(value: unknown): PermissionMode | undefined {
	switch (value) {
		case "read-only":
			return "read-only";
		case "workspace-write":
		case "ask":
		case "default":
			return "workspace-write";
		case "full-access":
		case "auto":
		case "fullAccess":
			return "full-access";
		default:
			return undefined;
	}
}

export interface SessionSummary {
	/** Only conversations explicitly shared by a developer appear in the member view. */
	shared?: boolean;
	sessionId: string;
	/** Backend-side path of the session file. Opaque to clients. */
	sessionPath: string;
	cwd: string;
	name?: string;
	/** Text of the first user message, for titles and search; may be truncated (newer backends cap it). */
	firstMessage: string;
	messageCount: number;
	createdAt: number;
	modifiedAt: number;
	/**
	 * When the user last sent a message in the session (epoch ms). The list's ordering key: only the
	 * user's own sends move a session, not the agent's replies. Absent (older backends): use modifiedAt.
	 */
	lastPromptAt?: number;
	/** True when the session is currently loaded in the backend. */
	loaded: boolean;
	running: boolean;
	/** Outcome of the most recent settled run, retained across idle unloads and cleared while running. */
	lastRunOutcome?: SessionRunOutcome;
	/** The loaded session has pending interactions (asks, approvals, extension dialogs) waiting for the user. */
	awaitingInput?: boolean;
	/** Work waiting to resume, without a question for the user. */
	waiting?: boolean;
	stopped?: boolean;
	/** Archived sessions are listed apart (Argon preference, per environment). */
	archived?: boolean;
	/** When the session was pinned (epoch ms); pinned sessions are listed apart, newest pin first (D16). */
	pinnedAt?: number;
	/** The session works in its own backend-made directory, not a project (decisions D53). */
	folderless?: true;
	/** Id of the person who started it (capability "users"). */
	createdBy?: string;
}

export type SessionStatus = "idle" | "running";

export type SessionRunOutcome = "completed" | "error";

/** A batch of questions. IDs are assigned by the backend, independent of display text. */
export interface AskPrompt {
	id: string;
	title: string;
	body?: string;
	placeholder?: string;
	multiple: boolean;
	choices: { id: string; label: string; description?: string; recommended?: boolean }[];
}

export interface AskAnswer {
	id: string;
	selections: string[];
	/** Legacy combined text; retained for older clients/backends. */
	text?: string;
	/** User-authored answer, including free-text questions. Mutually exclusive with single-choice selections. */
	customAnswer?: string;
	/** Optional context, never sufficient by itself to answer a question. */
	notes?: string;
}

export type InteractionKind =
	"select" | "confirm" | "input" | "editor" | "tool_approval" | "oauth" | "network_access" | "ask" | "plan_approval";

export interface InteractionBase {
	id: string;
	createdAt: number;
	/** Raised by this subagent of the session ("subagents.async"). */
	subagent?: { id: string; handle: string };
	/** Absolute deadline (ms epoch) after which the backend resolves it with a default. */
	expiresAt?: number;
}

export type Interaction =
	| (InteractionBase & { kind: "ask"; toolCallId: string; prompts: AskPrompt[] })
	| (InteractionBase & { kind: "select"; title: string; options: string[] })
	| (InteractionBase & { kind: "confirm"; title: string; message: string })
	| (InteractionBase & { kind: "input"; title: string; placeholder?: string })
	| (InteractionBase & { kind: "editor"; title: string; prefill?: string })
	/**
	 * Sign in through a browser. The client opens `url`; the backend usually sees the redirect itself
	 * (and resolves the interaction), otherwise the user pastes the redirect URL back as `value`.
	 */
	| (InteractionBase & { kind: "oauth"; title: string; url: string })
	| (InteractionBase & {
			kind: "tool_approval";
			toolCallId: string;
			toolName: string;
			args: unknown;
			/** How to show the call (decisions D62); clients decide by `display.kind`, never by tool name. */
			display?: ToolDisplay;
			/** Preview of the file change, for file-changing tools (see ToolCallState.diffs). */
			diffs?: FileDiff[];
			/** The rule "Always allow" would save, e.g. { tool: "bash", command: "npm test" }. */
			suggestedRule?: PermissionRule;
			/** Only allow or deny this call; neither session nor persistent grants are available. */
			onceOnly?: boolean;
			/** The model asked to run this shell command outside the sandbox. */
			unsandboxed?: boolean;
			/** Escalated sandbox mode requested for this call. */
			requestedMode?: "workspace-write" | "full-access";
			/** Model-supplied reason for requesting wider permissions. */
			justification?: string;
			/** Human-readable description of what "Allow for this session" will grant. */
			sessionGrantLabel?: string;
	  })
	/**
	 * A sandboxed command tried to reach a host that is not in `ArgonSettings.sandbox.allowedDomains`.
	 * Answered with a `decision`: allow (this connection), allow_session, allow_always (saved to
	 * settings), deny.
	 */
	| (InteractionBase & { kind: "network_access"; host: string; port?: number; toolCallId?: string })
	/**
	 * `exit_plan_mode` asks the user to approve the plan ("planMode", decisions D50). Answered with a
	 * `plan` response; cancelling counts as `revise` without feedback.
	 */
	| (InteractionBase & {
			kind: "plan_approval";
			toolCallId: string;
			/** Optional title the model gave. */
			title?: string;
			/** The plan file's content when the tool was called. */
			plan: string;
			/** Backend path of the plan file (opaque to the client; open it through fs.* only). */
			planPath: string;
	  });

export type InteractionResponse =
	| { answers: AskAnswer[] }
	| { cancelled: true }
	| { value: string }
	| { confirmed: boolean }
	/** Remember only the rule suggested by the gateway, in the selected scope. */
	| {
			decision: "allow" | "allow_session" | "allow_project" | "allow_always" | "deny";
			reason?: string;
			rule?: PermissionRule;
	  }
	/**
	 * Answer to `plan_approval`: implement here (leaves Plan Mode), implement in a fresh session (leaves
	 * Plan Mode here and starts a new session seeded with the plan), or keep planning with `feedback`.
	 */
	| { plan: "implement" | "implement_fresh" | "revise"; feedback?: string };

// --- MCP (per session: each session loads its own MCP servers, including the project's mcp.json) ---

export type McpExposure = "codemode" | "deferred" | "direct" | "hidden";

/** `needs-auth`: the server wants an OAuth sign-in. `disconnected`: reconnects on the next call. */
export type McpServerState =
	"disabled" | "starting" | "connecting" | "connected" | "needs-auth" | "failed" | "disconnected" | (string & {});

export interface McpServerStatus {
	name: string;
	/** Config file (backend path) or extension that defines the server. */
	source: string;
	scope?: string;
	/** URL or command line. */
	transport: string;
	enabled: boolean;
	exposure: McpExposure;
	state: McpServerState;
	error?: string;
	/** Result of the last action (e.g. a failed sign-in). */
	message?: string;
	oauth: boolean;
	hasResources: boolean;
	tools: { name: string; description?: string }[];
}

export interface McpStatus {
	configErrors: string[];
	overridden: string[];
	servers: McpServerStatus[];
}

/**
 * "enable" / "disable" apply to this session only (stored in the session, decisions D16); the defaults
 * for new sessions are edited with `mcp.config.*` and `settings.updateArgonProject`.
 */
export type McpAction = "reconnect" | "enable" | "disable" | "signin" | "signout";

// --- MCP configuration (mcp.json files on the backend, decisions D16) ---

/** "global": `$ARGONIUM_HOME/mcp.json`. "project": `<cwd>/.argonium/mcp.json` (used only when trusted). */
export type McpConfigScope = "global" | "project";

/** The part of an mcp.json server entry Argon's form edits; other fields of an existing entry are kept. */
export type McpServerForm =
	| { transport: "stdio"; command: string; args?: string[]; env?: Record<string, string>; cwd?: string }
	| { transport: "http"; url: string; headers?: Record<string, string> };

export interface McpConfigServer {
	name: string;
	/**
	 * Undefined for a project entry that only overrides `enabled` / `exposure` of the global server
	 * with the same name, and for entries the form cannot represent (shown read-only; edit as JSON).
	 */
	form?: McpServerForm;
	/** A project override of a global server (see `form`). */
	override?: boolean;
	/** The file's `enabled` (default true): the default for new sessions, before project settings. */
	enabled: boolean;
	exposure?: McpExposure;
	/** Uses `auth.provider` (a provider login's token; global file only). */
	authProvider?: string;
}

export interface McpConfigFile {
	scope: McpConfigScope;
	/** Backend path. */
	path: string;
	exists: boolean;
	servers: McpConfigServer[];
	/** The file could not be read or parsed; `servers` is then empty. */
	error?: string;
	/** Project scope: pi ignores the file while the project is not trusted. */
	trusted?: boolean;
}

/** A config location: the global file, or a project's (`cwd` required). */
export type McpConfigTarget = { scope: "global" } | { scope: "project"; cwd: string };

export interface ArgonProjectSettings {
	/** New sessions: server name → on/off, over the mcp.json `enabled` default. */
	mcpServers?: Record<string, boolean>;
}

/** A skill available in this session, including those currently switched off. */
export interface SessionSkill {
	path: string;
	name: string;
	description: string;
	/** The session's choice, which may not be in effect yet (see `pending`). */
	enabled: boolean;
	disableModelInvocation: boolean;
	/** The choice was made during a run and takes effect, for prompt and `/skill:` alike, once the run ends. */
	pending?: true;
}

/** A `/command` the session accepts: an extension command, a prompt template, or a skill (`skill:<name>`). */
export interface SlashCommand {
	/** Without the leading slash. */
	name: string;
	description?: string;
	source: "extension" | "prompt" | "skill";
	/** Where it comes from, for display (package name, "builtin", "local"). */
	origin: string;
	/** Whether `sessions.completeCommand` can suggest arguments. */
	completesArguments: boolean;
}

export interface CompletionItem {
	/** Replaces the whole argument text. */
	value: string;
	label: string;
	description?: string;
}

export interface ContextUsageInfo {
	/** Estimated tokens in the context, or null when unknown (e.g. right after compaction). */
	tokens: number | null;
	contextWindow: number;
	/** 0-100, or null when `tokens` is unknown. */
	percent: number | null;
}

/** Where a user message sits among its siblings in the session tree (edits create siblings). */
export interface BranchPoint {
	/** 0-based position among the sibling user messages, oldest first. */
	index: number;
	count: number;
}

export type SessionTreeStepKind = "user" | "llm_call" | "tool_result" | "compaction" | "branch_summary" | "custom";

/** One tool call issued by an `llm_call` step, as the model sent it. */
export interface SessionTreeToolCall {
	/** Provider tool-call id; the matching `tool_result` step carries the same `toolCallId`. */
	id: string;
	name: string;
	/** Arguments as pretty-printed JSON (2-space indent), capped like `fullText`. "{}" when empty. */
	argsJson: string;
	/** Set when the model's arguments text was not a valid JSON object (`argsJson` is then "{}"). */
	argsError?: string;
	/** Namespace of a namespaced tool (e.g. an MCP server), when the provider reported one. */
	namespace?: string;
	/** How the call is shown (decisions D62): clients decide by `display.kind`, never by tool name. */
	display?: ToolDisplay;
}

/** A call a tool made to other tools (e.g. codemode), recorded on its `tool_result` step. Results are not kept, except the text of nested reads (`output`). */
export interface SessionTreeNestedCall {
	id: string;
	name: string;
	/** Captured text of a nested read, possibly only its head. Never fetched from the current file. */
	output?: string;
	/** Pretty-printed JSON arguments; absent when pi dropped them for size (see `argsBytes`). */
	argsJson?: string;
	argsBytes?: number;
	/** How the call is shown (decisions D62); absent when its arguments were dropped. */
	display?: ToolDisplay;
	status: "ok" | "error" | "unfinished";
	error?: string;
	durationMs?: number;
}

/** One granular entry inside a folded SessionTreeNode (1:1 with a raw session entry). */
export interface SessionTreeStep {
	entryId: string;
	kind: SessionTreeStepKind;
	timestamp: number;
	label?: string;
	preview: string;
	fullText?: string;
	model?: string;
	toolNames?: string[];
	toolCallCount?: number;
	isError?: boolean;
	aborted?: boolean;
	usage?: UsageInfo;
	/** `llm_call`: tool calls in the order the model sent them. */
	toolCalls?: SessionTreeToolCall[];
	/** `llm_call`: reasoning text, capped like `fullText`; "[redacted]" for redacted thinking blocks. */
	thinking?: string;
	/** `llm_call`: pi stop reason ("stop", "toolUse", "length", "error", "aborted", ...). */
	stopReason?: string;
	/** `llm_call`: request start to message end. `tool_result`: tool execution time. */
	durationMs?: number;
	/** `tool_result`: id of the call this result answers. */
	toolCallId?: string;
	/** `tool_result`: the tool's structured `details` as pretty JSON (binary strings elided), capped like `fullText`. */
	detailsJson?: string;
	/** `tool_result`: number of images in the result content. */
	imageCount?: number;
	/** `tool_result`: calls the tool made to other tools. */
	nestedCalls?: SessionTreeNestedCall[];
}

export type SessionTreeNodeKind = "turn" | "compaction" | "branch_summary" | "entry";

/** Projected visual node in the session tree (a folded turn, a branch split, or a milestone). */
export interface SessionTreeNode {
	id: string;
	parentId: string | null;
	childIds: string[];
	kind: SessionTreeNodeKind;
	entryIds: string[];
	headEntryId: string;
	tailEntryId: string;
	userEntryId?: string;
	timestamp: number;
	label?: string;
	userPreview?: string;
	assistantPreview?: string;
	toolCallCount: number;
	llmCallCount: number;
	model?: string;
	totalUsage?: UsageInfo;
	isError?: boolean;
	aborted?: boolean;
	steps: SessionTreeStep[];
	isOnActivePath: boolean;
	isActiveLeaf: boolean;
}

/** Navigation and search metadata only. Fetch full steps for a selected node. */
export type SessionTreeCallSummary = Pick<SessionTreeToolCall, "id" | "name" | "namespace"> & {
	argsHint?: string;
	/** `display.kind` of the call (decisions D62). */
	displayKind?: ToolDisplayKind;
};
export type SessionTreeStepSummary = Omit<
	SessionTreeStep,
	"fullText" | "thinking" | "detailsJson" | "toolCalls" | "nestedCalls"
> & {
	hasText?: boolean;
	subagentHandles?: string[];
	toolCalls?: SessionTreeCallSummary[];
	nestedCalls?: (Omit<SessionTreeNestedCall, "argsJson" | "error" | "output"> & { argsHint?: string })[];
};
export type SessionTreeNodeSummary = Omit<SessionTreeNode, "steps"> & { steps: SessionTreeStepSummary[] };
export type SessionTreeSummary = Omit<SessionTreeSnapshot, "nodes"> & { nodes: SessionTreeNodeSummary[] };

export interface SessionTreeSnapshot {
	sessionId: string;
	activeLeafId: string | null;
	rootIds: string[];
	nodes: SessionTreeNode[];
	branchCount: number;
}

export interface ContextBreakdownItem {
	name: string;
	tokens: number;
	detail?: string;
}

export type ContextBreakdownCategoryKey =
	| "systemPrompt"
	| "memoryFiles"
	| "skills"
	| "systemTools"
	| "mcpTools"
	| "messages"
	| "toolCalls"
	| "autocompactBuffer"
	| "freeSpace";

export interface ContextBreakdownCategory {
	key: ContextBreakdownCategoryKey;
	tokens: number;
	percent: number | null;
	count?: number;
	items?: ContextBreakdownItem[];
}

export interface ContextBreakdownSnapshot {
	/** Model spend across this session's branches, including compaction. */
	sessionUsage?: UsageInfo;
	/** The total also includes token estimates for entries without provider usage. */
	estimated?: boolean;
	sessionId: string;
	totalTokens: number | null;
	contextWindow: number;
	percent: number | null;
	autocompact: {
		enabled: boolean;
		reserveTokens: number;
		keepRecentTokens: number;
		thresholdTokens: number;
		remainingTokens: number | null;
	};
	lastCompactionAt?: number;
	mode: {
		id: string;
		label: string;
		foldedToolCount?: number;
	};
	categories: ContextBreakdownCategory[];
	deferredTools?: {
		count: number;
		tokens: number;
		items: ContextBreakdownItem[];
	};
}

/** Per-environment project preferences, stored on the backend. */
export interface ProjectPrefs {
	cwd: string;
	/** Custom display name (alias) in the UI; empty string in `projects.update` clears it. */
	name?: string;
	pinned?: boolean;
	/** Hidden from the sidebar; its sessions are kept. */
	hidden?: boolean;
	/** Added explicitly (epoch ms): listed even before it has sessions. */
	addedAt?: number;
}

// --- Providers and accounts (backend-wide, shared with the pi CLI through auth.json) ---

export type AuthType = "api_key" | "oauth";

/** API protocols a custom provider can speak. */
export const PROVIDER_APIS = [
	"openai-completions",
	"openai-responses",
	"anthropic-messages",
	"google-generative-ai",
] as const;

/** A model entry in the provider editor. */
export interface CustomModelConfig {
	/** Model ID sent to the API. */
	id: string;
	name?: string;
	/** Optional API protocol override (useful on built-in providers that support multiple APIs, e.g. openai-responses). */
	api?: string;
	reasoning?: boolean;
	input?: ("text" | "image")[];
	contextWindow?: number;
	maxTokens?: number;
}

/** Provider configuration used by the gateway, including imported legacy entries. */
export interface CustomProviderConfig {
	name?: string;
	baseUrl?: string;
	/** One of PROVIDER_APIS, or another pi API id. Required for a new (non built-in) provider. */
	api?: string;
	/** Literal key, `$ENV_NAME` interpolation, or `!command` output (resolved by pi at request time). */
	apiKey?: string;
	headers?: Record<string, string>;
	/** Send the key as `Authorization: Bearer`. */
	authHeader?: boolean;
	models?: CustomModelConfig[];
}

/** What a provider can be made from ("providers.instances"). */
export interface ProviderTypeInfo {
	id: string;
	name: string;
	/** Only a request format: the address is required, and the models are all the provider's own. */
	generic: boolean;
	/** The type's own address, used unless the provider has another. */
	baseUrl?: string;
	/** Generic types: the usual request format. */
	api?: string;
	/** How a provider of this type signs in. Empty for generic types, whose key is part of the provider. */
	methods: { type: AuthType; name: string; label?: string; subscription?: boolean }[];
	/** How many models the type's catalog has. */
	modelCount: number;
}

/** What to set on a provider when adding or changing one. What is left out stays as it is. */
export interface ProviderChange {
	name?: string;
	/** Empty: back to the type's own address. */
	baseUrl?: string;
	headers?: Record<string, string>;
	/** Generic types only. */
	api?: string;
	/** A key to sign in with; empty or left out keeps the one there is. */
	apiKey?: string;
	/** Generic types: its models. Other types: models added to the catalog. */
	models?: CustomModelConfig[];
	/** IDs retained in the catalog but hidden from model pickers. */
	hidden?: string[];
}

export interface ProviderInfo {
	id: string;
	name: string;
	/** "plugin": a magpie community plugin provider. "custom": defined in models.json only. */
	origin: "builtin" | "plugin" | "custom";
	/**
	 * Backends where a provider is something the user added ("providers.instances"): the type it was made from, by
	 * id and by name, and whether it is on. Any number of providers can be of one type.
	 */
	type?: string;
	typeName?: string;
	enabled?: boolean;
	/** Models of its type's catalog it does not offer. */
	hidden?: string[];
	/** What models.json sets for this provider (a custom provider, or overrides of a built-in one). */
	config?: CustomProviderConfig;
	/** Whether requests can authenticate, and from where (stored credential, env var, ...). */
	auth: { configured: boolean; source?: string; label?: string };
	/** Stored credential type, when one is stored (logout removes it). */
	stored?: AuthType;
	/** Interactive login methods. Empty: configured through the environment only. */
	methods: { type: AuthType; name: string; label?: string; subscription?: boolean }[];
	modelCount: number;
	/** Optional account hooks a community plugin provider exposes (`auth.usage`, `auth.checkin`). */
	accountFeatures?: { usage: boolean; checkin: boolean };
	/** Most recent manual check-in recorded for the account. */
	lastCheckin?: ProviderCheckinRecord;
	/** Icon image URL (https or data URL) of a plugin provider. */
	icon?: string;
	/**
	 * Set on an extra plugin account: the provider it was added under (`providers.multiAccount`).
	 * Each account is an independent provider instance; this only links the account to its sign-in source.
	 */
	baseProvider?: string;
	/** The account's name: set with `accounts.rename`, else what the sign-in reports (email, account id). */
	accountLabel?: string;
	/** On a plugin provider: `accounts.add` can add another account instance under it. */
	multiAccount?: boolean;
}

/** One quota/allowance window reported by a plugin provider's `auth.usage` hook. */
export interface ProviderUsageWindow {
	name: string;
	/** Percent used (0–100, or >100 when overspent); `null` when the plugin did not report a share. */
	used: number | null;
	/** ISO-8601 reset timestamp, or `""` when unknown. */
	resetsAt: string;
	/** Seconds until reset when reported as a duration (`0` when absent). */
	resetSecs: number;
	/** Vendor-formatted summary such as `"120 / 500 credits"`. */
	display: string;
	amount: number;
	limit: number;
	unit: string;
	span: number;
	model: string;
	models: string[];
	notModels: string[];
	family: string;
	pool: string;
	aside: boolean;
	runsOutAt: string;
	runsOut: number;
	outlasts: number;
	credits: boolean;
	/** Remaining balance of a prepaid wallet with no limit, or `null` when absent. */
	balance: number | null;
}

export interface ProviderUsageResets {
	count: number;
	until: string;
	byWindow: boolean;
	fiveHour: number;
	weekly: number;
	team: boolean;
	each: { until: string; window: "" | "fiveHour" | "weekly" }[];
}

export interface ProviderAccountUsage {
	plan: string;
	until: string;
	renew: "" | "auto" | "off";
	balance: string;
	error: string;
	user: string;
	signIn: "" | "expired" | "kept" | "renewed";
	resets: ProviderUsageResets | null;
	windows: ProviderUsageWindow[];
}

export type ProviderCheckinOutcome =
	"claimed" | "done" | "ineligible" | "inactive" | "captcha" | "action_required" | "failed";

export interface ProviderCheckinResult {
	outcome: ProviderCheckinOutcome;
	credit: number;
	streak: number;
	message: string;
	/** ISO-8601 timestamp when the vendor's check-in day turns, or `""` when unknown. */
	until: string;
}

export interface ProviderCheckinRecord {
	/** ISO-8601 timestamp when the check-in finished. */
	at: string;
	source: "auto" | "manual";
	result: ProviderCheckinResult;
}

/** A question a login flow waits on. `select` answers with an option id. */
export interface AuthPromptInfo {
	id: string;
	type: "text" | "secret" | "select" | "manual_code";
	message: string;
	placeholder?: string;
	options?: { id: string; label: string; description?: string }[];
}

export type AuthFlowEvent =
	| { type: "info"; message: string; links?: { url: string; label?: string }[] }
	| { type: "auth_url"; url: string; instructions?: string }
	| { type: "device_code"; userCode: string; verificationUri: string; expiresInSeconds?: number }
	| { type: "progress"; message: string };

/** A login in progress (or just finished). Owned by the backend: any client can answer it. */
export interface AuthFlow {
	flowId: string;
	providerId: string;
	providerName: string;
	type: AuthType;
	status: "running" | "succeeded" | "failed" | "cancelled";
	prompt?: AuthPromptInfo;
	events: AuthFlowEvent[];
	error?: string;
	startedAt: number;
}

export interface PluginsStatus {
	enabled: boolean;
	bunVersion: string;
}

/** Search executables detected on the gateway. */
export type SearchToolName = "rg" | "fd";
export interface SearchToolStatus {
	tool: SearchToolName;
	state: "ready" | "missing";
	source?: "managed" | "system";
	/** When ready: the path pi will run (opaque, display only). */
	path?: string;
}
export interface SearchToolsStatus {
	/** Backend machine as `<platform>-<arch>`, e.g. "linux-x64"; tells the user which file to fetch. */
	platform: string;
	tools: SearchToolStatus[];
}

/** magpie community plugins (installed into magpie's own state directory on the backend machine). */
export interface PluginInfo {
	spec: string;
	/** Installed by the plugin manager (removable); false = configured by hand. */
	managed: boolean;
}

export interface PluginMarketItem {
	name: string;
	version: string;
	description?: string;
	displayName?: string;
	icon?: string;
	iconUrl?: string;
	community?: boolean;
	providers?: string[];
	summaryZh?: string;
	summaryEn?: string;
	weekly?: number;
	license?: string;
	homepage?: string;
	repository?: string;
	modified?: string;
}

export interface PluginDetail extends PluginMarketItem {
	readme?: string;
}

export interface PluginUpdateInfo {
	spec: string;
	name: string;
	currentVersion: string;
	latestVersion: string;
	hasUpdate: boolean;
}

// --- Settings ---

/** Global agent runtime settings. */
export interface PiSettings {
	defaultModel?: ModelRef;
	defaultThinkingLevel?: ThinkingLevel;
	steeringMode: "all" | "one-at-a-time";
	followUpMode: "all" | "one-at-a-time";
	compaction: boolean;
	retry: boolean;
	shellPath?: string;
	shellCommandPrefix?: string;
	blockImages: boolean;
	enableSkillCommands: boolean;
}

export type PermissionScope = "session" | "project" | "gateway";
export type PermissionRules = Record<PermissionScope, PermissionRule[]>;

/** A persisted "always allow" rule. `command` (bash only) matches commands equal to it or starting with it plus a space. */
export interface PermissionRule {
	tool: string;
	command?: string;
}

export interface SubagentSettings {
	/** Enable user and project Markdown agents. */
	customize?: boolean;
	/** Per-agent model overrides, keyed by agent name. */
	models?: Record<string, ModelRef>;
	/** Per-agent thinking level overrides, keyed by agent name. */
	thinking?: Record<string, ThinkingLevel>;
	/** Local programs disabled independently of Markdown customization. */
	disabledExternal?: string[];
	/** Disabled agent names (case-insensitive). */
	disabled?: string[];
	/** Background subagents running at once per parent session; more are refused (default 8). */
	maxConcurrent?: number;
	/**
	 * Who decides whether a subagent starts from a fork of the parent's history: `model` (default; the
	 * Agent call's `inherit_context`, then the agent definition, else no), `always`, or `never`.
	 */
	inheritContext?: "model" | "always" | "never";
}

/** What `subagents.steer` / `steer_subagent` did: steered a running round, kept the text for a queued one, or resumed a finished one. */
export type SubagentSteerDisposition = "steered" | "queued" | "resumed";

export interface SubagentInfo {
	/** Runs a local program on the gateway instead of a Pi conversation. */
	transport?: "cli" | "acp";
	name: string;
	description: string;
	source: "builtin" | "user" | "project";
	/** True when this agent name matches a built-in agent (even if overridden by a user/project file). */
	builtin?: boolean;
	/** Opaque backend-side path for user/project definitions. */
	path?: string;
	/** Built-in name whose definition file differs from the shipped default. */
	modified?: boolean;
	/** UI label (`display_name`); cosmetic, `name` stays the type. */
	displayName?: string;
	/** Badge color (`color`): a named color (red, blue, green, yellow, purple, orange, pink, cyan, ...) or `#rrggbb`. */
	color?: string;
	/** System prompt body appended to the child session. */
	systemPrompt?: string;
	/** Tool allowlist; undefined means all available tools. */
	tools?: string[];
	model?: string;
	thinking?: ThinkingLevel;
	permissionMode?: "read-only";
	inheritContext?: boolean;
	maxTurns?: number;
	warnings?: string[];
}

export interface SubagentPresetInput {
	/** Existing agent name when editing/renaming a user preset; omit when creating a new one. */
	originalName?: string;
	name: string;
	description: string;
	displayName?: string;
	color?: string;
	systemPrompt: string;
	/** Tool allowlist; omit or leave empty to allow all available tools. */
	tools?: string[];
	model?: string;
	thinking?: ThinkingLevel;
	permissionMode?: "read-only";
	inheritContext?: boolean;
	maxTurns?: number;
}

/**
 * How the built-in `browser` extension reaches a browser (decisions D61):
 * - "chrome": a visible Chrome with a debugging port at `cdpEndpoint`, using Argon's own profile. Argon launches it
 *   when unreachable (if `autoLaunch` and the endpoint is local), otherwise asks the user to start it.
 * - "headless": a headless Chrome launched in the background, sharing the "chrome" mode profile.
 * - "extension": the user's own Chrome through the Argon Chrome extension.
 */
export type BrowserMode = "chrome" | "headless" | "extension";

/** Browser automation settings for the built-in `browser` extension. */
export interface BrowserSettings {
	/**
	 * Browser mode (capability "browser.modes"). Takes precedence over the legacy `provider` / `headless`;
	 * without it the backend derives one from them. Defaults to "chrome".
	 */
	mode?: BrowserMode;
	/** "chrome" mode: launch Chrome when the local endpoint is unreachable (default true). */
	autoLaunch?: boolean;
	/** @deprecated Legacy mode, kept for backends and clients without "browser.modes". */
	provider?: "profile" | "cdp" | "extension";
	/** @deprecated Legacy headless switch for `provider: "profile"`. */
	headless?: boolean;
	/** "chrome" mode: debugging endpoint (default http://127.0.0.1:9222). Also the legacy `cdp` provider's URL. */
	cdpEndpoint?: string;
	/** Optional explicit Chrome/Chromium executable path. */
	executablePath?: string;
}

/** A Chromium-based browser executable detected on the backend machine. */
export interface DetectedBrowser {
	/** Human-readable browser name (e.g. "Google Chrome", "Microsoft Edge"). */
	name: string;
	/** Executable path on the backend machine. */
	path: string;
}

/** Result of `browser.status` / `browser.launch` / `browser.stop`. Paths belong to the backend machine. */
export interface BrowserStatus {
	/** Local Desktop lifecycle. An unrelated listener is busy, never connected. */
	managedState?: "ready" | "missing" | "busy" | "starting" | "running" | "stopping" | "failed";
	/** Only a process started by this gateway may be stopped. */
	canStop?: boolean;
	/** Effective mode after migrating legacy settings. */
	mode: BrowserMode;
	/**
	 * Whether a browser is ready: "chrome", the endpoint answers; "extension", the extension is connected;
	 * "headless", a headless browser is currently running (it launches on demand, so false is normal).
	 */
	connected: boolean;
	/** "chrome": the normalized endpoint, e.g. http://127.0.0.1:9222. */
	endpoint?: string;
	/** "chrome": browser product/version reported by the endpoint, e.g. "Chrome/143.0.7499.40". */
	browserVersion?: string;
	/** Effective `autoLaunch` for "chrome" mode. */
	autoLaunch?: boolean;
	/** Chrome executable Argon would launch (explicit `executablePath` or auto-detected). */
	executablePath?: string;
	/** Chromium-based browsers detected on the backend machine ("chrome" and "headless" modes). */
	detectedBrowsers?: DetectedBrowser[];
	/** Profile directory used by "chrome" and "headless". */
	profileDir?: string;
	/**
	 * "chrome": a shell command for the backend machine's platform that starts Chrome on the endpoint's port with
	 * Argon's profile. Absent when the endpoint is not local or no Chrome was found.
	 */
	launchCommand?: string;
	/** "chrome": `browser.launch` can start Chrome (endpoint is local and an executable was found). */
	canLaunch: boolean;
	/** Human-readable reason when not connected or not launchable (backend text, not localized). */
	error?: string;
}

export interface ArgonSettings {
	/** Request a short purpose on command/script calls. Missing entries follow the gateway default. */
	toolDescriptions?: { enabled: boolean; overrides: { provider: string; id: string; enabled: boolean }[] };
	permissions: { defaultMode: PermissionMode; rules: PermissionRule[] };
	/**
	 * Offer the model `codemode`: a tool that runs a script of its own writing, which calls the other tools. The script
	 * has no access of its own; its tool calls are approved and sandboxed like any other. Default false.
	 * True keeps both routes. "only" offers scriptable tools exclusively through codemode.
	 */
	codemode?: boolean | "only";
	proxy?: ProxySetting;
	/** Subagent execution defaults and per-agent overrides. */
	subagents?: SubagentSettings;
	/** Built-in browser control settings. */
	browser?: BrowserSettings;
	/**
	 * Parent directory for folderless sessions' directories (backend path, decisions D53). Unset or empty: the
	 * default (`EnvironmentInfo.folderlessDefaultRoot`). Validated by `settings.update`.
	 */
	folderlessRoot?: string;
	/**
	 * Shell that runs the model's commands on a Windows backend (the `bash` / `powershell` tool slot and
	 * `exec_command`); ignored on other platforms. `auto` (the default): Git Bash when pi finds one (or
	 * `shellPath` is set), else PowerShell. With `powershell`, `shellPath` does not apply to model commands.
	 * Read for each new command. Already running commands keep their shell. Absent from
	 * older backends, which always use bash.
	 */
	windowsShell?: WindowsShellSetting;
	/**
	 * Output only (ignored by `settings.update`): the shell `windowsShell` currently resolves to on a Windows
	 * backend. Absent on other platforms.
	 */
	windowsShellResolved?: "bash" | "powershell";
}

export type WindowsShellSetting = "auto" | "bash" | "powershell";

/** Plan Mode state of a session ("planMode", decisions D50). Absent when the session has no Plan Mode. */
export interface PlanModeState {
	/** Whether Plan Mode is on: the session is read-only except for its plan file. */
	active: boolean;
	/** Backend path of the session's plan file (opaque to the client; open it through fs.* only). */
	planPath: string;
}

/** Absent fields follow gateway defaults. An explicit empty list suppresses the rules section. */
export interface PromptOverrides {
	preamble?: string;
	rules?: string[];
	addendum?: string;
}

export interface PromptSettings {
	revision: number;
	defaults: Required<PromptOverrides>;
	fixed: string;
	overrides: PromptOverrides;
}

/** First-run onboarding progress stored on the backend (backend-owned steps only; appearance is per client). */
export interface OnboardingState {
	/** Setup schema version, independent of the application version. */
	version: number;
	/** Legacy progress retained for clients that use a sequential guide. */
	completedSteps: string[];
	/** True once the user finished or dismissed onboarding at `version`. */
	done: boolean;
}

export type ProjectTrustStatus = "not_required" | "trusted" | "untrusted" | "undecided";

export type ProjectTrustDecision = "trust" | "trust_parent" | "deny" | "trust_session" | "deny_session";

export interface ProjectTrustInfo {
	status: ProjectTrustStatus;
	/** Set when a user-level extension decided (pi's `project_trust` event). */
	decidedBy?: string;
	/** Folder whose saved decision applies, if any. */
	savedPath?: string;
	/** Parent folder offered as "trust parent". */
	parentPath?: string;
}

export interface SessionDiagnostic {
	id: string;
	level: "warning" | "error";
	source: "resources" | "extension" | "model";
	message: string;
	path?: string;
	/** How many times the same problem was reported (repeats are folded into one entry). */
	count?: number;
}

/** Branch-local state published on the builtin:goal extension channel. */
export interface GoalState {
	/** Echo on mutations. Stable across progress updates, invalidated by edits and status changes. */
	actionRevision?: string;
	/** UI only. Older hosts don't accept edits during execution or reopening a completed goal. */
	liveEdit?: boolean;
	elapsedMs?: number;
	stopReason?: "stopped" | "restored" | "error" | "quota" | "stalled" | "blocked" | "wait_timeout";
	objective: string;
	status: "active" | "paused" | "blocked" | "complete" | "budget_limited" | "turn_limited";
	turns: number;
	tokens: number;
	budget?: number;
}

/** Session shell jobs. Output is fetched separately and never advances the agent's cursor. */
export interface SessionJob {
	/** Effective policy at launch. Changing the session cannot retroactively confine a process. */
	permissionMode?: PermissionMode;
	sandboxed?: boolean;
	id: string;
	command: string;
	cwd: string;
	toolCallId?: string;
	startedAt: number;
	endedAt?: number;
	tty: boolean;
	background: boolean;
	/** Explicit collection, current reply only, or permission to wake an idle session. */
	completion?: "collect" | "steer" | "notify";
	uncollected?: boolean;
	status: "running" | "stopped" | "failed" | "exited";
	exitCode?: number;
	error?: string;
}

/** Full, self-contained state of one loaded session. Clients rebuild from it after (re)connect. */
export interface SessionState {
	sessionId: string;
	/** Present only for opt-in partial transcripts. userBranches still uses absolute user ordinals. */
	history?: HistoryCursor;
	sessionPath?: string;
	cwd: string;
	/** `cwd` is the session's own backend-made directory, not a project (decisions D53). */
	folderless?: true;
	name?: string;
	status: SessionStatus;
	/** Outcome of the most recent settled run, cleared when a new run starts. */
	lastRunOutcome?: SessionRunOutcome;
	model?: ModelRef;
	thinkingLevel: ThinkingLevel;
	availableThinkingLevels: ThinkingLevel[];
	permissionMode: PermissionMode;
	projectTrust?: ProjectTrustInfo;
	diagnostics: SessionDiagnostic[];
	items: TranscriptItem[];
	tools: Record<string, ToolCallState>;
	/** Net file changes per turn, by TurnDiff.id. Undefined from backends that do not track them. */
	turnDiffs?: Record<string, TurnDiff>;
	pendingInteractions: Interaction[];
	queue: {
		steering: string[];
		followUp: string[];
		/** Parallel to steering then followUp. Null runId means still queued after a stop/failure. */
		pending?: { runId: string | null; ids: string[]; hasImages: boolean };
	};
	/** Replaces the generic "working" label while a turn runs (pi's setWorkingMessage). */
	workingMessage?: string;
	compacting: boolean;
	retry?: { attempt: number; maxAttempts: number; errorMessage: string };
	lastUsage?: UsageInfo;
	/**
	 * Branch info for the user messages of the current branch, in transcript order (aligned with the
	 * user items, not keyed by id, so live items are covered too). null = no siblings.
	 */
	userBranches?: (BranchPoint | null)[];
	/** How full the model's context window is. Undefined without a model. */
	contextUsage?: ContextUsageInfo;
	/** Per-namespace state set by extensions through argon:ui:state (D28). */
	extensionStates?: Record<string, unknown>;
	/** Undefined until the MCP extension reports (or when it is disabled). */
	mcp?: McpStatus;
	/** Effective choices for this session only (capability "sessions.skills"). */
	skills?: SessionSkill[];
	/** Active built-ins, e.g. "builtin:subagent". */
	loadedExtensions?: string[];
	/** The built-in Agent tool actually registered. A loaded extension can yield to another provider (D47). */
	builtinSubagentTools?: boolean;
	/** Built-ins omitted at load time or yielding during registration due to a conflict (D58). */
	yieldedBuiltins?: string[];
	/** True for read-only views such as subagent transcripts; mutating RPCs are rejected (abort still allowed). */
	readOnly?: boolean;
	/** Parent session id when this session was spawned as a subagent. */
	parentSessionId?: string;
	/** Subagent run metadata when this session is a subagent transcript. */
	subagent?: {
		agent: string;
		task: string;
		batchIndex?: number /** Record id in the parent ("subagents.async"). */;
		id?: string;
		handle?: string;
	};
	/** Subagents owned by this session on its current branch, in creation order ("subagents.async"). */
	subagents?: SubagentRecord[];
	/** Running background commands of this session on every branch, oldest first ("codex.process"). */
	processes?: BackgroundProcess[];
	/** Live shell commands and recent background jobs (jobs.inspect). */
	jobs?: SessionJob[];
	/** Absent when Plan Mode is not available in this session (feature off at creation, subagent, older backend). */
	planMode?: PlanModeState;
}

export interface HistoryCursor {
	/** First included user item. Immutable across live appends, not across resets. */
	before: string;
	remaining: number;
}

export type HistoryPage = Pick<SessionState, "items" | "tools" | "history">;

export function sessionUserCount(state: Pick<SessionState, "items" | "history">) {
	return state.items.reduce((n, item) => n + Number(item.kind === "user"), state.history?.remaining ?? 0);
}

export interface SessionSnapshot {
	state: SessionState;
	/** Sequence number of the last event already applied to `state`. */
	seq: number;
	/**
	 * Notifications emitted while no client was attached (e.g. by an extension that set the session up
	 * before switching to it). Delivered once, to the first client that attaches.
	 */
	notifications?: Extract<SessionEvent, { type: "notification" }>[];
}

export type PredictionReason = "noCache" | "unavailable" | "timeout" | "failed" | "truncated" | "none" | "filtered";

/** Both ends check the same completed turn before spending tokens on a suggestion. */
export function predictionReply(session: SessionState) {
	const last = session.items.at(-1);
	if (
		session.readOnly ||
		session.status !== "idle" ||
		session.lastRunOutcome !== "completed" ||
		session.planMode?.active ||
		session.compacting ||
		session.retry ||
		session.pendingInteractions.length ||
		session.queue.steering.length ||
		session.queue.followUp.length ||
		session.queue.pending?.ids.length ||
		last?.kind !== "assistant" ||
		last.streaming ||
		last.stopReason !== "stop" ||
		!last.blocks.some((block) => block.type === "text" && block.text.trim())
	)
		return;
	return last;
}

// ---------------------------------------------------------------------------
// Session events (backend -> client). Applied in order by the shared reducer.
// ---------------------------------------------------------------------------

export type SessionEvent =
	| { type: "run_started" }
	| { type: "run_settled"; aborted: boolean; outcome?: SessionRunOutcome }
	| { type: "item_added"; item: TranscriptItem }
	/** Authoritative replacement of an item (e.g. message_end). */
	| { type: "item_replaced"; item: TranscriptItem }
	| {
			type: "assistant_delta";
			itemId: string;
			contentIndex: number;
			blockType: "text" | "thinking" | "toolCall";
			delta: string;
			/** Present on the first delta of a tool call block. */
			toolCall?: { toolCallId: string; name: string };
			/**
			 * Tool call blocks only: how to show the call so far, computed by the backend from the partial arguments
			 * (decisions D62). Sent on the first delta and whenever it changes, throttled; replaces the block's display.
			 */
			display?: ToolDisplay;
	  }
	| {
			type: "tool_started";
			toolCallId: string;
			/** Package source at execution time, never inferred from the registry during replay. */
			recordedSource?: string;
			name: string;
			args: unknown;
			/** Nested calls only (see ToolCallState.parentToolCallId). */
			parentToolCallId?: string;
			display?: ToolDisplay;
			source?: string;
	  }
	/** Append to a running tool (or its process). UTF-16 offset, full replacement on truncation or completion. */
	| { type: "tool_output_delta"; toolCallId: string; processId?: number; offset: number; delta: string }
	| {
			type: "tool_updated";
			toolCallId: string;
			output: string;
			display?: ToolDisplay;
			waitingNamespaces?: string[];
			/** Present only after pi has selected the executable tool and approved the call. */
			recordedSource?: string;
	  }
	| {
			type: "tool_ended";
			interactionResult?: ToolCallState["interactionResult"];
			todo?: ToolCallState["todo"];
			imageModel?: ToolCallState["imageModel"];
			toolCallId: string;
			/** Package source at execution time, never inferred from the registry during replay. */
			recordedSource?: string;
			isError: boolean;
			output: string;
			imageCount: number;
			durationMs?: number;
			/** The actual change, when the tool reports one; otherwise an earlier preview stays. */
			diffs?: FileDiff[];
			/** Updated structured display derived from the final tool result (e.g. subagent runs). */
			display?: ToolDisplay;
	  }
	| {
			type: "exec_process";
			toolCallId: string;
			process: NonNullable<ToolCallState["process"]>;
			/** The command line; lists the process in `SessionState.processes` while it runs. */
			command?: string;
	  }
	| { type: "tool_diff"; toolCallId: string; diffs: FileDiff[] }
	/** A turn's net file changes so far; replaces the TurnDiff with the same id. */
	| { type: "turn_diff"; diff: TurnDiff }
	/** The tool's own renderers drew something new. Replaces the whole view; may precede tool_started. */
	| { type: "tool_view"; toolCallId: string; view: ExtensionToolView }
	| { type: "tool_blocked"; toolCallId: string; reason: string }
	| ({ type: "queue_updated" } & SessionState["queue"])
	| { type: "compaction_started" }
	| { type: "compaction_ended"; errorMessage?: string }
	| { type: "retry_started"; attempt: number; maxAttempts: number; errorMessage: string }
	| { type: "retry_ended" }
	| { type: "name_changed"; name?: string }
	| { type: "model_changed"; model?: ModelRef }
	| {
			type: "thinking_level_changed";
			level: ThinkingLevel;
			/** The levels the current model offers, when they may have changed (e.g. after a model switch). */
			availableLevels?: ThinkingLevel[];
	  }
	| { type: "permission_mode_changed"; mode: PermissionMode }
	/** Replaces `state.planMode` ("planMode"). */
	| { type: "plan_mode_changed"; planMode: PlanModeState }
	| { type: "project_trust_changed"; trust: ProjectTrustInfo }
	| { type: "diagnostics_changed"; diagnostics: SessionDiagnostic[] }
	| { type: "interaction_requested"; interaction: Interaction }
	| { type: "interaction_resolved"; interactionId: string }
	| { type: "working_message_changed"; message?: string }
	| { type: "extension_state_changed"; namespace: string; state?: unknown }
	| { type: "extension_event"; namespace: string; name: string; data?: unknown }
	| { type: "notification"; level: "info" | "warning" | "error"; message: string }
	| { type: "mcp_changed"; mcp: McpStatus }
	| { type: "skills_changed"; skills: SessionSkill[] }
	| { type: "extensions_loaded"; ids: string[]; builtinSubagentTools?: boolean; yieldedBuiltins?: string[] }
	| { type: "context_usage_changed"; usage?: ContextUsageInfo }
	| { type: "branches_changed"; userBranches: (BranchPoint | null)[] }
	/** Insert or replace `state.subagents` entry by id ("subagents.async"). */
	| { type: "jobs_changed"; jobs: SessionJob[] }
	| { type: "subagent_changed"; subagent: SubagentRecord }
	/** Replace the whole state (used after operations that rebuild history, e.g. compaction). */
	| { type: "reset"; state: SessionState };

/** Sequence numbers are local to an execution process. Generation changes on loss, before recovery. */
export interface WorkerState {
	slot: number;
	generation: string;
	ready: boolean;
}

/** Local owner diagnostics only. Times are Unix milliseconds. */
export interface WorkerStatus extends WorkerState {
	phase: "starting" | "ready" | "closing" | "backoff";
	since: number;
	pid?: number;
	restarts: number;
	failures: number;
	retryAt?: number;
}

/** Legacy ids live on worker zero. Child ids inherit the prefix of the parent. */
export function sessionWorker(sessionId: string): number {
	return Number(/^w([1-9]\d*)-c/.exec(sessionId)?.[1] ?? 0);
}

export interface SessionEventEnvelope {
	/** Live frames only. A Chord watch may still deliver a previous generation's buffered tail. */
	workerGeneration?: string;
	sessionId: string;
	seq: number;
	event: SessionEvent;
	/** Paged live subscription only. Output holds the middle; reuse UTF-16 units from the preceding seq. */
	reuse?: { length: number; head: number; tail: number };
}

export interface NotificationContent {
	title: string;
	body?: string;
	level?: "info" | "success" | "warning" | "error";
	silent?: boolean;
}

type Target = { sessionId: string; sessionPath?: string };
export type Notice =
	| (Target & { kind: "work_started"; workId: string })
	| (Target & { kind: "work_ended"; workId: string; result: "completed" | "error" | "stopped" })
	| (Target & { kind: "input_requested"; interactionId: string; inputKind: Interaction["kind"] })
	| (Target & { kind: "input_resolved"; interactionId: string })
	| ({ kind: "extension"; namespace: string; id: string } & ({ scope: "global" } | ({ scope: "session" } & Target)) &
			({ op: "show"; content: NotificationContent } | { op: "close" }));

/** Live only: not part of session snapshots or replay. */
export type SystemNotificationEvent = { type: "system_notification"; eventId: string; notice: Notice };

/** Per-call media and task requests, sent only to the originating connection. */
export type LiveVoiceFrame =
	| { kind: "caption"; speaker: "user" | "assistant"; text: string; append: boolean }
	| { kind: "audio"; data: string }
	| { kind: "interrupt" | "closed" }
	| { kind: "task"; id: string; text: string };
/** Events outside session transcripts. */
export type GlobalEvent =
	| { type: "worker_changed"; worker: WorkerState }
	| { type: "live_voice"; callId: string; frame: LiveVoiceFrame }
	| { type: "ai_services_changed" }
	| SystemNotificationEvent
	| { type: "sessions_changed" }
	/** People were added, renamed, removed, or what they may do changed (re-query users.list). */
	| { type: "users_changed" }
	| { type: "shared_changed" }
	| { type: "session_unloaded"; sessionId: string }
	| { type: "projects_changed" }
	| { type: "onboarding_changed" }
	/** An mcp.json or the MCP defaults changed (re-read with mcp.config.get / settings.get). */
	| { type: "mcp_config_changed" }
	/** Plugins were enabled or disabled. */
	| { type: "plugins_status"; status: PluginsStatus }
	/** Providers, their auth state or their models changed (login, logout, plugin changes). */
	| { type: "providers_changed" }
	| { type: "model_defaults_changed" }
	| { type: "auth_flow"; flow: AuthFlow }
	/**
	 * An extension in `fromSessionId` started or switched to another session (pi's newSession / fork /
	 * switchSession). Clients showing `fromSessionId` should open `sessionPath`.
	 */
	| { type: "session_requested"; fromSessionId: string; sessionPath: string }
	/**
	 * Something in this repository may have changed (HEAD, index, refs, or a turn that edited files).
	 * Clients showing it re-query git.status / git.log. Coalesced; may fire without a real change.
	 */
	| { type: "git_changed"; repoRoot: string }
	/** Terminals were created, exited or closed under `cwd` (re-query terminal.list). */
	| { type: "terminals_changed"; cwd: string }
	/**
	 * A file-management method (fs.createFile / createDir / rename / delete / copy) changed these directories
	 * (absolute backend paths: the parents of sources and targets). Clients showing them re-list. Not sent for
	 * changes made by tools, shells or other programs.
	 */
	| { type: "fs_changed"; directories: string[] }
	/**
	 * The backend caught an uncaught exception or unhandled rejection and kept running (repeats of the
	 * same message are throttled). `fatal`: too many in a short time; it is closing and its supervisor
	 * restarts it, so running turns end.
	 */
	| { type: "backend_error"; message: string; fatal: boolean };

// ---------------------------------------------------------------------------
// Request/response methods
// ---------------------------------------------------------------------------

/** An image sent inline (base64). Kept out of SessionState; fetched on demand with sessions.getImages. */
export interface ImageData {
	mimeType: string;
	/** Base64, without a data: prefix. */
	data: string;
}

export type SearchMatch = { path: string; line: number; column: number; text: string };

/** One fs.findFiles result (decisions D43). */
export interface FoundFile {
	/** Absolute path on the backend machine. */
	path: string;
	/** Path relative to the searched root, `/`-separated. */
	relative: string;
	/** Basename (the label). */
	name: string;
	/** Higher is better; only comparable within one response. */
	score: number;
	/** Matched UTF-16 offsets in `name`, ascending, for highlighting. */
	nameMatches: number[];
	/** Matched UTF-16 offsets in the directory part of `relative` (without the trailing `/`), ascending. */
	dirMatches: number[];
}

export interface DirEntry {
	name: string;
	path: string;
	isDir: boolean;
	/** Git-ignored entry, included by tree listings with `includeIgnored`. */
	ignored?: boolean;
	/** The entry itself is a symbolic link (`isDir` follows the link). Absent from older backends. */
	isSymlink?: boolean;
	/** A folder holding a git repository; set when the listing asked for `markRepos`. */
	isRepo?: boolean;
}

/**
 * A file read for display (decisions D22). `path` is absolute on the backend machine; `line` /
 * `endLine` come from an anchor in the requested target (`a.ts:12`, `a.ts#L12-L20`).
 */
export interface FileContent {
	path: string;
	line?: number;
	endLine?: number;
	size: number;
	/** Modification time, ms since the epoch. */
	modifiedAt: number;
	/** "text": UTF-8 without NUL bytes; "image": png/jpeg/gif/webp/svg; anything else is "binary". */
	kind: "text" | "image" | "binary";
	/** For "text": at most 1 MiB, cut at a line break when longer (`truncated`). */
	text?: string;
	truncated?: boolean;
	/**
	 * For "text" read whole (not truncated): sha256 (hex) of the file's bytes on disk, BOM included.
	 * Echoed in fs.writeFile's `expected`. Backends without "fs.write" leave it out.
	 */
	hash?: string;
	/** For "image" up to 10 MiB; larger images come back without it (shown as too large). */
	image?: ImageData;
}

/** fs.readFile answer when `ifChanged` matched the file's current size and mtime: the caller keeps what it has. */
export interface FileUnchanged {
	path: string;
	size: number;
	modifiedAt: number;
	unchanged: true;
}

// ---------------------------------------------------------------------------
// Git
// ---------------------------------------------------------------------------

/** A repository found at or under a cwd (git.repositories). */
export interface GitRepositoryRef {
	/** Top-level working directory, absolute on the backend machine; the key for the other git.* calls. */
	root: string;
	/** For display: path relative to the scanned cwd ("" when this repository contains the cwd). */
	label: string;
	/** The cwd is inside this repository (it was found by walking up, not by scanning down). */
	containsCwd: boolean;
}

/** What changed in one side of a status entry. */
export type GitChangeKind = "added" | "modified" | "deleted" | "renamed" | "copied" | "typechange";

export interface GitFileStatus {
	/** Relative to the repository root, with `/` separators (as git prints it). */
	path: string;
	/** Source path of a rename or copy. */
	origPath?: string;
	/** Change between HEAD and the index. */
	staged?: GitChangeKind;
	/** Change between the index and the working tree. */
	unstaged?: GitChangeKind;
	untracked?: boolean;
	/** Unmerged path (both sides changed during a merge, rebase, cherry-pick…). */
	conflicted?: boolean;
	/** The path is a submodule. */
	submodule?: boolean;
}

export interface GitStatus {
	root: string;
	/** Opaque status token for local writes. Older gateways omit this. */
	revision?: string;
	/** Current branch; undefined when HEAD is detached. */
	branch?: string;
	/** Abbreviated HEAD commit; undefined on an unborn branch (no commits yet). */
	head?: string;
	upstream?: string;
	ahead?: number;
	behind?: number;
	/** Set for a linked worktree: the main worktree's root. */
	worktreeOf?: string;
	/** An operation in progress. */
	operation?: "merge" | "rebase" | "cherry-pick" | "revert" | "bisect";
	/**
	 * Changed files, sorted by path. An untracked directory that is itself a repository (a nested
	 * repository, listed on its own by git.repositories) is left out. Ignored files are never listed.
	 */
	files: GitFileStatus[];
	/** More than the backend's limit (2000) changed; `files` holds the first ones. */
	truncated?: boolean;
}

export interface GitCommitFile {
	path: string;
	origPath?: string;
	kind: GitChangeKind;
	added: number;
	removed: number;
	binary: boolean;
}

export interface GitCommit {
	hash: string;
	shortHash: string;
	subject: string;
	/** Commit message body (excluding the subject; omitted when empty). */
	body?: string;
	authorName: string;
	/** Author date, ms since the epoch. */
	authoredAt: number;
	/** With `git.log { path }`: the file's path (relative to the root) in this commit, which differs before a rename. */
	path?: string;
	/** Branch / tag names pointing at this commit, as `git log --decorate` shows them ("HEAD -> main", "tag: v1"). */
	refs?: string[];
}

// ---------------------------------------------------------------------------
// Terminals (decisions D26)
// ---------------------------------------------------------------------------

/**
 * A shell on the backend machine, owned by a cwd (not a session): every session and client with that
 * cwd sees the same terminals. Survives client disconnects; not the agent's (runs outside the sandbox).
 */
export interface TerminalInfo {
	terminalId: string;
	cwd: string;
	/** The shell's title (OSC 0/2) or, without one, the shell's name. */
	title: string;
	status: "running" | "exited";
	exitCode?: number;
	/**
	 * Restored from disk after a backend restart: only the output history is left (status "exited").
	 */
	restored?: boolean;
	cols: number;
	rows: number;
	/** ms since the epoch. */
	createdAt: number;
}

/**
 * Output and exits of terminals this connection attached to (terminal.attach). `seq` counts UTF-16
 * code units of output since the terminal started: an output event covers [seq - data.length, seq).
 */
export type TerminalEvent =
	| { type: "output"; terminalId: string; seq: number; data: string }
	| { type: "exit"; terminalId: string; exitCode?: number; signal?: number }
	| { type: "title"; terminalId: string; title: string };

export interface Methods {
	"workers.status": { params: Record<string, never>; result: { workers: WorkerStatus[] } };
	"workers.retry": {
		params: { slot: number; generation: string; attempt: number };
		result: { accepted: boolean };
	};
	"extensions.call": {
		params: { sessionId?: string; namespace: string; method: string; params?: unknown };
		result: { result: unknown };
	};
	/** Lists gateway settings and candidate sources without credentials. */
	"aiServices.list": { params: Record<string, never>; result: { services: AiServiceInfo[] } };
	"aiServices.imageModels": { params: { source: string }; result: { models: string[] } };
	"aiServices.save": { params: AiServiceChange; result: { services: AiServiceInfo[] } };
	/** Resolve the saved configuration without performing search, transcription or image generation. */
	"aiServices.check": { params: { kind: AiServiceKind; model?: ModelRef }; result: Record<string, never> };
	/**
	 * Hide the microphone when `enabled` is false and disable it when `available` is false.
	 * Older gateways may report source names instead of a separate enabled flag.
	 */
	"audio.transcriptionStatus": {
		params: Record<string, never>;
		result: { available: boolean; enabled?: boolean; source?: TranscriptionSource; sources?: TranscriptionSource[] };
	};
	/** Two-way audio uses its own provider, independent of dictation and the session model. */
	"audio.liveSources": {
		params: Record<string, never>;
		result: { id: string; name: string; model: string; transport: "webrtc" | "pcm"; gatewayOpus?: boolean }[];
	};
	"audio.liveStart": { params: { source: string; callId: string; codec?: "opus" }; result: Record<string, never> };
	"audio.liveSend": {
		params: {
			callId: string;
			frame:
				| { kind: "mute"; muted: boolean }
				| { kind: "audio"; data: string }
				| { kind: "result"; id: string; text: string };
		};
		result: Record<string, never>;
	};
	"audio.liveStop": { params: { callId: string }; result: Record<string, never> };
	"audio.liveOffer": { params: { source: string; sdp: string }; result: { sdp: string } };
	/** Local signaling only. Screen consent, video and typed questions stay on the WebRTC client. */
	"skydive.offer": {
		params: { source: string; sdp: string; readOnly?: true; mode?: "guide" | "control" };
		result: { sessionId: string; sdp: string };
	};
	/**
	 * Open a dictation stream. Audio is 16-bit little-endian PCM, mono, 24 kHz. A stream belongs to the connection
	 * that opened it and is cancelled when that connection closes. `language` is an optional ISO-639-1 hint.
	 * Fails with `bad_request` when no credentials are available.
	 * A client-supplied UUID allows cancellation before the handshake completes.
	 */
	"audio.start": { params: { language?: string; streamId?: string }; result: { streamId: string } };
	/** Append audio to an open stream: `data` is base64 PCM in the format above, any length. */
	"audio.append": { params: { streamId: string; data: string }; result: Record<string, never> };
	/** Finish the stream and wait for the transcript (empty when nothing was said). The stream is closed after. */
	"audio.finish": { params: { streamId: string }; result: { text: string } };
	/** Discard the stream. Unknown or already-closed streams are not an error. */
	"audio.cancel": { params: { streamId: string }; result: Record<string, never> };
	/**
	 * Without `tree` (folder picker): no dotfiles unless `includeHidden` (capability
	 * "fs.listDir.includeHidden") is true. With `tree` (capability
	 * "fs.tree", the side panel's file tree): dotfiles are listed, except `.git`; inside a git work tree,
	 * entries git ignores are left out, and `node_modules` always is. With `includeIgnored` (capability
	 * "fs.tree.includeIgnored"), both remain visible and Git-ignored entries carry `ignored: true`;
	 * `.git` stays hidden. At most 5000 entries, then `truncated`.
	 */
	"fs.listDir": {
		params: {
			path?: string;
			dirsOnly?: boolean;
			tree?: boolean;
			includeHidden?: boolean;
			includeIgnored?: boolean;
			/** Mark folders that are git repositories (`DirEntry.isRepo`); capability "fs.places". */
			markRepos?: boolean;
		};
		result: { path: string; parent?: string; entries: DirEntry[]; truncated?: boolean };
	};
	/** Where a folder picker can start on the gateway machine (capability "fs.places"). */
	"fs.places": {
		params: Record<string, never>;
		result: { home: string; separator: string; roots: { name: string; path: string }[] };
	};
	"models.list": { params: { cwd?: string }; result: { models: ModelInfo[] } };
	/** includeEmptyId also returns this loaded conversation before its first message (e.g. extension login). */
	"sessions.list": { params: { cwd?: string; includeEmptyId?: string }; result: { sessions: SessionSummary[] } };
	/** `customize` / `agentsDir` are set by backends with the "subagents.customize" capability. */
	"subagents.list": {
		params: { cwd?: string; enabledOnly?: boolean };
		result: { agents: SubagentInfo[]; customize?: boolean; agentsDir?: string; defaultMaxTurns?: number };
	};
	/**
	 * Turn custom subagents on or off. Turning on writes each built-in agent to `agentsDir` as a markdown
	 * file when no file of that name exists yet (never overwrites); turning off deletes nothing. While off,
	 * `subagents.save` / `subagents.delete` are rejected.
	 */
	"subagents.setCustomize": {
		params: { enabled: boolean; cwd?: string };
		result: { agents: SubagentInfo[]; customize: boolean; agentsDir: string };
	};
	/**
	 * Run a subagent straight from the user's text, without a model call (composer `@target text`).
	 * `target` is an enabled agent name (case-insensitive) or the `runName` / session id of an earlier run
	 * in this session, which resumes it. The parent transcript shows a user item with the text and a
	 * `subagent` tool call for the run; the result enters the parent's model context. Rejected with
	 * "conflict" while the parent is streaming. Idempotent by `clientMessageId`.
	 */
	"subagents.mention": {
		params: { sessionId: string; clientMessageId: string; target: string; text: string };
		/** "subagents.async" backends: `@type` starts a background subagent, `@handle` acts like subagents.steer. */
		result: { disposition: "started" | SubagentSteerDisposition; subagentId?: string };
	};
	/**
	 * Message a subagent of `sessionId` ("subagents.async"): steer it while running, keep the text for its
	 * start while queued, or start a new round when it has finished. `target` is its id or handle.
	 * Idempotent by `clientMessageId`.
	 */
	"subagents.steer": {
		params: { sessionId: string; target: string; text: string; clientMessageId: string };
		result: { disposition: SubagentSteerDisposition };
	};
	/** Stop one subagent's current round, or every active one when `target` is omitted ("subagents.async"). */
	"subagents.stop": { params: { sessionId: string; target?: string }; result: { stopped: number } };
	/** Move foreground runs to the background: one, or all when `target` is omitted ("subagents.async"). */
	"subagents.background": { params: { sessionId: string; target?: string }; result: { moved: number } };
	/**
	 * Send held results to the model now and start a turn ("subagents.async"). Rejected with "conflict" while
	 * the session is running.
	 */
	"subagents.deliver": { params: { sessionId: string }; result: { delivered: number } };
	"subagents.save": {
		params: { preset: SubagentPresetInput; cwd?: string };
		result: { agent: SubagentInfo; agents: SubagentInfo[] };
	};
	"subagents.delete": { params: { name: string; cwd?: string }; result: { agents: SubagentInfo[] } };
	/**
	 * `folderless` (capability "sessions.folderless"): the backend makes the session's own directory under the
	 * folderless root and uses it as cwd (decisions D53).
	 */
	"sessions.create": {
		params: ({ cwd: string } | { folderless: true }) & { paged?: boolean };
		result: SessionSnapshot;
	};
	"sessions.open": { params: { sessionPath: string; paged?: boolean }; result: SessionSnapshot };
	/** Earlier complete turns, excluding cursor.before. No changes to the live event sequence. */
	"sessions.history": { params: { sessionId: string; cursor: HistoryCursor }; result: HistoryPage };
	/**
	 * Start receiving events for a loaded session. With `sinceSeq` the backend replays missed events
	 * when it still has them, otherwise it returns a fresh snapshot.
	 */
	"sessions.attach": {
		params: { sessionId: string; sinceSeq?: number; paged?: boolean };
		result: { snapshot: SessionSnapshot } | { events: SessionEventEnvelope[] };
	};
	"sessions.detach": { params: { sessionId: string }; result: Record<string, never> };
	"sessions.predictPrompt": {
		params: { sessionId: string; replyId: string };
		result: { text?: string; reason?: PredictionReason };
	};
	"sessions.cancelPrediction": {
		params: { sessionId: string; replyId: string };
		result: Record<string, never>;
	};
	"sessions.prompt": {
		params: {
			sessionId: string;
			/** Client-generated id; resending the same id never runs the prompt twice. */
			clientMessageId: string;
			text: string;
			/** pi resizes/normalizes them for the model. */
			images?: ImageData[];
			streamingBehavior?: "steer" | "followUp";
		};
		result: { disposition: "started" | "queued" | "handled" };
	};
	/** Images of a tool result (by toolCallId) or of a user message (by transcript item id). */
	"sessions.getImages": {
		params: { sessionId: string; toolCallId?: string; itemId?: string };
		result: { images: ImageData[] };
	};
	/**
	 * Store a file on the backend machine (browsers cannot pass paths) and return its backend path,
	 * for referencing it in a prompt as @"path".
	 */
	"files.upload": { params: { name: string; data: string }; result: { path: string } };
	/**
	 * Chunked variant of files.upload (capability "upload.chunked"), so a large file never blocks the
	 * connection as one frame. Same size limit and destination as files.upload. `chunkSize` is the
	 * backend's preferred raw (pre-base64) chunk size; the client sends chunks in order, one at a time.
	 * An upload idle for 10 minutes is discarded (later calls: not_found).
	 */
	"files.uploadBegin": { params: { name: string; size: number }; result: { uploadId: string; chunkSize: number } };
	/**
	 * `offset` must equal the bytes received so far (else "conflict"; `received` in the message lets the
	 * client resume after a reconnect). `data` is base64, at most chunkSize raw bytes.
	 */
	"files.uploadChunk": {
		params: { uploadId: string; offset: number; data: string };
		result: { received: number };
	};
	/** bad_request when fewer than `size` bytes arrived or `sha256` (hex) does not match. */
	"files.uploadCommit": { params: { uploadId: string; sha256?: string }; result: { path: string } };
	"files.uploadAbort": { params: { uploadId: string }; result: Record<string, never> };
	"tools.status": { params: Record<string, never>; result: { status: SearchToolsStatus } };
	/**
	 * Repositories for the side panel's Git tab: the one containing `cwd` (if any), and with `scanSubdirs`
	 * also those found below it, at most 2 directory levels deep (not descending into `.git`,
	 * `node_modules` or ignored directories), at most 20. Repositories nested in a found repository are
	 * listed separately.
	 */
	"git.repositories": {
		params: { cwd: string; scanSubdirs?: boolean };
		result: { repositories: GitRepositoryRef[]; truncated?: boolean };
	};
	/** First-parent changes without patches. Requires git.commitFiles. */
	"git.commitFiles": {
		params: { repoRoot: string; hash: string };
		result: { hash: string; parent?: string; files: GitCommitFile[]; truncated?: boolean };
	};
	/** not_found when `repoRoot` is no longer a repository. */
	"git.status": { params: { repoRoot: string }; result: GitStatus };
	"git.write": {
		params: { sessionId: string; repoRoot: string; revision: string } & (
			| { action: "stage" | "unstage"; paths: string[] }
			| { action: "commit"; message: string }
		);
		result: { head?: string };
	};
	/**
	 * Unified diffs (`git diff` text with headers, not the display format of transcript FileDiffs): of
	 * the working tree against the index (default) or of the index against HEAD
	 * (`staged`). Untracked files are diffed against an empty file. `path` limits it to one file
	 * (relative to the root, as in GitFileStatus). Binary files get a diff saying so; a file whose diff
	 * is over 1 MiB is replaced by a one-line note and `truncated` is set.
	 */
	"git.diff": {
		params: { repoRoot: string; path?: string; staged?: boolean };
		result: { diffs: FileDiff[]; truncated?: boolean };
	};
	/**
	 * Immutable commit diff against its first parent, or the empty tree for a root commit. Requires git.commitDiff.
	 * `path` (relative to the root) limits it to one file; when the commit renamed a file to `path`, the
	 * rename source is included so the diff shows the rename rather than an added file.
	 */
	"git.commitDiff": {
		params: { repoRoot: string; hash: string; path?: string };
		result: { hash: string; parent?: string; diffs: FileDiff[]; truncated?: boolean };
	};
	/**
	 * Newest first from HEAD. `before`: continue after this commit hash. `limit` defaults to 50, at most 200.
	 * `path`: only commits touching this file, following renames (`--follow`). Relative to the root, or
	 * absolute on the backend machine (resolved through symlinks; bad_request when outside the repository).
	 * Each commit then carries `path`, the file's root-relative path in that commit.
	 */
	"git.log": {
		params: { repoRoot: string; limit?: number; before?: string; path?: string };
		result: { commits: GitCommit[]; hasMore: boolean };
	};
	/** Terminals owned by `cwd`, or all of them. Oldest first. */
	"terminal.list": { params: { cwd?: string }; result: { terminals: TerminalInfo[] } };
	/** Start the user's login shell in `cwd`. The caller is not attached; call terminal.attach. */
	/**
	 * `startDir` (capability "terminal.startDir"): absolute directory the shell starts in; the terminal still
	 * belongs to `cwd`. bad_request when it is not an existing directory. Older backends ignore it.
	 */
	"terminal.create": {
		params: { cwd: string; cols: number; rows: number; startDir?: string };
		result: TerminalInfo;
	};
	/**
	 * Receive this terminal's `terminal_event`s on this connection. Returns the output after `sinceSeq`
	 * when it is still kept, else (or without `sinceSeq`) all kept output with `reset: true` (the client
	 * clears its screen first). The backend keeps the last 200 000 code units per terminal. `seq` is the
	 * end of `data`; events that follow continue from it.
	 */
	"terminal.attach": {
		params: { terminalId: string; sinceSeq?: number };
		result: { info: TerminalInfo; data: string; seq: number; reset: boolean };
	};
	"terminal.detach": { params: { terminalId: string }; result: Record<string, never> };
	/**
	 * Keystrokes / pasted text. Not idempotent: a write whose response was lost is not retried.
	 * conflict once the terminal exited.
	 */
	"terminal.write": { params: { terminalId: string; data: string }; result: Record<string, never> };
	/** The PTY takes the size of the last resize from any client. */
	"terminal.resize": {
		params: { terminalId: string; cols: number; rows: number };
		result: Record<string, never>;
	};
	/** Kill the shell (if running) and forget the terminal and its history. Closing an unknown id is a no-op. */
	"terminal.close": { params: { terminalId: string }; result: Record<string, never> };
	/** Rename a terminal tab (capability "terminal.rename"). */
	"terminal.rename": { params: { terminalId: string; title: string }; result: TerminalInfo };
	/**
	 * Read a file for the in-app viewer. `target` is a path as a model or tool wrote it: absolute,
	 * relative to `cwd`, `~/…` or `file://…`, possibly wrapped in quotes / backticks / brackets, with an
	 * optional line anchor. not_found when it does not exist; bad_request for a directory or empty target.
	 *
	 * `ifChanged`: size and modifiedAt of the copy the client already has; when both still match, the
	 * result is a FileUnchanged without content. Backends that predate it ignore the field and always
	 * send FileContent, so callers must accept either.
	 *
	 * `literal`: `target` is an exact absolute path (from fs.listDir): no quote stripping, `file://`, `~` or
	 * line-anchor parsing, so `a.ts:12` is the file named that. bad_request when not absolute. Older backends
	 * ignore it.
	 */
	/**
	 * Fuzzy file search for Quick Open (capability "fs.findFiles", decisions D43). Lists files under `root`
	 * (absolute, `~/…` allowed; bad_request otherwise, not_found when missing) like `rg --files`: respects
	 * .gitignore / .ignore, skips hidden files and `.git`. Scores with VS Code's Quick Open rules and returns at
	 * most `limit` (default 50, max 200) best first; an empty `query` returns []. The listing is cached per root
	 * and refreshed in the background; `truncated` when the root has more files than the backend indexes.
	 */
	"fs.findFiles": {
		params: { root: string; query: string; limit?: number };
		result: { files: FoundFile[]; truncated?: boolean };
	};
	/** Full-text search across files under `root` (capability "fs.search"). */
	"fs.search": {
		params: { root: string; query: string; caseSensitive?: boolean; regex?: boolean; limit?: number };
		result: { matches: SearchMatch[]; truncated: boolean };
	};
	"fs.readFile": {
		params: {
			target: string;
			cwd?: string;
			literal?: boolean;
			ifChanged?: { size: number; modifiedAt: number };
			/** Automatic Markdown preview: only images inside this session's cwd. Requires fs.inlineImage. */
			inlineImageSessionId?: string;
		};
		result: FileContent | FileUnchanged;
	};
	/*
	 * File management for the side panel's file tree (capability fs.manage). Paths are absolute on the
	 * backend machine (`~/…` allowed); relative paths are bad_request. not_found when a source is
	 * missing, conflict when a target already exists (nothing is overwritten, not even in a race: the
	 * target is claimed atomically). The last path segment of a created or renamed target must be a valid
	 * name (`isValidFileName`), else bad_request. Paths inside a `.git` directory are bad_request.
	 *
	 * `operationId` (optional, client-generated, `[A-Za-z0-9_-]{1,80}`): a retry with the same id returns the
	 * first call's result or error instead of running again (the backend remembers recent ids in memory; a
	 * restart forgets them). Reusing an id with different params is bad_request.
	 *
	 * `uniqueSuffix` (copy and rename): when `to` is taken, the backend picks the first free name
	 * `<stem><suffix><ext>`, `<stem><suffix> 2<ext>`, … in the same directory (`ext` empty for directories) and
	 * returns it as `path`. Clients pass a localized suffix such as " copy". Older backends ignore it and
	 * answer conflict.
	 *
	 * Every successful call is followed by an `fs_changed` global event.
	 */
	/** Create an empty file. */
	"fs.createFile": {
		params: { path: string; operationId?: string };
		result: { path: string };
	};
	/** Create one directory (the parent must exist). */
	"fs.createDir": {
		params: { path: string; operationId?: string };
		result: { path: string };
	};
	/**
	 * Rename or move a file or directory. `from === to` is a no-op. A change of letter case only works on
	 * case-insensitive filesystems. Moving across volumes copies, checks the source did not change meanwhile,
	 * then removes it (internal error naming the copy when removing fails). Moving a directory into itself or
	 * a descendant is bad_request.
	 */
	"fs.rename": {
		params: { from: string; to: string; uniqueSuffix?: string; operationId?: string };
		result: { path: string };
	};
	/** Delete a file or a directory recursively. Refuses (bad_request) the filesystem root and the home directory. */
	"fs.delete": {
		params: { path: string; operationId?: string };
		result: { ok: true };
	};
	/**
	 * Copy a file or a directory recursively; symlinks are copied as links. A directory into itself or a
	 * descendant is bad_request. A failed directory copy leaves no partial target.
	 */
	"fs.copy": {
		params: { from: string; to: string; uniqueSuffix?: string; operationId?: string };
		result: { path: string };
	};
	/**
	 * Save text to an existing file (capability "fs.write", decisions D42). `path` is absolute, as fs.readFile
	 * resolved it. `text` is written as UTF-8 exactly as sent (line endings untouched); a UTF-8 BOM the file
	 * already had is kept. At most 1 MiB, else bad_request. Writes through a symlink to its target, via a temp
	 * file renamed over it, keeping the file's mode.
	 *
	 * `expected`: the copy the client edited. Unless `force`, the write is refused with `conflict` when the file
	 * changed since: compared by `hash` when given, else by size and modifiedAt. A missing file is not_found
	 * unless `force`, which creates it (no BOM). Returns the new baseline; `hash` covers the bytes written.
	 */
	"fs.writeFile": {
		params: {
			path: string;
			text: string;
			expected?: { size: number; modifiedAt: number; hash?: string };
			force?: boolean;
		};
		result: { path: string; size: number; modifiedAt: number; hash: string };
	};
	/** A file's bytes, base64 in `data`, for saving on the client. At most 20 MiB, else bad_request. */
	"fs.downloadFile": {
		params: { path: string };
		result: { name: string; data: string; mimeType: string };
	};
	/**
	 * Re-send a user message with new text: the conversation branches off before that message (the old
	 * branch stays in the session tree). The client gets a `reset` event with the new history, then the
	 * turn's events. Idempotent per `clientMessageId`, like `sessions.prompt`.
	 */
	"sessions.editMessage": {
		params: { sessionId: string; itemId: string; text: string; clientMessageId: string };
		result: { disposition: "started" | "queued" | "handled" };
	};
	/**
	 * Capability "sessions.continue". Resume the current branch after its last turn ended with a failed or
	 * aborted model request, keeping that turn's tool calls and results in context (unlike sessions.editMessage,
	 * which branches before the user message). Fails unless the session is idle and the last assistant message on
	 * the branch has stopReason "error" or "aborted". Idempotent per clientMessageId.
	 */
	"sessions.continue": {
		params: { sessionId: string; clientMessageId: string };
		result: { disposition: "started" | "queued" | "handled" };
	};
	/** Remove every queued steering/follow-up message (pi has no per-message removal) and return them. */
	"sessions.clearQueue": { params: { sessionId: string }; result: { steering: string[]; followUp: string[] } };
	/** Act on an existing durable input, only while it is pending behind this particular run. */
	"sessions.sendPending": {
		params: { sessionId: string; submissionId: string; runId: string | null };
		result: { status: "sent" | "stale" | "busy" };
	};
	"sessions.abort": { params: { sessionId: string }; result: Record<string, never> };
	/** Restore recorded edit calls in the current conversation. Conflicts are skipped per file. */
	"sessions.undoEdits": {
		params: { sessionId: string; editIds: string[] };
		result: { restored: string[]; skipped: string[] };
	};
	"sessions.backgroundJob": { params: { sessionId: string; jobId: string }; result: { moved: boolean } };
	/** Independent byte offset into the retained output. Data is base64 to preserve split UTF-8 sequences. */
	"sessions.jobLog": {
		params: { sessionId: string; jobId: string; offset?: number };
		result: { from: number; next: number; bytes: number; data: string; ended: boolean };
	};
	"sessions.stopProcess": { params: { sessionId: string; processId: number }; result: Record<string, never> };
	"models.setDefaults": {
		params: Pick<PiSettings, "defaultModel" | "defaultThinkingLevel">;
		result: Record<string, never>;
	};
	"sessions.setModel": {
		params: { sessionId: string; model: ModelRef; sessionOnly?: boolean; thinkingLevel?: ThinkingLevel };
		result: Record<string, never>;
	};
	"sessions.setThinkingLevel": {
		params: { sessionId: string; level: ThinkingLevel };
		result: Record<string, never>;
	};
	"sessions.permissionRules": {
		params: { sessionId?: string };
		result: PermissionRules;
	};
	"sessions.revokePermission": {
		params: { sessionId?: string; scope: PermissionScope; rule: PermissionRule };
		result: PermissionRules;
	};
	"sessions.setPermissionMode": {
		params: { sessionId: string; mode: PermissionMode };
		result: Record<string, never>;
	};
	/** Turn Plan Mode on or off ("planMode"). Fails when the session has no Plan Mode or is read-only. */
	"sessions.setPlanMode": {
		params: { sessionId: string; active: boolean };
		result: Record<string, never>;
	};
	"settings.prompt.get": { params: Record<string, never>; result: PromptSettings };
	"settings.prompt.save": {
		params: Pick<PromptSettings, "revision" | "overrides">;
		result: PromptSettings;
	};
	/** Capability "onboarding". `currentVersion` is the backend's onboarding content version. */
	"onboarding.get": { params: Record<string, never>; result: { state: OnboardingState; currentVersion: number } };
	/** Marks steps completed and/or finishes; `reset` starts over (used by "Run onboarding again"). */
	"onboarding.update": {
		params: { completeSteps?: string[]; done?: boolean; reset?: boolean };
		result: { state: OnboardingState };
	};
	"sessions.rename": { params: { sessionId: string; name: string }; result: Record<string, never> };
	/** Does not change global/project defaults. The path must be from this session's skill list. */
	"sessions.setSkillEnabled": {
		params: { sessionId: string; path: string; enabled: boolean };
		result: Record<string, never>;
	};
	/** Reload skills, prompts, extensions and MCP. A busy session defers the reload until idle. */
	"sessions.reloadResources": {
		params: { sessionId: string };
		result: { pending: boolean };
	};
	/** `exposure` is required for the "exposure" action. Resolves when the action finished or started in the background. */
	"sessions.mcpAction": {
		params: { sessionId: string; server: string; action: McpAction | "exposure"; exposure?: McpExposure };
		result: { error?: string };
	};
	/** Starts compaction (aborting a running turn, like pi does) and returns; progress comes as events. */
	"sessions.compact": { params: { sessionId: string; customInstructions?: string }; result: Record<string, never> };
	"sessions.commands": { params: { sessionId: string }; result: { commands: SlashCommand[] } };
	"sessions.completeCommand": {
		params: { sessionId: string; name: string; argumentPrefix: string };
		result: { items: CompletionItem[] };
	};
	/**
	 * `@file` completion for the text before the cursor (pi's editor semantics). `prefix` is the
	 * `@...` text the chosen value replaces; files get a trailing space, directories do not.
	 */
	"sessions.completeFile": {
		params: { sessionId: string; textBeforeCursor: string };
		result: { prefix: string; items: (CompletionItem & { isDirectory: boolean })[] } | null;
	};
	/** Archive or restore a session (listed sessions only). Running sessions cannot be archived. */
	/** Archiving also unpins. */
	"sessions.setArchived": { params: { sessionPath: string; archived: boolean }; result: Record<string, never> };
	"sessions.setPinned": { params: { sessionPath: string; pinned: boolean }; result: Record<string, never> };
	/** Only the last folderless reference can remove its directory. Nonempty folders require explicit consent. */
	"sessions.delete": {
		params: { sessionPath: string; deleteFolder?: boolean };
		result: { folderCleanupFailed?: true };
	};
	/**
	 * What deleting a folderless session would remove (capability "sessions.folderless"). `sharedWith`: other
	 * sessions using the directory (> 0: it stays). `truncated`: counting stopped early; files/bytes are lower bounds.
	 */
	"sessions.folderlessInfo": {
		params: { sessionPath: string };
		result: { dir: string; files: number; bytes: number; truncated?: true; sharedWith: number; empty?: true };
	};
	/** Show the previous/next sibling of a user message (its latest continuation). Idle sessions only. */
	"sessions.switchBranch": {
		params: { sessionId: string; itemId: string; direction: -1 | 1 };
		result: Record<string, never>;
	};
	/**
	 * New session with the history before a user message (pi's /fork). Returns its path (open it with
	 * sessions.open) and the message text, for the composer.
	 */
	"sessions.fork": { params: { sessionId: string; itemId: string }; result: { sessionPath: string; text: string } };
	/** New session with a copy of the current branch (or ending at `leafId`). */
	"sessions.clone": { params: { sessionId: string; leafId?: string }; result: { sessionPath: string } };
	/** Projected session tree for the visual mind-map view (`sessions.tree` capability). */
	"sessions.getTree": { params: { sessionId: string }; result: SessionTreeSnapshot };
	"sessions.getTreeSummary": { params: { sessionId: string }; result: SessionTreeSummary };
	/** Null when the node disappeared or the ordered entry IDs no longer match. */
	"sessions.getTreeNodeDetail": {
		params: { sessionId: string; nodeId: string; entryIds: string[] };
		result: SessionTreeNode | null;
	};
	/** Heuristic context composition and autocompact headroom breakdown (`sessions.contextBreakdown` capability). */
	"sessions.getContextBreakdown": { params: { sessionId: string }; result: ContextBreakdownSnapshot };
	/** Navigate the session tree to `targetId` (or its latest leaf when `toLatestLeaf` is true). Idle sessions only. */
	"sessions.navigateTree": {
		params: {
			sessionId: string;
			targetId: string;
			toLatestLeaf?: boolean;
			summarize?: boolean;
			customInstructions?: string;
			label?: string;
		};
		result: { cancelled: boolean; editorText?: string; activeLeafId: string | null };
	};
	/** Set or clear a bookmark label on a session entry (`sessions.tree` capability). */
	"sessions.setEntryLabel": {
		params: { sessionId: string; entryId: string; label?: string };
		result: Record<string, never>;
	};
	"providers.list": { params: Record<string, never>; result: { providers: ProviderInfo[] } };
	/** Read plan, quota windows, resets and credits of a signed-in plugin provider (`providers.account`). */
	"providers.accountUsage": { params: { providerId: string }; result: { usage: ProviderAccountUsage } };
	/** Claim daily check-in for a signed-in plugin provider (`providers.account`). */
	"providers.checkin": { params: { providerId: string }; result: { result: ProviderCheckinResult } };
	/** Start a login; progress and prompts arrive as `auth_flow` events. */
	"auth.login": { params: { providerId: string; type: AuthType }; result: { flowId: string } };
	/** Running and recently finished flows (for clients that (re)connect mid-login). */
	"auth.flows": { params: Record<string, never>; result: { flows: AuthFlow[] } };
	"auth.respond": { params: { flowId: string; promptId: string; value: string }; result: { accepted: boolean } };
	"auth.cancel": { params: { flowId: string }; result: Record<string, never> };
	"auth.logout": { params: { providerId: string }; result: Record<string, never> };
	/**
	 * Add an account to `baseProvider` (`providers.multiAccount`) and start its sign-in, as `auth.login`
	 * does. `providerId` is the new account's provider id. An account whose sign-in fails, is cancelled
	 * or turns out to be one already signed in is not kept: read `providers.list` after the flow ends.
	 */
	"accounts.add": {
		params: { baseProvider: string; type: AuthType; label?: string };
		result: { providerId: string; flowId: string };
	};
	/** Name an account (a base provider too). An empty label goes back to what the sign-in reports. */
	"accounts.rename": { params: { providerId: string; label: string }; result: Record<string, never> };
	/**
	 * Sign an extra account out and remove it. Sessions on its models keep their model reference, which
	 * no longer resolves. A base provider is refused (bad_request): use `auth.logout`.
	 */
	"accounts.remove": { params: { providerId: string }; result: Record<string, never> };
	/**
	 * Removes a provider and its sign-in. Settings that named one of its models (the default model, a subagent
	 * type's) are cleared and reported; sessions on one keep their history and ask for another model.
	 */
	"providers.remove": { params: { id: string }; result: { cleared?: string[] } };
	/** "providers.instances". */
	"providers.types": { params: Record<string, never>; result: { types: ProviderTypeInfo[] } };
	"providers.add": { params: { type: string; provider: ProviderChange }; result: { id: string } };
	"providers.update": { params: { id: string; provider: ProviderChange }; result: Record<string, never> };
	"providers.setEnabled": { params: { id: string; enabled: boolean }; result: Record<string, never> };
	/** The models of a provider's type, to choose which of them it offers (`ProviderChange.hidden`). Empty for generic types. */
	"providers.catalog": {
		params: { id: string } | { type: string };
		result: { models: Pick<ModelInfo, "id" | "name" | "contextWindow" | "reasoning">[] };
	};
	/** What `providers.remove` would clear, for the question before it. */
	"providers.references": { params: { id: string }; result: { settings: string[]; sessions?: number } };
	/**
	 * List the models an OpenAI-compatible endpoint offers (`GET {baseUrl}/models`). Without `apiKey`,
	 * a saved provider's (`providerId`) credentials are used.
	 */
	"providers.discoverModels": {
		params: { baseUrl: string; api: string; apiKey?: string; headers?: Record<string, string>; providerId?: string };
		result: { models: { id: string; name?: string }[] };
	};
	"plugins.list": {
		params: Record<string, never>;
		result: { plugins: PluginInfo[]; status: PluginsStatus; errors: string[]; available: boolean };
	};
	/** `confirmed` must be true: plugins run with the backend user's privileges. */
	"plugins.enable": {
		params: { confirmed: boolean };
		result: { status: PluginsStatus };
	};
	/** Stop the plugin host and unregister its providers. */
	"plugins.disable": { params: Record<string, never>; result: { status: PluginsStatus } };
	"plugins.search": {
		params: { query: string };
		result: { results: PluginMarketItem[] };
	};
	"plugins.detail": {
		params: { name: string };
		result: PluginDetail;
	};
	"plugins.checkUpdates": {
		params: Record<string, never>;
		result: { checkedAt: string; updates: PluginUpdateInfo[] };
	};
	/**
	 * Install or remove a community plugin, then restart the plugin host. `confirmed` must be true:
	 * plugins run with the backend user's privileges, so the client has to ask the user first.
	 */
	"plugins.change": {
		params: { action: "install" | "remove"; spec: string; confirmed: boolean };
		result: { message: string };
	};
	/** Probe without launching the browser. */
	"browser.status": { params: Record<string, never>; result: BrowserStatus };
	/** Launch the dedicated Chrome and wait for CDP. Never adopt an unknown process. */
	"browser.launch": { params: Record<string, never>; result: BrowserStatus };
	/** Local Desktop only. Leave the dedicated profile on disk. */
	"browser.stop": { params: Record<string, never>; result: BrowserStatus };
	"settings.get": {
		params: { cwd?: string };
		result: {
			pi: PiSettings;
			argon: ArgonSettings;
			/** With `cwd`: the project's private Argon settings (only the keys it sets). */
			argonProject?: ArgonProjectSettings;
			/** Current effective proxy in this backend environment, for display in Settings. */
			proxyStatus?: ProxyStatus;
		};
	};
	"settings.update": {
		params: { pi?: Partial<PiSettings>; argon?: Partial<ArgonSettings>; defaultPermissionMode?: PermissionMode };
		result: Record<string, never>;
	};
	/**
	 * Set (`set`) or remove (`unset`, falling back to the global value) the project's private Argon
	 * settings. `set.mcpServers` replaces the whole map. Applies to sessions started afterwards.
	 */
	"settings.updateArgonProject": {
		params: { cwd: string; set?: ArgonProjectSettings; unset?: (keyof ArgonProjectSettings)[] };
		result: Record<string, never>;
	};
	/** The global mcp.json and, with `cwd`, the project's. */
	"mcp.config.get": {
		params: { cwd?: string };
		result: { global: McpConfigFile; project?: McpConfigFile };
	};
	/**
	 * Create (`create: true`; the name must be unused in that file) or update a server, renaming it
	 * when `previousName` differs. Validated with pi's rules (bad_request on failure). Loaded sessions
	 * the file affects are reloaded (running ones after their turn).
	 */
	"mcp.config.saveServer": {
		params: McpConfigTarget & {
			name: string;
			previousName?: string;
			form: McpServerForm;
			create: boolean;
			exposure?: McpExposure;
		};
		result: Record<string, never>;
	};
	"mcp.config.removeServer": { params: McpConfigTarget & { name: string }; result: Record<string, never> };
	/**
	 * Add pasted server entries (`mcpServers` values, as JSON) to a file. Each is validated with pi's
	 * rules; nothing is written when any fails (bad_request listing them). Names already in the file
	 * are a conflict unless `replace`. Reloads affected sessions.
	 */
	"mcp.config.importServers": {
		params: McpConfigTarget & { servers: Record<string, unknown>; replace?: boolean };
		result: { added: string[]; replaced: string[] };
	};
	/** Global default for new sessions (the global mcp.json `enabled`). Loaded sessions are not changed. */
	"mcp.config.setEnabled": { params: { name: string; enabled: boolean }; result: Record<string, never> };
	/** An mcp.json as text, for the raw editor (`text` is "" when the file does not exist). */
	"mcp.config.getText": { params: McpConfigTarget; result: { path: string; text: string; version: string } };
	/**
	 * Replace an mcp.json. Rejected (bad_request) when it is not valid JSON or pi reports an error for
	 * it, and (conflict) when it changed since `version` was read. Reloads affected sessions.
	 */
	"mcp.config.setText": {
		params: McpConfigTarget & { text: string; version: string };
		result: { version: string };
	};
	"projects.list": { params: Record<string, never>; result: { projects: ProjectPrefs[] } };
	"projects.update": {
		params: ProjectPrefs;
		result: Record<string, never>;
	};
	"projects.setTrust": {
		params: { cwd: string; decision: ProjectTrustDecision };
		result: Record<string, never>;
	};
	/** Devices paired with this gateway (capability "devices"). Each has its own token and can be revoked alone. */
	"devices.list": { params: Record<string, never>; result: { devices: DeviceInfo[] } };
	/** A one-time code a new device trades for its token at `POST /pair`. */
	"devices.createPairing": {
		/**
		 * Whose the new device will be: `userId` someone already here (default: the caller), `newUser` a person made
		 * when the code is used. Only the creator may pair for anyone but themselves.
		 */
		params: {
			name?: string;
			userId?: string;
			newUser?: { name: string; admin?: boolean; projects?: string[]; askProjects?: string[] };
		};
		result: {
			/** Short, to type. Works on a direct connection only. */
			code: string;
			/** Long, for links. Works directly and through a relay. */
			linkCode: string;
			expiresAt: number;
			/** Set when the gateway is on a relay: what a pairing link needs to reach it there. */
			relay?: { url: string; gatewayId: string };
		};
	};
	/** Revoking closes the device's connections; its token stops working at once. */
	"devices.revoke": { params: { deviceId: string }; result: Record<string, never> };
	/** The people who use this gateway (capability "users"). */
	"collaboration.list": { params: Record<string, never>; result: { sessions: SharedConversation[] } };
	"collaboration.read": { params: { sessionId: string }; result: SharedTranscript };
	"collaboration.ask": { params: { sessionId: string; question: string }; result: { answers: SharedMessage[] } };
	"collaboration.clear": { params: { sessionId: string }; result: Record<string, never> };
	"sessions.sharePreview": { params: { sessionId: string }; result: { messages: SharedMessage[]; branch?: string } };
	"sessions.setShared": {
		params: { sessionId: string; shared: boolean; branch?: string };
		result: Record<string, never>;
	};
	"users.list": { params: Record<string, never>; result: { users: UserInfo[] } };
	/** Creator, or anyone for themselves. */
	"users.rename": { params: { userId: string; name: string }; result: Record<string, never> };
	/** Creator only. Project access is scoped to shared conversations. */
	"users.update": {
		params: { userId: string; admin?: boolean; projects?: string[]; askProjects?: string[] };
		result: Record<string, never>;
	};
	/** Creator only. Revokes every device of theirs; the owner cannot be removed. */
	"users.remove": { params: { userId: string }; result: Record<string, never> };
	"interactions.respond": {
		params: { sessionId: string; interactionId: string; response: InteractionResponse };
		result: { accepted: boolean };
	};
}

export type CollaborationRole = "owner" | "admin" | "member";
export interface SharedConversation {
	sessionId: string;
	project: string;
	title: string;
	canAsk: boolean;
}
export interface SharedMessage {
	role: "user" | "assistant";
	text: string;
}
export interface SharedTranscript extends SharedConversation {
	messages: SharedMessage[];
	answers: SharedMessage[];
}
export interface UserInfo {
	role?: CollaborationRole;
	/** Subset of projects where members can ask questions about shared text. */
	askProjects?: string[];
	id: string;
	name: string;
	createdAt: number;
	deviceCount: number;
	/** Has a connection open right now. */
	online?: boolean;
	/** True for the person asking. */
	current?: boolean;
	/** The gateway's own account: always an administrator, cannot be removed. */
	owner?: boolean;
	/** The owner has not been given a name yet: a client signed in as them should ask for one (users.rename). */
	needsSetup?: boolean;
	/** Project administrator or creator. See role for the distinction. */
	admin?: boolean;
	/** Project roots with explicitly shared conversations. */
	projects: string[];
}

export interface DeviceInfo {
	id: string;
	name: string;
	/** Whose device it is (capability "users"). */
	userId?: string;
	createdAt: number;
	lastSeenAt?: number;
	/** True for the device asking. */
	current?: boolean;
	/** How it is connected right now, when it is. */
	connected?: "direct" | "relay";
}

export type MethodName = keyof Methods;
export type MethodParams<M extends MethodName> = Methods[M]["params"];
export type MethodResult<M extends MethodName> = Methods[M]["result"];

// ---------------------------------------------------------------------------
// Frames
// ---------------------------------------------------------------------------

/**
 * Credentials dictation uses (decisions D38). `chatgpt`: the ChatGPT (openai-codex) login; `openai`: an OpenAI API
 * key; `xai`: the xAI login or API key; `gemini`: a Google AI Studio API key (provider `google`, not OAuth);
 * `siliconflow` / `zhipu` / `groq` / `custom`: standalone OpenAI-compatible HTTP `/v1/audio/transcriptions` services.
 * Clients must tolerate values they do not know.
 */
export type TranscriptionSource = "chatgpt" | "openai" | "xai" | "gemini" | "siliconflow" | "zhipu" | "groq" | "custom";

export type ErrorCode =
	| "unavailable"
	| "unauthorized"
	| "protocol_mismatch"
	| "bad_request"
	| "not_found"
	/** The caller is known but may not do this (capability "users"): not an administrator, or not in the project. */
	| "forbidden"
	| "conflict"
	| "internal"
	| "disconnected"
	| "timeout";

export interface ProtocolError {
	code: ErrorCode;
	message: string;
	/** Set with code "protocol_mismatch". */
	mismatch?: ProtocolMismatch;
}

/** The two sides' supported ranges did not overlap; `upgrade` names the side that is too old. */
export interface ProtocolMismatch {
	backend: { version: number; min: number };
	client: { version: number; min: number };
	upgrade: "backend" | "client";
}

/** Chord link bytes multiplexed on an authenticated connection that negotiated sync.chord.v1. */
type ChordFrame = { kind: "chord"; data: string };

export type ClientFrame =
	| ChordFrame
	| {
			kind: "hello";
			protocolVersion: number;
			/** Oldest protocol the client still speaks. Absent (older clients): equal to protocolVersion. */
			minProtocolVersion?: number;
			token: string;
			clientName: string;
			/** Optional client UI features. Absent means legacy select/input/editor only. */
			capabilities?: string[];
	  }
	| { kind: "request"; id: string; method: MethodName; params: unknown }
	/** Liveness probe; only sent when the backend announced "heartbeat". */
	| { kind: "ping"; nonce: string };

export type ServerFrame =
	| ChordFrame
	| { kind: "chord_unavailable" }
	| {
			kind: "welcome";
			protocolVersion: number;
			/** Oldest protocol the backend still accepts. Absent (older backends): equal to protocolVersion. */
			minProtocolVersion?: number;
			environment: EnvironmentInfo;
			/**
			 * Random per backend process start. A change across reconnects means the backend restarted:
			 * seq numbers began again and loaded sessions are gone. Absent on older backends.
			 */
			instanceId?: string;
			/** Only developers negotiating per-worker recovery receive the worker directory. */
			workers?: WorkerState[];
			/** Absent on older backends: none. Unknown entries are ignored. */
			capabilities?: string[];
			/** The person this connection signed in as (capability "users"); details come from users.list. */
			user?: { id: string };
	  }
	| { kind: "pong"; nonce: string }
	| { kind: "response"; id: string; ok: true; result: unknown }
	| { kind: "response"; id: string; ok: false; error: ProtocolError }
	| { kind: "session_event"; envelope: SessionEventEnvelope }
	| { kind: "global_event"; event: GlobalEvent }
	/** Only for terminals this connection attached to. */
	| { kind: "terminal_event"; event: TerminalEvent }
	| { kind: "fatal"; error: ProtocolError };

export type AiServiceKind = "search" | "voice" | "image";
export interface AiServiceChoice {
	/** A connected Codex account, not a guarantee of Skydive access. */
	codexOAuth?: boolean;
	workspaceId?: string;
	custom?: { baseUrl: string; model: string };
	modelRef?: ModelRef;
	id: string;
	name: string;
	type: "current" | "model" | "provider" | "service" | "custom";
	ready: boolean;
	fetch?: boolean;
	keySource?: "stored" | "env";
	fixedModel?: string;
	/** Suggested requests are separate from the model the service reports. */
	image?: { route: "codex" | "openai" | "compatible"; savedModel?: string };
}
export interface AiServiceConfig {
	enabled: boolean;
	source: string;
	model?: string;
	baseUrl?: string;
}
export interface AiServiceInfo extends AiServiceConfig {
	kind: AiServiceKind;
	choices: AiServiceChoice[];
}
export interface AiServiceChange extends AiServiceConfig {
	credentialsOnly?: boolean;
	workspaceId?: string;
	kind: AiServiceKind;
	/** Only standalone services. Omit to keep, null to remove. */
	key?: string | null;
}
