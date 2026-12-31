/**
 * Everything that touches Pi Durable: the Harness, the approval gate, and the session index document.
 * Durable is experimental and its API moves between releases, so its types stop here and in project.ts.
 */

import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
	FileDiff,
	HistoryCursor,
	InteractionResponse,
	PermissionMode,
	PermissionRule,
	PlanModeState,
	SessionRunOutcome,
	UsageInfo,
} from "@argonium/shared";
import { todoProgress } from "@argonium/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { copyJson } from "@earendil-works/chord/json";
import { clampThinkingLevel, type Message, type Tool } from "@earendil-works/pi-ai";
import { CodemodeSandbox } from "@earendil-works/pi-codemode";
import {
	type Agent,
	AgentDoc,
	type Conversation,
	createRegistry,
	defineDoc,
	defineExtension,
	defineSignal,
	defineTool,
	type GenerationHooks,
	GenerationTask,
	Harness,
	hook,
	InboxDoc,
	type JsonObject,
	LiveDoc,
	section,
	ToolTask,
	UsageDoc,
	wrapSection,
	wrapTool,
} from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME, createCodemodeExtension } from "@earendil-works/pi-durable/codemode";
import { NodeExecutionEnv } from "@earendil-works/pi-durable/env/node";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";
import { createReadTool, createWriteTool } from "@earendil-works/pi-durable/tools";
import { bool, num, obj, oneOf, opt, str, unknown } from "@earendil-works/pi-schema";
import { type AgentDefinition, discoverAgents, findAgent } from "./agents.ts";
import { createPatchTool, patchDiffs } from "./apply-patch.ts";
import { type Branch, conversationsOf } from "./branches.ts";
import { codexCompact } from "./codex-compact.ts";
import { type GatewayConfig, log } from "./config.ts";
import { compactionTokens } from "./context-breakdown.ts";
import { OWNER_ID } from "./devices.ts";
import { approvalFileVersion, openPreviews } from "./diffs.ts";
import { EditUndo } from "./edit-undo.ts";
import { inspectionTools } from "./exec/inspect.ts";
import { type JobInfo, JobManager } from "./exec/jobs.ts";
import { policyFor } from "./exec/policy.ts";
import { openSandbox, type Sandbox } from "./exec/sandbox.ts";
import { createShellTools, endNotice, JOB_INPUT } from "./exec/tools.ts";
import { windowsShell } from "./exec/windows.ts";
import { discoverLocalAgents, type ExternalTransport, externalDefinition, runExternal } from "./external-agents.ts";
import {
	changesFiles,
	exactFileTool,
	existingFileSpelling,
	FILE_VERSIONS,
	fileDenial,
	fileOperation,
} from "./file-operations.ts";
import { goalExtension, goalTools, settleGoal } from "./goal.ts";
import { HISTORY_WINDOW, HistoryWindow, reverseEntries } from "./history.ts";
import {
	ASK,
	askPrompts,
	askResult,
	askTool,
	EXIT_PLAN_MODE,
	exitPlanModeTool,
	planInstructions,
	planResult,
	validateAskResponse,
} from "./interactive-tools.ts";
import { admitJob, drainShellSteers } from "./job-delivery.ts";
import { offersEditor, resolveHarness } from "./model-harness.ts";
import { type ModelChoice, setupModels } from "./models.ts";
import { PATCH, planPatch } from "./patch.ts";
import { changeRules, needsApproval, suggestRule, wantsOut } from "./permissions.ts";
import { planModeVerdict, readPlan, validatePlanResponse } from "./plan-mode.ts";
import { type DurableView, JOB_ENTRY, type PendingApproval, USER_ENTRY, unansweredResult } from "./project.ts";
import { createPromptExtension, promptRenderer } from "./prompt.ts";
import { configurePromptPredictions, PredictionUsage } from "./prompt-prediction.ts";
import { installProxy } from "./proxy.ts";
import { isMcp, Resources, resourceExtension, type ServerChoice } from "./resources.ts";
import { RequestError } from "./server.ts";
import { AiServices } from "./services/config.ts";
import { createServiceTools, serviceTools } from "./services/tools.ts";
import { openSettings, type SettingsStore } from "./settings.ts";
import {
	agentToolDescription,
	approvalKey,
	createSubagents,
	describe as describeSubagent,
	MAX_RUNNING,
	perParent,
	type StoredSubagent,
	type Subagents,
	subagentPrompt,
	subagentSessionId,
} from "./subagents.ts";
import { editTasksTool, todoTool } from "./todo.ts";
import { configureToolDescriptions, requestWithDescriptions, wantsDescriptions } from "./tool-descriptions.ts";
import {
	scriptDeclaration,
	scriptModeWraps,
	scriptOnlySection,
	toolRules,
	type WorkflowPhase,
	withGuidelines,
	workflowToolReplay,
} from "./tool-prompt.ts";
import { applyCommand, carryTasks, type WorkflowCommand } from "./workflow-commands.ts";
import { charge, restoreWorkflow, trackGoalWork, WORKFLOW, type Workflow, WorkflowDoc } from "./workflow-state.ts";
import { createWorktree, ensureWorktree, settleWorktree, type Worktree } from "./worktrees.ts";

export const context = BACKGROUND_CONTEXT;

/** The answer a parked tool call waits for: an approval, or for `ask` and `exit_plan_mode` the user's `response`. */
const Approval = defineSignal({
	name: "argonium.approval",
	version: 1,
	schema: obj({ allow: bool(), response: opt(unknown()) }),
});
const DAY = 24 * 60 * 60 * 1000;
const SUBAGENT = "Agent";
const SUBAGENT_RESULT = "get_subagent_result";
const STOP_SUBAGENT = "stop_subagent";
const STEER_SUBAGENT = "steer_subagent";
/** A subagent does its task and reports: these are for the agent the user talks to. */
const SUBAGENT_TOOLS = new Set([SUBAGENT, SUBAGENT_RESULT, STOP_SUBAGENT, STEER_SUBAGENT]);

export interface SessionRecord {
	conversationId: number | string;
	cwd: string;
	/** Identity of a gateway-created chat directory. Only the boolean flag goes on the wire. */
	folderless?: string;
	name?: string;
	firstMessage: string;
	messageCount: number;
	/** Last projected idle result on this branch. Missing on older indexes and while changing branches. */
	result?: SessionRunOutcome | "stopped" | "idle" | "running";
	/** Durable tail whose user count and first message the long-session index describes. */
	historyHead?: string;
	createdAt: number;
	modifiedAt: number;
	lastPromptAt?: number;
	archived?: boolean;
	shared?: boolean;
	pinnedAt?: number;
	deleted?: boolean;
	/** The person who started it (devices.ts). Absent on sessions from before people existed. */
	createdBy?: string;
	/** Unset: follows the settings' default mode. */
	permissionMode?: PermissionMode;
	/** Rules granted with "allow for this session". */
	grants?: PermissionRule[];
	skillChoices?: Record<string, boolean>;
	mcpChoices?: Record<string, ServerChoice>;
	/** A stop or a metered goal: background results are noted without starting an independent reply. */
	jobsQuiet?: boolean;
	/** Automatic naming is finished or disabled by a manual rename. */
	autoNamed?: boolean;
	/** Conversations of this session's subagents; their tool calls answer to this session's permissions. */
	children?: { conversationId: number | string; readOnly: boolean; tools?: string[]; cwd?: string }[];
	/** The session's subagents, oldest first (subagents.ts). */
	subagents?: StoredSubagent[];
	/** This entry is a subagent's conversation, of that session: it can be opened, and is in no list. */
	parent?: string;
	/** Bookmarks in the session tree, by step id (`<conversation>:<entry>`). */
	labels?: Record<string, string>;
	/** Plan Mode is on: the session only reads, and writes its plan file, until the plan is approved. */
	planMode?: boolean;
	/** The conversations this session left behind or moved onto when a message was edited (branches.ts). */
	branches?: Branch[];
}

/** The gateway's index of conversations. Durable has no "list conversations", and titles, pins and so on are ours. */
// Stored as plain JSON; `SessionRecord` is its shape.
const SessionIndex = defineDoc<{ sessions: Record<string, JsonObject>; worker?: { slot: number; id: string } }>({
	kind: "argonium.sessions",
	version: 1,
	scope: "session",
	initial: () => ({ sessions: {} }),
	checkpointWhen: () => false,
});

/** A choice made mid-run is visible to clients immediately, but never changes a tool loop in flight. */
const Selection = defineDoc<{
	temporary?: boolean;
	next?: { model: { provider: string; modelId: string }; thinkingLevel: string };
}>({
	kind: "argonium.selection",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({}),
	checkpointWhen: () => false,
});

export type ApprovalAnswer = "delivered" | "duplicate" | "closed" | "not_found" | "invalid";
export type ApprovalDecision = "allow" | "allow_session" | "allow_project" | "allow_always" | "deny";

export interface Engine {
	/** Private Durable database identity, independent of process restarts. */
	readonly databaseId?: string;
	readonly resources: Resources;
	readonly services: AiServices;
	readonly edits: EditUndo;
	readonly models: Awaited<ReturnType<typeof setupModels>>;
	readonly predictions: ReturnType<typeof configurePromptPredictions>;
	readonly settings: SettingsStore;
	/** Start running unfinished work. Call once listeners are attached: resuming reruns parked approval gates. */
	start(): void;
	readonly resumeIds: ReadonlySet<string>;
	/** Bridge the gap between job/child settlement and delivery of its result to Pi. */
	holdDelivery?: (id: string) => () => void;
	/** The index as of the last commit. The gateway is the only writer, so this copy is always current. */
	sessions(): Record<string, SessionRecord>;
	updateSession(id: string, change: (record: SessionRecord) => void): Promise<SessionRecord | undefined>;
	createSession(cwd: string, createdBy?: string, folderless?: string): Promise<{ id: string; record: SessionRecord }>;
	/**
	 * A new session that continues from another one's transcript up to and including entry `at`; with no entry, an
	 * empty session in the same directory with the same model.
	 */
	forkSession(id: string, at: string | undefined, view: DurableView): Promise<{ id: string; record: SessionRecord }>;
	/**
	 * Move a session back: it continues from its transcript up to and including entry `at` (nothing, when undefined),
	 * on a fork, so what came after stays in storage as another branch. `ordinal`: which user message is being
	 * replaced (0 for the first). Used to edit and resend a message.
	 */
	rewindSession(id: string, at: string | undefined, view: DurableView, ordinal: number): Promise<SessionRecord>;
	/** Show another of the session's branches (one of `branches`, or the conversation the first branch left). */
	showBranch(id: string, conversationId: number | string): Promise<SessionRecord>;
	/** One short model answer outside any conversation, without tools. */
	ask(
		model: ModelChoice,
		systemPrompt: string,
		text: string,
		options?: { signal: AbortSignal; context?: string; maxTokens?: number; maxRetries?: number },
	): Promise<string | undefined>;
	/** Configure the next run. Automatic changes never override an explicitly pinned draft. */
	setModel(id: string, model: ModelChoice, level: string, mode: "temporary" | "normal" | "draft"): Promise<void>;
	defaultFor(user: string): ModelChoice;
	sessionsUsingProvider(provider: string): Promise<number>;
	setThinkingLevel(id: string, level: string): Promise<ModelChoice>;
	/** The mode a session's tool calls are checked against. */
	permissionMode(id: string): PermissionMode;
	/** Change a session's mode; calls already waiting that the new mode lets through run. */
	changeSessionRule(id: string, rule: PermissionRule, add: boolean): Promise<void>;
	setPermissionMode(id: string, mode: PermissionMode): Promise<void>;
	conversation(id: string): Promise<Conversation | undefined>;
	/** Interrupt a specific run for one queued input. */
	sendPending(id: string, submissionId: string, runId: string | null): Promise<"sent" | "stale" | "busy">;
	abortSession(id: string, conversation: Conversation): Promise<void>;
	withdraw(submissionIds: readonly unknown[]): Promise<void>;
	/** Watch a conversation from its trusted tail or, without a checkpoint, the entire transcript. */
	watch(
		conversation: Conversation,
		listener: (view: DurableView, history?: HistoryCursor) => void,
		summary?: { count: number; head?: string },
	): Promise<() => Promise<void>>;
	/**
	 * Start a compaction. False when it ended at once with nothing to summarize: the conversation is still shorter
	 * than what a compaction keeps. True while it is still working, which the session state shows.
	 */
	compact(id: string, instructions?: string): Promise<boolean>;
	/** The change a file-changing tool call was about to make, taken just before it ran. Kept in memory only. */
	previewOf(toolCallId: string): FileDiff[] | undefined;
	contextForBreakdown(conversation: Conversation): Promise<{
		messages: readonly Message[];
		grammarTools: boolean;
		lastCompactionAt?: number;
	}>;
	sessionModelUsage(id: string): Promise<UsageInfo | undefined>;
	/** A snapshot of every conversation of a session, a fork always after the conversation it came from. */
	branchViews(id: string): Promise<{ conversationId: number | string; view: DurableView }[]>;
	planMode(id: string): PlanModeState;
	setPlanMode(id: string, active: boolean): Promise<void>;
	workflow(id: string, chat: Conversation, command: WorkflowCommand): Promise<"handled" | "started">;
	/**
	 * Answer a waiting `ask` or `exit_plan_mode` call. An approved plan turns Plan Mode off; `plan` is returned
	 * when the user wants it implemented in a new session.
	 */
	answerQuestion(
		taskId: string,
		response: InteractionResponse,
	): Promise<{ result: ApprovalAnswer; fresh?: { plan: string; planPath: string; title?: string } }>;
	/** Approvals the gate is waiting on for one session. */
	approvals(sessionId: string): PendingApproval[];
	onSharingChanged(listener: (sessionId: string, shared: boolean) => void): void;
	onApprovalsChanged(listener: (sessionId: string) => void): void;
	/** `rule`: what "allow for this session" / "always allow" should cover, when the client chose it. */
	answerApproval(taskId: string, decision: ApprovalDecision, rule?: PermissionRule): Promise<ApprovalAnswer>;
	close(): Promise<void>;
	/** The processes sessions started (exec/jobs.ts). */
	jobs: JobManager;
	sandbox: Sandbox;
	subagents: Subagents;
	onSubagentsChanged(listener: (sessionId: string) => void): void;
	agentTypes(cwd: string | undefined, all?: boolean): AgentDefinition[];
	customAgents(): boolean;
	syncCodemode(): void;
	recheckApprovals(): Promise<void>;
	/** The user's `@name text`: say it to the session's subagent of that name, or start one of that type with it. */
	mentionSubagent(
		sessionId: string,
		target: string,
		text: string,
		key: string,
	): Promise<{ disposition: "started" | "steered" | "resumed"; subagentId?: string }>;
	/** Give the model the reports that waited, and let it go on. Returns how many there were. */
	deliverSubagents(sessionId: string): Promise<number>;
}

export const sessionIdOf = (conversationId: number | string) => `c${conversationId}`;

export async function openEngine(config: GatewayConfig): Promise<Engine> {
	const settings = openSettings(config);
	if (config.shard?.trust) settings.replaceTemporaryTrust?.(config.shard.trust);
	const uninstall = installProxy(() => settings.argon.proxy, config.providerEnv);
	try {
		const engine = await createEngine(config, settings);
		const close = engine.close.bind(engine);
		engine.close = () => close().finally(uninstall);
		return engine;
	} catch (error) {
		uninstall();
		throw error;
	}
}

async function createEngine(config: GatewayConfig, settings: SettingsStore): Promise<Engine> {
	const renderPrompt = promptRenderer(() => settings.prompt);
	const models = await setupModels(config.providerEnv, config.home, config.shard?.slot);
	const storage = config.shard?.storage ?? config.home;
	const slot = config.shard?.slot;
	const localId = (id: number | string) => (slot ? `w${slot}-${sessionIdOf(id)}` : sessionIdOf(id));
	const services = new AiServices(config, models);
	const predictions = configurePromptPredictions(models.models);
	configureToolDescriptions(models.models, () => settings.argon.toolDescriptions);
	models.preferred = () => {
		const model = settings.pi.defaultModel;
		return model ? { provider: model.provider, modelId: model.id } : undefined;
	};
	const externalAnswers = new Map<string, (allow: boolean) => void>();
	const pending = new Map<string, PendingApproval & { rawTaskId: unknown; sessionId: string }>();
	const approvalListeners = new Set<(sessionId: string) => void>();
	const subagentListeners = new Set<(sessionId: string) => void>();
	const approvalsChanged = (sessionId: string) =>
		queueMicrotask(() => {
			for (const listener of approvalListeners) listener(sessionId);
		});

	const previews = openPreviews(join(storage, "write-diffs.jsonl"));
	const edits = new EditUndo();
	const sandbox = openSandbox(config.sandbox);
	const jobs = new JobManager(storage, sandbox);
	let index: Record<string, SessionRecord> = {};
	const owners = new Map<string, string>();
	function rememberOwner(id: string, record: SessionRecord) {
		owners.set(String(record.conversationId), record.parent ?? id);
		for (const child of record.children ?? []) owners.set(String(child.conversationId), id);
	}
	/** Which session a conversation belongs to. Usually `sessionIdOf`, but an edited message moves a session to a fork. */
	const sessionOfConversation = (conversationId: unknown) => {
		const key = String(conversationId);
		return owners.get(key) ?? localId(key);
	};
	/** Where a conversation works: its session's folder, or for a subagent with a worktree of its own, that. */
	const cwdOf = (conversationId: unknown) => {
		const record = index[sessionOfConversation(conversationId)];
		const child = record?.children?.find((candidate) => String(candidate.conversationId) === String(conversationId));
		return child?.cwd ?? record?.cwd ?? config.defaultCwd;
	};
	const planPathOf = (id: string) => join(storage, "plans", `${id}.md`);
	const mainConversation = (conversationId: unknown) => {
		const record = index[sessionOfConversation(conversationId)];
		return !!record && !record.parent && !record.deleted && record.conversationId === conversationId;
	};
	const workflowTools = [todoTool, editTasksTool, ...goalTools];
	const workflowNames = new Set(workflowTools.map((tool) => tool.name));
	const workflowAllowed = (
		conversationId: unknown,
		planning = !!index[sessionOfConversation(conversationId)]?.planMode,
	) => !planning && mainConversation(conversationId);
	const modeOf = (id: string) => index[id]?.permissionMode ?? settings.argon.permissions.defaultMode;
	const shellPath = () =>
		process.platform === "win32"
			? windowsShell(settings.pi.shellPath?.trim(), settings.argon.windowsShell)
			: settings.pi.shellPath?.trim() || undefined;
	const readOnlyShell = sandbox.support.readOnlyShell === true;
	const restricted = (sessionId: string, conversationId: unknown) =>
		modeOf(sessionId) === "read-only" ||
		index[sessionId]?.children?.some(
			(child) => child.readOnly && String(child.conversationId) === String(conversationId),
		) === true;
	const hostApproval = (call: { name: string; arguments: unknown }) =>
		process.platform === "win32" && call.name === "bash" && (!sandbox.enforces || wantsOut(call));
	const mustAsk = (sessionId: string, call: { name: string; arguments: unknown }, cwd?: string) => {
		const record = index[sessionId];
		if (hostApproval(call) && modeOf(sessionId) !== "full-access") return true;
		const root = cwd ?? record?.cwd ?? config.defaultCwd;
		// A shared command prefix saved during fallback must never authorize leaving a working sandbox.
		const sessionRules = record?.grants ?? [];
		const rules =
			sandbox.enforces && wantsOut(call)
				? sessionRules
				: [
						...settings.argon.permissions.rules,
						...(record?.folderless ? [] : settings.projectRules(root)),
						...sessionRules,
					];
		return needsApproval(call, modeOf(sessionId), root, rules, sandbox.enforces);
	};

	const localAgents = config.providerEnv.ARGONIUM_EXTERNAL_AGENTS === "off" ? [] : discoverLocalAgents();
	const allowsExternal = (id: string) =>
		!!index[id] && !index[id]?.deleted && !index[id]?.parent && !index[id]?.planMode && modeOf(id) !== "read-only";
	// Decide each launch and ACP request against the current mode, without granting persistent agent permissions.
	const externalDecision = (id: string) => {
		if (!allowsExternal(id)) return false;
		return modeOf(id) === "full-access" ? true : undefined;
	};
	const recheckExternalApprovals = () => {
		for (const [taskId, answer] of externalAnswers) {
			const item = pending.get(taskId);
			const decision = item ? externalDecision(item.sessionId) : false;
			if (decision !== undefined) answer(decision);
		}
	};
	const checkExternal = (sessionId: string, name: string, transport: ExternalTransport) => {
		const session = index[sessionId];
		if (!session || !allowsExternal(sessionId))
			throw new Error("External agents require a writable main session outside Plan Mode.");
		const local = localAgents.find((agent) => agent.name === name && agent.transport === transport);
		if (!local || !agentTypes(session.cwd).some((agent) => agent.name === name && agent.transport === transport))
			throw new Error(`External agent ${name} is unavailable or disabled.`);
		return local;
	};
	const subagents: Subagents = createSubagents({
		planning: (id) => !!index[id]?.planMode,
		agentNames: (id) => agentTypes(index[id]?.cwd, true).map((agent) => agent.name),
		checkExternal,
		async runExternal(sessionId, record, signal, activity) {
			const { transport, task } = record.external!;
			const key = approvalKey(sessionId, record);
			const agent = checkExternal(sessionId, record.agent, transport);
			const cwd = index[sessionId]!.cwd;
			const approve = (details: Record<string, unknown>) =>
				new Promise<boolean>((resolve) => {
					const decision = signal.aborted ? false : externalDecision(sessionId);
					if (decision !== undefined) return resolve(decision);
					const taskId = `external-${randomUUID()}`;
					const cancel = () => finish(false);
					const timer = setTimeout(cancel, DAY);
					function finish(allow: boolean) {
						clearTimeout(timer);
						signal.removeEventListener("abort", cancel);
						externalAnswers.delete(taskId);
						pending.delete(taskId);
						approvalsChanged(sessionId);
						resolve(allow);
					}
					externalAnswers.set(taskId, finish);
					signal.addEventListener("abort", cancel, { once: true });
					pending.set(taskId, {
						taskId,
						rawTaskId: undefined,
						sessionId,
						callId: taskId,
						subagent: key,
						createdAt: Date.now(),
						name: agent.displayName,
						unsandboxed: true,
						arguments: { workdir: cwd, program: agent.program, transport, ...details },
					});
					approvalsChanged(sessionId);
				});
			try {
				if (!(await approve({ task, resume: !!record.externalSessionId }))) throw new Error("External task declined.");
				checkExternal(sessionId, record.agent, transport);
				return await runExternal(agent, {
					cwd,
					prompt: task,
					resume: record.externalSessionId,
					track: (pid) => jobs.trackExternal(sessionId, record.id, agent.name, pid),
					signal,
					activity,
					approve,
				});
			} finally {
				for (const item of pending.values()) if (item.subagent === key) externalAnswers.get(item.taskId)?.(false);
			}
		},
		context,
		create: async (sessionId, options) => {
			const base = startingAgent((options.model as ModelChoice | undefined) ?? models.model, index[sessionId]!.cwd);
			// It does its task and reports: no questions to the user, no plans, no subagents of its own. A type that
			// names its tools is offered those and no others.
			const never: readonly { name: string }[] = [
				...workflowTools,
				askTool,
				exitPlanModeTool,
				agentTool,
				subagentResultTool,
				steerSubagentTool,
				stopSubagentTool,
			];
			const all: readonly { name: string }[] = [...(codingTools.tools ?? []), ...(Approvals.tools ?? [])];
			const hidden = all.filter(
				(tool) => never.includes(tool) || (options.tools !== undefined && !options.tools.includes(tool.name)),
			);
			if (options.forkAt) {
				// From the session's conversation as it stood before the message that holds this call: everything
				// there is complete, and what the model is sent for it is what it was sent before.
				const parent = await harness.conversation(index[sessionId]!.conversationId as never, context);
				let found = false;
				let before: DurableView["entries"][number] | undefined;
				search: for await (const page of reverseEntries(parent!, context)) {
					for (const entry of page) {
						if (found) {
							before = entry;
							break search;
						}
						found = (entry.model ?? []).some(
							(message) =>
								Array.isArray(message.content) &&
								message.content.some(
									(block: { type?: string; id?: unknown }) =>
										block.type === "toolCall" && String(block.id) === options.forkAt,
								),
						);
					}
				}
				if (before)
					return {
						conversation: (await parent!.fork(
							before.id as never,
							{ ownership: { kind: "ownerless" }, agent: { extensions: null } },
							context,
						)) as never,
						forked: true,
						...(options.worktree
							? { note: "No worktree of its own: one that inherits the conversation works where that was held." }
							: {}),
					};
			}
			let worktree: Worktree | undefined;
			let note: string | undefined;
			if (options.worktree && modeOf(sessionId) !== "read-only") {
				try {
					worktree = createWorktree(index[sessionId]!.cwd, options.worktree);
				} catch (error) {
					note = `No worktree of its own (${error instanceof Error ? error.message : String(error)}): it works in the project's folder.`;
				}
			}
			const conversation = (await harness.createConversation(
				{
					// Its own conversation: stopping the session's reply does not stop it, and it keeps nothing waiting.
					ownership: { kind: "ownerless" },
					agent: {
						...base,
						...(worktree ? { cwd: worktree.cwd } : {}),
						...(options.thinking ? { thinkingLevel: options.thinking as never } : {}),
						modelTools: { remove: hidden as never },
					},
				},
				context,
			)) as never;
			return { conversation, forked: false, ...(worktree ? { worktree } : {}), ...(note ? { note } : {}) };
		},
		settleWorktree: (worktree) => {
			const left = settleWorktree(worktree);
			if (!left.kept) return "It changed nothing in its worktree, which was removed.";
			const parts = [
				...(left.commits ? [`${left.commits} commit${left.commits === 1 ? "" : "s"}`] : []),
				...(left.uncommitted
					? [`${left.uncommitted} file${left.uncommitted === 1 ? "" : "s"} changed and not committed`]
					: []),
			];
			return `Its changes are in the worktree ${worktree.path}, on branch ${worktree.branch}${parts.length ? ` (${parts.join(", ")})` : ""}. They are not in the project's folder until merged.`;
		},
		ensureWorktree,
		conversation: async (id) => (await harness.conversation(id as never, context)) as never,
		stored: (sessionId) => index[sessionId]?.subagents ?? [],
		store: async (sessionId, list, child) => {
			const current = index[sessionId];
			if (!current) return;
			const children = current.children ?? [];
			const fresh = child && !children.some((other) => String(other.conversationId) === String(child.conversationId));
			await patchRecord(sessionId, {
				subagents: list,
				...(child && fresh
					? {
							children: [
								...children,
								{
									conversationId: child.conversationId,
									readOnly: child.readOnly,
									...(child.tools ? { tools: child.tools } : {}),
									...(child.cwd ? { cwd: child.cwd } : {}),
								},
							],
						}
					: {}),
			});
			// Its conversation can be opened like a session's, to read what it did; it is in no list.
			if (child && fresh) {
				const now = Date.now();
				await writeRecord(subagentSessionId(sessionId, child.id), {
					conversationId: child.conversationId,
					cwd: child.cwd ?? current.cwd,
					...(current.folderless && !child.cwd ? { folderless: current.folderless } : {}),
					name: child.name,
					firstMessage: child.name,
					messageCount: 1,
					createdAt: now,
					modifiedAt: now,
					parent: sessionId,
					...(current.createdBy ? { createdBy: current.createdBy } : {}),
				});
			}
		},
		sessions: () => Object.keys(index).filter((id) => !index[id]!.deleted && !index[id]!.parent),
		limit: () => {
			const wanted = settings.argon.subagents?.maxConcurrent;
			return typeof wanted === "number" && wanted >= 1 ? Math.floor(wanted) : MAX_RUNNING;
		},
		tell: async (sessionId, text, wake, requestId, subagentId, round) => {
			await tellSession(sessionId, text, wake, {
				requestId,
				data: { subagent: subagentId, round, event: "results", held: !wake },
			});
		},
		quiet: (sessionId) => index[sessionId]?.jobsQuiet === true,
		dropApprovals: (sessionId, conversationId) => {
			let dropped = false;
			for (const [taskId, item] of pending)
				if (item.subagent === String(conversationId) && pending.delete(taskId)) dropped = true;
			if (dropped) approvalsChanged(sessionId);
		},
		waitingApproval: (conversationId) => [...pending.values()].some((item) => item.subagent === String(conversationId)),
		changed: (sessionId) => {
			for (const listener of subagentListeners) listener(sessionId);
		},
		log,
	});

	const customAgents = () => settings.argon.subagents?.customize === true;
	// The rest of the subagent settings count only while custom subagents are on.
	const subagentSettings = () => (customAgents() ? (settings.argon.subagents ?? {}) : {});
	/** The types that can be started; with `all`, also those turned off in Settings (which lists them to turn on). */
	const agentTypes = (cwd: string | undefined, all = false) => {
		const off = new Set(all ? [] : (subagentSettings().disabled ?? []).map((name) => name.toLowerCase()));
		const types = discoverAgents(config.home, cwd, customAgents());
		const available = types.filter((agent) => !off.has(agent.name));
		const disabled = all ? [] : (settings.argon.subagents?.disabledExternal ?? []);
		for (const agent of localAgents)
			if (!findAgent(types, agent.name) && !disabled.includes(agent.name)) available.push(externalDefinition(agent));
		return available;
	};
	/** Start a subagent of a type, for the model's call or the user's `@type`. */
	const launch = (
		sessionId: string,
		wanted: {
			type: string | undefined;
			prompt: string;
			model: ModelChoice | undefined;
			inherit?: boolean;
			background: boolean;
			toolCallId?: string;
			startKey?: string;
			origin?: "tool" | "mention";
			description?: string;
			name?: string;
			maxTurns?: number;
			worktree?: boolean;
		},
	) => {
		const types = agentTypes(index[sessionId]!.cwd);
		const type = findAgent(types, wanted.type);
		if (!type)
			throw new Error(`No agent type ${wanted.type}. There are: ${types.map((agent) => agent.name).join(", ")}.`);
		if (type.transport) {
			if (wanted.inherit || wanted.maxTurns || wanted.worktree)
				throw new Error(
					"External agents accept a self-contained task only. Omit inherit_context, max_turns and isolation.",
				);
			return subagents.start({ ...wanted, sessionId, agent: type });
		}
		// A type's own model, when this gateway has it; otherwise the model of the session that starts it.
		// One that inherits the conversation runs on the model that conversation was held with.
		const chosen = subagentSettings();
		const inheritance = settings.argon.subagents?.inheritContext;
		const inherit =
			!!wanted.toolCallId &&
			(inheritance === "always" || (inheritance !== "never" && (wanted.inherit ?? type.inheritContext) === true));
		// The model set for the type in Settings comes before the one in its file.
		const set = chosen.models?.[type.name];
		const named = set ? `${set.provider}/${set.id}` : type.model;
		const thinking = chosen.thinking?.[type.name] ?? type.thinking;
		const [provider, ...rest] = (named ?? "").split("/");
		const own = !inherit && named && models.models.getModel(provider!, rest.join("/"));
		const model = own ? { provider: provider!, modelId: rest.join("/") } : wanted.model;
		const notes = [
			...(inherit && (named || thinking)
				? ["The type's model and thinking level were not used: it inherited the conversation."]
				: []),
			...(!inherit && named && !own ? [`The type's model ${named} is not available here.`] : []),
		];
		// Persist the ceiling with the child, including after approval, restart and subsequent rounds.
		const readOnly = type.readOnly || !!index[sessionId]?.planMode || modeOf(sessionId) === "read-only";
		return subagents.start({
			sessionId,
			prompt: wanted.prompt,
			agent: { ...type, readOnly },
			...(model ? { modelLabel: `${model.provider}/${model.modelId}` } : {}),
			...(thinking && !inherit ? { thinking } : {}),
			...(inherit ? { inheritContext: true } : {}),
			...(notes.length ? { notes } : {}),
			...(wanted.description ? { description: wanted.description } : {}),
			...(wanted.name ? { name: wanted.name } : {}),
			...(wanted.toolCallId ? { toolCallId: wanted.toolCallId } : {}),
			...(wanted.startKey ? { startKey: wanted.startKey } : {}),
			...(wanted.origin ? { origin: wanted.origin } : {}),
			...(wanted.maxTurns ? { maxTurns: wanted.maxTurns } : {}),
			// Only one that may change files has use for a worktree.
			...((wanted.worktree || type.isolation === "worktree") && !readOnly ? { worktree: true } : {}),
			background: wanted.background,
			model,
		});
	};

	const textResult = (text: string, isError = false) => ({
		...(isError ? { isError: true } : {}),
		output: [{ type: "text" as const, text }],
	});
	const startAgent = defineTool({
		name: SUBAGENT,
		callers: ["model"],
		// Run again after a restart, the call finds the subagent it started.
		replay: "safe",
		description: agentToolDescription(),
		parameters: obj({
			prompt: str({ minLength: 1, description: "Self-contained task." }),
			description: opt(str({ description: "3-5 words for the user." })),
			subagent_type: opt(str({ description: "From <agent-types>; default general-purpose." })),
			name: opt(str({ description: "Short handle, e.g. auth-tests." })),
			run_in_background: opt(bool({ description: "Default true; false waits inline." })),
			inherit_context: opt(
				bool({ description: "Request a copy of this chat on your model if prior context is essential." }),
			),
			isolation: opt(oneOf(["worktree"], { description: "Use a separate Git worktree." })),
			max_turns: opt(num({ minimum: 1, description: "Turns before wrap-up (default 60)." })),
		}),
		async execute(args, api, ctx) {
			const sessionId = sessionOfConversation(api.conversationId);
			if (!index[sessionId]) throw new Error("This conversation belongs to no session.");
			const parent = (await api.agent(ctx)) as { model?: ModelChoice };
			let record: StoredSubagent;
			try {
				record = await launch(sessionId, {
					type: args.subagent_type,
					prompt: args.prompt,
					model: parent.model,
					inherit: args.inherit_context,
					toolCallId: api.callId,
					background: args.run_in_background !== false,
					...(args.description ? { description: args.description } : {}),
					...(args.name ? { name: args.name } : {}),
					...(args.max_turns ? { maxTurns: args.max_turns } : {}),
					...(args.isolation === "worktree" ? { worktree: true } : {}),
				});
			} catch (error) {
				return textResult(error instanceof Error ? error.message : String(error), true);
			}
			// What the model should know at once: above all a worktree that was asked for and could not be made.
			const said = (record.notes ?? []).map((note) => `\n${note}`).join("");
			const started = async (now: StoredSubagent) => {
				await trackGoalWork(api, { kind: "agent", id: now.id, round: now.round }, ctx);
				return textResult(
					`Started ${now.handle} (id ${now.id}) in the background. You will be told when it finishes: do not poll or sleep, and never guess its result.${said}`,
				);
			};
			// The record, not the argument: the user may have moved it to the background before a restart.
			if (record.mode === "background") return started(record);
			await subagents.settled(sessionId, record.id, "foreground", ctx.abortSignal);
			const now = subagents.find(sessionId, record.id) ?? record;
			if (!ctx.abortSignal?.aborted && now.status === "running" && now.mode === "background") return started(now);
			if (ctx.abortSignal?.aborted) {
				// The user stopped the reply that was waiting on it: it goes too.
				await subagents.stop(sessionId, record.id, "model");
				await subagents.settled(sessionId, record.id);
			}
			const ended = subagents.find(sessionId, record.id) ?? record;
			return textResult(describeSubagent(ended), ended.status !== "completed");
		},
	});
	const agentTool = withGuidelines(
		startAgent,
		"Use Agent for broad investigations, substantial independent subtasks or explicit delegation requests. Handle known-path reads, targeted searches and small fixes directly.",
		"Launch independent agents together. Set run_in_background: false only if blocked on the result.",
	);
	const subagentResultTool = defineTool({
		name: SUBAGENT_RESULT,
		callers: ["model"],
		description:
			"Read status and full report if the notice was truncated. Use wait: true only when blocked; never poll.",
		parameters: obj({ agent_id: str({ minLength: 1, description: "Its id or name." }), wait: opt(bool()) }),
		async execute(args, api, ctx) {
			const sessionId = sessionOfConversation(api.conversationId);
			const record = subagents.find(sessionId, args.agent_id);
			if (!record) return textResult(`No subagent ${args.agent_id} in this session.`, true);
			if (args.wait && record.status === "running") {
				await subagents.settled(sessionId, record.id, "output", ctx.abortSignal);
			}
			return textResult(describeSubagent(subagents.find(sessionId, record.id) ?? record));
		},
	});
	const steerSubagentTool = defineTool({
		name: STEER_SUBAGENT,
		callers: ["model"],
		description:
			"Redirect after the current tool call, or resume a finished agent in the same conversation. Completion is reported automatically.",
		parameters: obj({
			agent_id: str({ minLength: 1, description: "Its id or name." }),
			message: str({ minLength: 1 }),
		}),
		async execute(args, api, ctx) {
			const sessionId = sessionOfConversation(api.conversationId);
			try {
				const how = await subagents.steer(sessionId, args.agent_id, args.message, api.callId);
				const resumed = how === "resumed" && subagents.find(sessionId, args.agent_id);
				if (resumed) await trackGoalWork(api, { kind: "agent", id: resumed.id, round: resumed.round }, ctx);
				return textResult(
					how === "steered"
						? "Sent. It reads the message after its current tool call."
						: "It has started again with your message, in the background. You will be told when it finishes.",
				);
			} catch (error) {
				return textResult(error instanceof Error ? error.message : String(error), true);
			}
		},
	});
	const stopSubagentTool = defineTool({
		name: STOP_SUBAGENT,
		callers: ["model"],
		description: "Stop a running agent without undoing changes.",
		parameters: obj({ agent_id: str({ minLength: 1, description: "Its id or name." }) }),
		async execute(args, api) {
			const sessionId = sessionOfConversation(api.conversationId);
			const record = subagents.find(sessionId, args.agent_id);
			if (!record) return textResult(`No subagent ${args.agent_id} in this session.`, true);
			if ((await subagents.stop(sessionId, record.id, "model")) === 0)
				return textResult(`${record.handle} had already ended (${record.status}).`);
			await subagents.settled(sessionId, record.id);
			return textResult(`Stopped ${record.handle}.`);
		},
	});

	async function applySelection(id: Conversation["id"], answered = false) {
		await harness.commit(async (tx) => {
			const selection = await tx.doc(Selection, id);
			if (!selection.next || (!answered && (await tx.doc(LiveDoc, id)).run)) return;
			Object.assign(await tx.doc(AgentDoc, id), selection.next);
			delete selection.next;
		}, context);
	}
	// Ordinary writable forks share the parent prefix for caching. Never share it for research,
	// even after the parent approves a plan. Execution permissions are always checked as the child.
	const sharesParentPrompt = (conversationId: unknown) => {
		const child = childOf(conversationId);
		return child?.inheritContext && !child.readOnly && !index[sessionOfConversation(conversationId)]?.planMode;
	};
	const currentPhase = (conversationId: unknown, state?: Workflow): WorkflowPhase => {
		if (index[sessionOfConversation(conversationId)]?.planMode) return "plan";
		if (!mainConversation(conversationId) || !state?.run) return "ordinary";
		if (state.run.reporting) return "report";
		return state.goal?.status === "active" ? "goal" : "ordinary";
	};
	const toolView = (conversationId: unknown, model: ModelChoice | undefined, phase: WorkflowPhase) => {
		const id = sessionOfConversation(conversationId);
		const child = index[id]?.children?.find((c) => String(c.conversationId) === String(conversationId));
		const limited = restricted(id, conversationId);
		const planning = phase === "plan";
		const main = mainConversation(conversationId);
		const goal = main && phase === "goal";
		const shared = child && sharesParentPrompt(conversationId);
		const writable = planning ? main : !limited;
		const powershell = process.platform === "win32" && settings.argon.windowsShellResolved === "powershell";
		const behavior = resolveHarness(model);
		const visible = ({ name }: { name: string }) => {
			if (phase === "report") return false;
			if (child?.tools && name !== CODEMODE_TOOL_NAME && !child.tools.includes(name)) return false;
			if (goalTools.some((tool) => tool.name === name)) return goal;
			if (workflowNames.has(name)) return !planning && (main || !!shared);
			if (name === EXIT_PLAN_MODE) return main && planning;
			if (!main && !shared && (name === ASK || SUBAGENT_TOOLS.has(name))) return false;
			if (isMcp(name)) return main && !limited && !planning;
			if (serviceTools.includes(name) && (limited || (planning && name === "codex_imagegen"))) return false;
			if (changesFiles(name)) return writable && offersEditor(behavior, name);
			if (limited || planning) {
				if (name === "bash") return readOnlyShell;
				if (name === JOB_INPUT) return false;
			}
			return true;
		};
		const describe = <T extends Tool>(tool: T): T => {
			if (tool.name !== "bash") return tool;
			const properties = { ...(tool.parameters as { properties?: Record<string, unknown> }).properties };
			if (!goal) delete properties.goal_wait;
			if (!main || goal) delete properties.wake_on_completion;
			const parameters = { ...tool.parameters, properties };
			if (!limited && !planning)
				return powershell
					? {
							...tool,
							parameters,
							description: tool.description.replace("Run a bash command", "Run a Windows PowerShell command"),
						}
					: { ...tool, parameters };
			delete properties.unsandboxed;
			delete properties.justification;
			return {
				...tool,
				description: powershell
					? "Run a read-only Windows PowerShell command without network access."
					: "Run a read-only Bash command without network access.",
				parameters,
			};
		};
		return { limited, visible, describe };
	};
	const scriptAgent = (conversationId: unknown, agent: Agent, phase: WorkflowPhase): Agent => {
		const { visible, describe } = toolView(conversationId, agent.model, phase);
		return { ...agent, callable: agent.callable.filter(visible).map(describe).map(scriptDeclaration) };
	};
	// Requests, compaction and the context panel share this projection, never the delivery hooks.
	const projectRequest = async (
		conversationId: Conversation["id"],
		current: ModelChoice | undefined,
		messages: readonly Message[],
	) => {
		const views = {
			ordinary: toolView(conversationId, current, "ordinary"),
			plan: toolView(conversationId, current, "plan"),
			goal: toolView(conversationId, current, "goal"),
		};
		const search = !views.ordinary.limited && (await services.route("search", current));
		const image = !views.ordinary.limited && (await services.route("image"));
		const replay = workflowToolReplay((tools, phase) => {
			if (phase === "report") return [];
			const { visible, describe } = views[phase];
			return tools
				.filter((tool) => {
					if (!visible(tool)) return false;
					if (tool.name === "web_search") return !!search;
					if (tool.name === "url_context") return !!search && search.fetch;
					if (tool.name === "codex_imagegen") return phase !== "plan" && !!image;
					return true;
				})
				.map(describe);
		}, !!childOf(conversationId) && !sharesParentPrompt(conversationId));
		return { messages: messages.map((message) => (message.role === "system" ? replay(message) : message)) };
	};
	const prepareRequest: GenerationHooks["beforeRequest"] = async ({ messages }, api, ctx) => {
		const current = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
		return projectRequest(api.conversationId, current, messages);
	};
	const modelSelection = defineExtension({
		name: "argonium-model-selection",
		sections: [
			section("skills", ({ conversationId }) => {
				const id = sessionOfConversation(conversationId);
				const record = index[id];
				if (!record || record.deleted || record.parent) return;
				return resources.skills.prompt(resources.state(id).skills);
			}),
			section("tool-rules", async ({ conversationId, agent, read }, ctx) => {
				const phase = currentPhase(conversationId, await read.snapshot(WorkflowDoc, conversationId, ctx));
				return toolRules(agent.tools.filter(toolView(conversationId, agent.model, phase).visible));
			}),
			section("rules", (input) => renderPrompt(input).rules),
			section("addendum", (input) => renderPrompt(input).addendum),
		],
		hooks: [
			// Code Mode can call registered tools even when absent from the request.
			hook(ToolTask, {
				beforeTool: async (call, api, ctx) => {
					if (!changesFiles(call.name)) return;
					const active = (await api.snapshot(AgentDoc, api.conversationId, ctx))?.model;
					if (!offersEditor(resolveHarness(active), call.name))
						return { block: "This editing tool is not available for the active model." };
				},
			}),
			hook(GenerationTask, {
				async beforeRequest(request, api, ctx) {
					// A queued steer can still become a new run (stop-and-send, final boundary).
					// Record the handoff only once Durable has placed it in the original run.
					if (
						mainConversation(api.conversationId) &&
						request.messages.findLast((m) => m.role !== "system")?.role === "user"
					) {
						const conversationId = api.conversationId;
						const live = await api.snapshot(LiveDoc, conversationId, ctx);
						if (live?.run && live.run.inputs.length > 1)
							await harness.commit((tx) => carryTasks(tx, conversationId, api.taskId), ctx);
					}
					// A passive report becomes delivered when the original goal actually takes its next request.
					// Do not consume a later round of the same agent, or a report arriving after pause.
					const id = sessionOfConversation(api.conversationId);
					if (mainConversation(api.conversationId) && index[id]?.subagents?.some((s) => s.delivery === "held")) {
						const run = (await api.snapshot(WorkflowDoc, api.conversationId, ctx))?.run;
						const received = run?.received;
						if (received && !run.stopping)
							await subagents.takeHeld(id, (s) =>
								received.some((work) => work.kind === "agent" && work.id === s.id && work.round === s.round),
							);
					}
					return prepareRequest(request, api, ctx);
				},
				afterRun: async (_run, api) => {
					// Search appends definitions to the branch, even across compaction. Bound carry-over between turns.
					const agent = await harness.snapshot(AgentDoc, api.conversationId, context);
					const filter = agent?.modelTools;
					if (filter && !Array.isArray(filter) && filter.add?.some(isMcp)) {
						await harness.commit(async (tx) => {
							const current = (await tx.doc(AgentDoc, api.conversationId)).modelTools;
							if (!current || Array.isArray(current) || !current.add) return;
							const recent = current.add.filter(isMcp).slice(-6);
							current.add = current.add.filter((name) => !isMcp(name) || recent.includes(name));
						}, context);
					}
					// Commit before queued follow-ups can start.
					if ((await harness.snapshot(Selection, api.conversationId, context))?.next)
						await applySelection(api.conversationId, true);
					return undefined;
				},
			}),
		],
	});
	const Approvals = defineExtension({
		name: "argonium-approvals",
		hooks: [
			hook(ToolTask, {
				// A durable gate: the call parks before it runs and holds no process. Reopening the Harness reruns
				// parked gates, which is what rebuilds `pending` after a restart.
				beforeTool: async (requested, api, ctx) => {
					let call = requested;
					const key = call.id;
					const taskId = String(api.taskId);
					const sessionId = sessionOfConversation(api.conversationId);
					const cwd = cwdOf(api.conversationId);
					if (index[sessionId]?.conversationId === api.conversationId) {
						const run = (await api.snapshot(WorkflowDoc, api.conversationId, ctx))?.run;
						if (run?.reporting || run?.stopping)
							return { block: "Goal execution has ended. Report the outcome without tools." };
					}
					if (workflowNames.has(call.name))
						return workflowAllowed(api.conversationId) && !call.parent
							? undefined
							: { block: "Workflow tools require a direct main conversation call outside Plan Mode." };
					const state = await api.readSignal(Approval, key, ctx);
					const settle = () => {
						if (pending.delete(taskId)) approvalsChanged(sessionId);
					};
					const child = index[sessionId]?.children?.find(
						(candidate) => String(candidate.conversationId) === String(api.conversationId),
					);
					if (isMcp(call.name)) {
						if (
							child ||
							!allowsExternal(sessionId) ||
							String(index[sessionId]?.conversationId) !== String(api.conversationId)
						) {
							settle();
							return { block: "MCP requires a writable main session outside Plan Mode." };
						}
						// Discovery only reaches configured, trusted servers. Actual tools (also from Code Mode) ask below.
						if (call.name === "tool_search") return;
					}
					if (child) {
						// A subagent does its task and reports: it neither asks the user nor starts subagents of its own.
						if (call.name === ASK || call.name === EXIT_PLAN_MODE || SUBAGENT_TOOLS.has(call.name))
							return { block: `Subagents cannot call ${call.name}.` };
						// Its type's tools, whoever calls: a script it writes gets no more than it does.
						if (child.tools && !child.tools.includes(call.name) && call.name !== CODEMODE_TOOL_NAME)
							return { block: `This subagent's type does not have the tool ${call.name}.` };
						if ((child.readOnly || index[sessionId]?.planMode) && planModeVerdict(call, cwd, "") !== undefined) {
							settle();
							return {
								block: "This subagent only reads: it cannot change files or run commands that change anything.",
							};
						}
					}
					const park = async (what: Partial<PendingApproval>) => {
						const until = await api.memo(`argonium.approval.until.${key}`, api.now() + DAY, ctx);
						const createdAt = await api.memo(`argonium.approval.asked.${key}`, api.now(), ctx);
						pending.set(taskId, {
							rawTaskId: api.taskId,
							sessionId,
							taskId,
							callId: key,
							name: call.name,
							arguments: call.arguments,
							createdAt,
							...(child ? { subagent: String(api.conversationId) } : {}),
							...what,
						});
						approvalsChanged(sessionId);
						return { sleep: { signals: [Approval.key(key)], until } };
					};

					// Questions: any answer lets the call through, and `afterTool` writes the result from it.
					if (call.name === ASK || call.name === EXIT_PLAN_MODE) {
						if (state !== undefined) {
							settle();
							return undefined;
						}
						if (call.name === ASK) {
							try {
								return park({ ask: askPrompts(call.arguments) });
							} catch (error) {
								return { block: error instanceof Error ? error.message : String(error) };
							}
						}
						if (!index[sessionId]?.planMode) return { block: "Not in Plan Mode." };
						const planPath = planPathOf(sessionId);
						// A replay must restore the proposal that was submitted, even if the file changed while offline.
						const plan = await api.memo(`argonium.plan.${key}`, readPlan(planPath) ?? "", ctx);
						if (!plan.trim()) return { block: `Write a plan to ${planPath} before calling exit_plan_mode.` };
						const title = (call.arguments as { title?: unknown }).title;
						return park({ plan: { plan, planPath, ...(typeof title === "string" && title ? { title } : {}) } });
					}

					// Starting a subagent changes nothing by itself; what it does is asked about call by call. A script likewise:
					// each call it makes comes through here on its own.
					if (SUBAGENT_TOOLS.has(call.name) || call.name === CODEMODE_TOOL_NAME) return undefined;

					if (state !== undefined) {
						settle();
						if (state.kind === "expired") return { block: "No approval within a day." };
						if (!state.value.allow) return { block: "The user declined this tool call." };
					}

					if (call.name === "read" || call.name === "edit") {
						try {
							const raw = call.arguments.path;
							if (typeof raw !== "string") throw new Error("Expected a file path.");
							const path = existingFileSpelling(cwd, raw);
							if (path !== raw) call = { ...call, arguments: { ...call.arguments, path } };
						} catch (error) {
							settle();
							return { block: String(error) };
						}
					}
					let planFile = false;
					if (index[sessionId]?.planMode) {
						const verdict = planModeVerdict(
							call,
							cwd,
							mainConversation(api.conversationId) ? planPathOf(sessionId) : "",
						);
						if (verdict === "plan-file") {
							if (state !== undefined) {
								settle();
								return { block: "The permission mode changed. Retry this plan operation." };
							}
							planFile = true;
						} else if (verdict !== undefined) {
							settle();
							return { block: verdict };
						}
					}

					// A tool can still arrive from a script, a previous request or a persisted approval.
					// Enforce the current ceiling independently of the model's tool list and remembered grants.
					const limited = restricted(sessionId, api.conversationId);
					if (serviceTools.includes(call.name)) {
						const image = call.name === "codex_imagegen";
						if (
							limited ||
							(image && index[sessionId]?.planMode) ||
							!services.configFor(image ? "image" : "search").enabled
						) {
							settle();
							return { block: "This AI service is disabled or unavailable in this mode." };
						}
					}
					if ((limited || index[sessionId]?.planMode) && call.name === "bash" && (!readOnlyShell || wantsOut(call))) {
						settle();
						return { block: "Read-only commands require an isolated sandbox and cannot run outside it." };
					}

					if (call.name === JOB_INPUT) {
						const job = jobs.get((call.arguments as { job_id: string }).job_id);
						if (
							modeOf(sessionId) === "read-only" ||
							!job?.tty ||
							job.sessionId !== sessionId ||
							job.owner !== String(api.conversationId) ||
							job.end ||
							!job.background
						) {
							settle();
							return { block: "Input requires your own running background PTY in a writable session." };
						}
					}

					// File tools run in the gateway. Authorize the entire operation before reading previews.
					const ask = !planFile && state === undefined && mustAsk(sessionId, call, cwd);
					let files: PendingApproval["files"];
					let diffs: FileDiff[] | undefined;
					try {
						const operation = fileOperation(call, cwd);
						if (operation && !planFile) {
							const denial = fileDenial(
								operation,
								policyFor({
									mode: limited || index[sessionId]?.planMode ? "read-only" : modeOf(sessionId),
									cwd,
									home: config.home,
								}),
							);
							if (denial && !(operation.kind === "read" && resources.canReadSkill(sessionId, operation.paths[0]!))) {
								settle();
								return { block: denial };
							}
						}
						if (operation?.kind === "change" && (ask || state !== undefined || call.name === PATCH)) {
							files = operation.paths.map((path) => {
								const version = approvalFileVersion(path);
								if (!version) throw new Error("Invalid or unavailable file target.");
								return { path, version };
							});
							// Keep the original edit/write memo for approvals parked before the upgrade.
							const versions = files.map((file) => file.version);
							const expected =
								call.name === PATCH
									? await api.memo(FILE_VERSIONS, versions, ctx)
									: [await api.memo(`argonium.approval.file.${key}`, versions[0]!, ctx)];
							if (
								expected.length !== files.length ||
								files.some(({ path, version }, i) => expected[i] !== version || approvalFileVersion(path) !== version)
							)
								throw new Error("The target file changed or is unavailable. Read it again before retrying.");
						}
						if (call.name === PATCH) {
							if (ask) diffs = patchDiffs(planPatch(call.arguments, cwd));
						} else if (!planFile) diffs = previews.take(key, call, cwd);
					} catch (error) {
						settle();
						return { block: String(error) };
					}
					if (!ask) {
						settle();
						return call === requested ? undefined : { arguments: copyJson(call.arguments) as JsonObject };
					}
					const out = hostApproval(call) || (sandbox.enforces && wantsOut(call));
					const why = (call.arguments as { justification?: unknown } | undefined)?.justification;
					return park({
						suggestedRule: hostApproval(call) || cwd !== index[sessionId]?.cwd ? undefined : suggestRule(call),
						...(files && { files }),
						...(diffs ? { diffs } : {}),
						...(out ? { unsandboxed: true } : {}),
						...(out && typeof why === "string" && why.trim() ? { justification: why.trim() } : {}),
					});
				},
				afterTool: async (call, result, api, ctx) => {
					if (call.name === "edit" && !result.isError && /\/c\d+$/.test(call.id)) {
						const path = (call.arguments as { path?: unknown })?.path;
						const diff = (result.details as { diff?: unknown } | undefined)?.diff;
						if (typeof path === "string" && typeof diff === "string") previews.storeNested(call.id, [{ path, diff }]);
					}
					if (call.name === PATCH && !result.isError && /\/c\d+$/.test(call.id)) {
						const diffs = (result.details as { diffs?: FileDiff[] })?.diffs;
						if (diffs) previews.storeNested(call.id, diffs);
					}
					if ((call.name !== ASK && call.name !== EXIT_PLAN_MODE) || result.isError) return result;
					const state = await api.readSignal(Approval, call.id, ctx);
					const response =
						state?.kind === "expired" ? undefined : (state?.value.response as InteractionResponse | undefined);
					if (call.name === EXIT_PLAN_MODE) {
						const answer = response && "plan" in response ? response : undefined;
						return {
							...result,
							output: [{ type: "text", text: planResult(answer) }],
							details: {
								planDecision: answer?.plan ?? "revise",
								...(answer?.feedback ? { feedback: answer.feedback } : {}),
							} as never,
						};
					}
					const prompts = askPrompts(call.arguments);
					const answers = response && "answers" in response ? response.answers : undefined;
					return {
						...result,
						output: [{ type: "text", text: askResult(prompts, answers) }],
						details: (answers ? { prompts, answers } : { prompts, cancelled: true }) as never,
					};
				},
			}),
		],
		sections: [
			section("task_updates", async ({ conversationId, read }, ctx) => {
				if (!workflowAllowed(conversationId)) return;
				const state = await read.snapshot(WorkflowDoc, conversationId, ctx);
				if (state?.run?.reporting) return;
				const todo = state?.todo;
				if (!todo?.items.length) return;
				const edited = todo.userEdited
					? `The user edited the shared task list (revision ${todo.actionRevision}). Read edit_tasks before continuing related work. An edit does not authorize new work.`
					: "";
				if (todoProgress(todo.items).finished) return edited || undefined;
				const live = await read.snapshot(LiveDoc, conversationId, ctx);
				if (live?.run && todo.runId === String(live.run.inputs[0]))
					return (
						edited ||
						(todo.callId?.startsWith("resume:")
							? "Continuing interrupted work. Read edit_tasks({}) for the existing checklist before proceeding."
							: undefined)
					);
				return `${edited} An unfinished checklist exists. Only when continuing that work, use edit_tasks({resume:true}) or edit it directly. Ignore it for unrelated requests. It grants no authorization.`.trim();
			}),
			section("plan_mode", (input) => {
				if (!mainConversation(input.conversationId)) return;
				const sessionId = sessionOfConversation(input.conversationId);
				return index[sessionId]?.planMode ? planInstructions(planPathOf(sessionId)) : undefined;
			}),
		],
		tools: [
			...workflowTools,
			askTool,
			exitPlanModeTool,
			agentTool,
			subagentResultTool,
			steerSubagentTool,
			stopSubagentTool,
		],
	});

	const registry = createRegistry();
	const resources = new Resources(config.home, settings, registry, (id) => index[id], allowsExternal);
	const promptExtension = createPromptExtension(
		config.home,
		(id) => !!index[sessionOfConversation(id)]?.folderless,
		renderPrompt,
	);
	registry.install(promptExtension);
	const codingTools = defineExtension({
		name: "coding-tools",
		tools: [
			exactFileTool(createReadTool()),
			...createServiceTools(services),
			...(readOnlyShell
				? []
				: inspectionTools((conversationId) =>
						policyFor({ mode: "read-only", cwd: cwdOf(conversationId), home: config.home }),
					)),
			withGuidelines(createWriteTool(), "Use write to create files."),
			withGuidelines(exactFileTool(edits.tool(cwdOf)), "Prefer edit for changing existing files."),
			withGuidelines(
				createPatchTool(cwdOf, edits),
				"Use apply_patch for manual file changes. Read the current file again if the context does not match.",
			),
			// Every command is a job (exec/): one that outlives its wait goes on in the background.
			...createShellTools({
				jobs,
				session: (conversationId) => {
					const sessionId = sessionOfConversation(conversationId);
					const cwd = cwdOf(conversationId);
					const planning = !!index[sessionId]?.planMode;
					return {
						sessionId,
						branch: index[sessionId]?.conversationId,
						quiet: index[sessionId]?.jobsQuiet,
						cwd,
						planning,
						policy: policyFor({
							mode: planning || restricted(sessionId, conversationId) ? "read-only" : modeOf(sessionId),
							cwd,
							home: config.home,
						}),
					};
				},
				// Read per command, so a change in Settings applies to the next one.
				sandboxed: () => sandbox.enforces,
				shellPath,
				commandPrefix: () => settings.pi.shellCommandPrefix,
			}),
		],
	});
	registry.install(codingTools);
	registry.install(Approvals);
	const postingJobs = new Set<string>();
	const goals = goalExtension(mainConversation, (conversationId, work) => {
		const id = sessionOfConversation(conversationId);
		if (work.kind === "agent") {
			const agent = subagents.find(id, work.id);
			return agent?.round === work.round && (agent.status === "running" || subagents.reporting(id, work.id));
		}
		const job = jobs.get(work.id);
		return (
			job?.sessionId === id &&
			job.owner === String(conversationId) &&
			job.completion === "notify" &&
			(!job.end || postingJobs.has(job.id))
		);
	});
	registry.install(goals);
	registry.install(modelSelection);
	const remoteCompaction = codexCompact((): Harness => harness, prepareRequest, models.models);
	registry.install(remoteCompaction);
	// What a subagent is told about being one, and what the others are told they can start.
	const childOf = (conversationId: unknown) => {
		const key = String(conversationId);
		for (const record of Object.values(index))
			for (const subagent of record.subagents ?? [])
				if (!subagent.external && String(subagent.conversationId) === key) return subagent;
		return undefined;
	};
	const subagentsExtension = defineExtension({
		name: "subagents",
		sections: [
			// Ordinary forks receive the role with their task; research needs a durable restriction.
			section("subagent", (input) => {
				const child = childOf(input.conversationId);
				return child && !sharesParentPrompt(input.conversationId) ? subagentPrompt(child) : undefined;
			}),
			section("research", ({ conversationId }) => {
				if (childOf(conversationId) && index[sessionOfConversation(conversationId)]?.planMode)
					return "Read-only research. Report findings to the parent; change nothing.";
			}),
			section("agent-types", (input) => {
				const child = childOf(input.conversationId);
				if (child && !sharesParentPrompt(input.conversationId)) return undefined;
				const id = sessionOfConversation(input.conversationId);
				return agentTypes(index[id]?.cwd)
					.filter((agent) => !agent.transport || (!index[id]?.planMode && modeOf(id) !== "read-only"))
					.map((agent) => `- ${agent.name}: ${agent.description}`)
					.join("\n");
			}),
		],
	});
	registry.install(subagentsExtension);

	// Scripts that call the tools above (docs/harness-execution-design.md). They have no authority of their own: a
	// script is JavaScript in a QuickJS VM with no files, network or processes, and every tool call it makes is a call
	// like any other, through the gate above and, for commands, the sandbox. Off unless turned on in Settings; a change
	// applies to the next request.
	const scriptVm = new CodemodeSandbox({ memoryLimitBytes: 256 * 1024 * 1024 });
	const baseCodemode = createCodemodeExtension({ sandbox: scriptVm, models: false });
	const scriptTool = baseCodemode.tools?.find((tool) => tool.name === CODEMODE_TOOL_NAME);
	if (!scriptTool) throw new Error("Missing CodeMode tool registration");
	const scriptOnly = () => settings.argon.codemode === "only";
	const codemode = defineExtension({
		...baseCodemode,
		wraps: [
			...scriptModeWraps(codingTools.tools ?? [], scriptOnly),
			wrapSection("codemode", (original) => {
				const only = scriptOnly();
				return {
					...original,
					async render(input, ctx) {
						const state = await input.read.snapshot(WorkflowDoc, input.conversationId, ctx);
						const phase = currentPhase(input.conversationId, state);
						if (phase === "report") return;
						const agent = scriptAgent(input.conversationId, input.agent, phase);
						return only ? scriptOnlySection(agent) : original.render({ ...input, agent }, ctx);
					},
				};
			}),
			// Keep api(), ALL_TOOLS and the script VM's callable list in sync with the prompt.
			wrapTool(scriptTool, (tool) => ({
				...tool,
				execute: (args, api, ctx) =>
					tool.execute(
						args,
						{
							...api,
							agent: async (context) => {
								const state = await api.snapshot(WorkflowDoc, api.conversationId, context);
								return scriptAgent(
									api.conversationId,
									await api.agent(context),
									currentPhase(api.conversationId, state),
								);
							},
						},
						ctx,
					),
			})),
		],
	});
	let installed = false;
	const syncCodemode = () => {
		const wanted = settings.argon.codemode === true || scriptOnly();
		if (wanted && !installed) registry.install(codemode);
		if (!wanted && installed) registry.uninstall(codemode);
		installed = wanted;
	};
	syncCodemode();
	const updateSettings = settings.update.bind(settings);
	settings.update = (change) => {
		updateSettings(change);
		syncCodemode();
	};

	const harness = await Harness.open(
		await openNodeSqliteStorage(join(storage, "argonium.sqlite")),
		{
			models: models.models,
			registry,
			env: ({ cwd }) =>
				new NodeExecutionEnv({ cwd: cwd ?? config.defaultCwd, shellPath: settings.pi.shellPath?.trim() || undefined }),
			// Read at every use: a setting changed in a client applies from the next request.
			settings: () => ({
				// Every conversation's extensions; a subagent's adds its rules to these.
				extensions: [
					promptExtension,
					codingTools,
					modelSelection,
					remoteCompaction,
					Approvals,
					goals,
					subagentsExtension,
					...(installed ? [codemode] : []),
				],
				steeringMode: settings.pi.steeringMode,
				followUpMode: settings.pi.followUpMode,
				compaction: { ...compactionTokens, enabled: settings.pi.compaction },
				retry: { enabled: settings.pi.retry },
			}),
		},
		context,
	);
	// Validate the Durable index before aborting tasks, replaying jobs or changing any session.
	let databaseId: string | undefined;
	try {
		const stored = await harness.snapshot(SessionIndex, context);
		index = structuredClone(stored?.sessions ?? {}) as unknown as Record<string, SessionRecord>;
		const owner = stored?.worker;
		if (owner && owner.slot !== (slot ?? 0)) throw new Error("Worker database belongs to another slot");
		if (config.shard) {
			const prefix = slot ? `w${slot}-c` : "c";
			if (Object.keys(index).some((id) => !id.startsWith(prefix)))
				throw new Error(`Session index does not belong to worker ${slot}`);
			if (config.shard.databaseId && config.shard.databaseId !== owner?.id)
				throw new Error(`Unexpected database for worker ${slot}. Restore the matching database and pool.json.`);
			const identity = owner ?? { slot: config.shard.slot, id: randomUUID() };
			if (!owner)
				await harness.commit(async (tx) => {
					(await tx.doc(SessionIndex)).worker = identity;
				}, context);
			databaseId = identity.id;
		}
	} catch (error) {
		jobs.dispose();
		predictions.close();
		await harness.close(context).finally(() => models.magpie?.close());
		throw error;
	}
	const lostJobs = await jobs.reconcile();
	const resumeIds = new Set(lostJobs.map((job) => job.sessionId));
	const backfill = new Map<string, NonNullable<SessionRecord["result"]>>();
	for (const [id, record] of Object.entries(index)) rememberOwner(id, record);
	// Pi's scheduler resumes independently of our display watches. Check the durable documents, not
	// the last UI status: a crash can fall between admitting work and updating the session index.
	for (const [id, record] of Object.entries(index)) {
		if (record.deleted || record.parent) continue;
		// Mark interrupted autonomous work before the scheduler starts. Ordinary approvals still recover.
		const branch = record.conversationId as Conversation["id"];
		const workflow = await harness.snapshot(WorkflowDoc, branch, context);
		const live = await harness.snapshot(LiveDoc, branch, context);
		if (workflow?.run) {
			if (live?.run?.inputs.includes(workflow.run.submission)) await harness.abortTask(live.run.taskId, context);
			await harness.commit(async (tx) => {
				const state = await tx.doc(WorkflowDoc, branch);
				// Include already committed requests, not time the gateway was offline.
				if (state.run) charge(state, await tx.doc(UsageDoc, branch), state.run.since);
				restoreWorkflow(state);
			}, context);
		}
		if (
			live?.run ||
			live?.compactions?.length ||
			workflow?.run ||
			record.result === "running" ||
			record.subagents?.some((s) => s.status === "running") ||
			(await harness.snapshot(InboxDoc, branch, context))?.items.length ||
			(await harness.snapshot(Selection, branch, context))?.next
		)
			resumeIds.add(id);
		if (record.result === undefined) {
			const agent = await harness.snapshot(AgentDoc, branch, context);
			if (!agent?.extensions)
				await harness.commit(async (tx) => {
					(await tx.doc(AgentDoc, branch)).extensions = { add: [resourceExtension(id)] };
				}, context);
		}
		// Upgrade an existing index without mounting every old transcript. A prompt alone isn't
		// evidence of completion; ambiguous tails and interrupted index writes get a full projection.
		if (!resumeIds.has(id) && record.messageCount) {
			let result: SessionRecord["result"] = live?.runFailure && unansweredResult(live.runFailure.reason);
			if (!result && record.result === undefined) {
				const chat = await harness.conversation(branch, context);
				const tail = (await chat?.entries({}, 1, undefined, context))?.items[0];
				if (tail?.kind === "pi.assistant" && tail.model?.length) result = "completed";
			}
			if (result && record.result !== result) {
				record.result = result;
				backfill.set(id, result);
			}
		}
		if (
			(record.messageCount && !record.result) ||
			(!record.messageCount && record.lastPromptAt) ||
			(!live?.runFailure && (record.result === "error" || record.result === "stopped"))
		)
			resumeIds.add(id);
		if (resumeIds.has(id)) resources.sync(id);
	}
	if (backfill.size)
		await harness.commit(async (tx) => {
			const { sessions } = await tx.doc(SessionIndex);
			for (const [id, result] of backfill) sessions[id]!.result = result;
		}, context);

	// A simultaneous title, permission or branch update must not restore a stale subagent list.
	const serializeRecord = perParent();
	const sharingListeners = new Set<(sessionId: string, shared: boolean) => void>();
	const writeRecord = async (id: string, record: SessionRecord) => {
		const previous = index[id];
		const bind = !record.parent && previous?.conversationId !== record.conversationId;
		if (bind && previous) {
			delete record.result;
			delete record.historyHead;
		}
		if (bind && !previous && !record.mcpChoices) record.mcpChoices = resources.defaults(record);
		// Sharing follows one reviewed conversation. Branch changes must revoke it in the same commit.
		if (record.archived || record.deleted || (previous && previous.conversationId !== record.conversationId))
			delete record.shared;
		await harness.commit(async (tx) => {
			if (previous && (bind || record.deleted)) {
				// A competing /goal can win the race after the client checked the cached running flag.
				const source = previous.conversationId as Conversation["id"];
				const run = (await tx.doc(WorkflowDoc, source)).run;
				if (run && (await tx.doc(LiveDoc, source)).run?.inputs.includes(run.submission))
					throw new RequestError("conflict", "Pause the goal before leaving this branch.");
			}
			(await tx.doc(SessionIndex)).sessions[id] = record as unknown as JsonObject;
			if (bind) {
				// Forking also copies pi.agent; replace the source session's selection before any generation.
				const agent = await tx.doc(AgentDoc, record.conversationId as never);
				agent.extensions = { add: [resourceExtension(id)] };
				restoreWorkflow(await tx.doc(WorkflowDoc, record.conversationId as never));
			}
		}, context);
		index = { ...index, [id]: record };
		if (bind && previous) owners.delete(String(previous.conversationId));
		rememberOwner(id, record);
		if (record.deleted) await resources.close(id);
		else if (
			!record.parent &&
			(bind || previous?.permissionMode !== record.permissionMode || previous?.planMode !== record.planMode)
		)
			resources.sync(id);
		if (!!previous?.shared !== !!record.shared || (record.shared && previous?.name !== record.name))
			for (const listener of sharingListeners) listener(id, !!record.shared);
	};
	const changeSessionRule = (id: string, rule: PermissionRule, add: boolean) =>
		serializeRecord(id, async () => {
			const current = index[id];
			if (!current) throw new Error(`No such session: ${id}`);
			await writeRecord(id, { ...current, grants: changeRules(current.grants ?? [], rule, add) });
		});
	const patchRecord = (id: string, patch: Partial<SessionRecord>) =>
		serializeRecord(id, async () => {
			const current = index[id];
			if (!current) throw new Error(`No such session: ${id}`);
			const next = { ...current, ...patch };
			await writeRecord(id, next);
			if (patch.permissionMode !== undefined || patch.planMode || patch.deleted) recheckExternalApprovals();
			return next;
		});
	/** External reports are notices, never editable user messages. Shell results also check the originating reply. */
	const tellSession = async (
		sessionId: string,
		text: string,
		wake: boolean,
		{
			requestId,
			data,
			branch,
			job,
		}: { requestId?: string; data?: JsonObject; branch?: string | number; job?: JobInfo } = {},
	): Promise<boolean> => {
		const record = index[sessionId];
		if (!record || record.deleted) return false;
		const release = engine.holdDelivery?.(sessionId);
		try {
			const target = branch ?? record.conversationId;
			if (
				target !== record.conversationId &&
				!conversationsOf(record.branches ?? [], record.conversationId).includes(target)
			)
				return false;
			const conversation = await harness.conversation(target as never, context);
			if (!conversation) return false;
			const once = requestId ? { requestId } : {};
			const entry = { kind: JOB_ENTRY, ...(data && { data }) };
			return await harness.commit(async (tx) => {
				const current = index[sessionId];
				if (!current || current.deleted) return false;
				// Recheck at commit: a stop can fall between process exit and admission.
				const active =
					wake && !current.jobsQuiet && current.conversationId === target && !(job && jobs.get(job.id)?.passive);
				if (job) {
					// Only the goal that launched this job can receive its tagged write (goal.ts).
					const goalReport =
						job.completion === "notify" &&
						job.passive &&
						current.jobsQuiet &&
						job.submission !== undefined &&
						(await tx.doc(WorkflowDoc, conversation.id)).run?.submission === job.submission;
					if (!goalReport) return admitJob(tx, conversation, job, text, !active);
				}
				if (active) {
					await conversation.admit(tx, { type: "input", content: text, entry, ...once });
				} else {
					await conversation.admit(tx, {
						...once,
						type: "write",
						entry: { ...entry, model: [{ role: "user", content: [{ type: "text", text }], timestamp: Date.now() }] },
					});
				}
				return true;
			}, context);
		} catch (error) {
			log(`could not tell session ${sessionId} about a job:`, error);
			return false;
		} finally {
			release?.();
		}
	};
	jobs.onEnd((job) => {
		// A yielded command has no inbox side effects, including after the conversation has gone idle.
		if (!job.completion || job.completion === "collect") return;
		const byUser = job.end?.kind === "killed" && job.end.by === "user";
		if (job.end?.kind === "killed" && !byUser) return;
		const wake = !byUser && !job.passive && !index[job.sessionId]?.jobsQuiet;
		jobs.notify(job.id, 2048, async (read) => {
			// Exit is visible before admission. A yield in that window still needs to wait for the write.
			postingJobs.add(job.id);
			try {
				return await tellSession(job.sessionId, endNotice(job, read), wake, {
					branch: job.branch,
					job,
					data: { jobId: job.id, ...(job.callId && { callId: job.callId }) },
				});
			} finally {
				postingJobs.delete(job.id);
			}
		});
	});
	const defaultFor = (user: string) => {
		const ref = settings.piFor(user).defaultModel;
		const choice = ref && { provider: ref.provider, modelId: ref.id };
		return choice && models.has(choice) ? choice : models.model;
	};
	const levelFor = (model: ModelChoice, level?: string) => {
		const known = models.models.getModel(model.provider, model.modelId);
		const wanted = level ?? settings.pi.defaultThinkingLevel ?? "medium";
		// A model that cannot reason gets "off"; one that can gets the nearest level it supports.
		return known ? clampThinkingLevel(known as never, wanted as never) : undefined;
	};
	const startingAgent = (model: ModelChoice, cwd: string, level?: string) => {
		const thinkingLevel = levelFor(model, level);
		return { model, cwd, ...(thinkingLevel ? { thinkingLevel } : {}) };
	};
	const conversationOf = async (id: string) => {
		const record = index[id];
		if (!record || record.deleted) return undefined;
		return harness.conversation(record.conversationId as never, context);
	};
	const required = async (id: string) => {
		const conversation = await conversationOf(id);
		if (!conversation) throw new Error(`No such session: ${id}`);
		return conversation;
	};
	const forkConversation = async (id: string, at: string | undefined, view: DurableView) => {
		const source = index[id];
		const parent = await required(id);
		const entry = at === undefined ? undefined : view.entries.find((candidate) => String(candidate.id) === at);
		if (at !== undefined && !entry) throw new Error(`No such entry in ${id}: ${at}`);
		if (entry) return parent.fork(entry.id as never, { ownership: { kind: "ownerless" } }, context);
		// Nothing to keep: a fresh conversation with the same model, thinking level and directory.
		const agent = view.docs["pi.agent"] as { model?: ModelChoice; thinkingLevel?: string } | undefined;
		const starting = startingAgent(agent?.model ?? models.model, source!.cwd);
		return harness.createConversation(
			{
				ownership: { kind: "ownerless" },
				agent: { ...starting, ...(agent?.thinkingLevel ? { thinkingLevel: agent.thinkingLevel as never } : {}) },
			},
			context,
		);
	};
	const signal = (item: { rawTaskId: unknown; callId: string }, allow: boolean, response?: unknown) =>
		harness.signal(
			item.rawTaskId as never,
			Approval,
			item.callId,
			{ allow, ...(response === undefined ? {} : { response }) },
			context,
		);
	// An approval can outlive the mode it was requested in, including a change to the inherited default.
	const stillAllowed = (item: PendingApproval & { sessionId: string }) => {
		const record = index[item.sessionId];
		if (!record || record.deleted || modeOf(item.sessionId) === "read-only") return false;
		if (isMcp(item.name) && !allowsExternal(item.sessionId)) return false;
		if (!record.planMode) return true;
		const cwd = item.subagent ? cwdOf(item.subagent) : record.cwd;
		return item.name !== "codex_imagegen" && planModeVerdict(item, cwd, planPathOf(item.sessionId)) === undefined;
	};
	const recheckApprovals = async (id?: string) => {
		recheckExternalApprovals();
		for (const item of [...pending.values()]) {
			if (id !== undefined && item.sessionId !== id) continue;
			if (!externalAnswers.has(item.taskId) && !item.ask && !item.plan && !stillAllowed(item))
				await signal(item, false);
		}
	};
	/** Let through the waiting calls of a session that no longer need an answer. */
	const releaseAllowed = async (sessionId: string) => {
		for (const item of [...pending.values()]) {
			if (
				!externalAnswers.has(item.taskId) &&
				item.sessionId === sessionId &&
				!item.ask &&
				!item.plan &&
				(modeOf(sessionId) === "read-only" ||
					!mustAsk(sessionId, item, item.subagent ? cwdOf(item.subagent) : undefined))
			)
				await signal(item, modeOf(sessionId) !== "read-only");
		}
	};

	// Concurrent clicks (including another device) must not interrupt the replacement run.
	const delivering = new Set<string>();
	const engine: Engine = {
		databaseId,
		resources,
		resumeIds,
		edits,
		services,
		models,
		predictions,
		settings,
		jobs,
		sandbox,
		subagents,
		onSubagentsChanged: (listener) => void subagentListeners.add(listener),
		agentTypes,
		customAgents,
		syncCodemode,
		recheckApprovals,
		async mentionSubagent(sessionId, target, text, key) {
			// Type names start a new task. Older, colliding handles remain addressable by id.
			if (!findAgent(agentTypes(index[sessionId]!.cwd), target) && subagents.find(sessionId, target))
				return { disposition: await subagents.steer(sessionId, target, text, key) };
			const conversation = await harness.conversation(index[sessionId]!.conversationId as never, context);
			const agent = await harness.snapshot(AgentDoc, conversation!.id, context);
			const known = subagents.list(sessionId).length;
			const record = await launch(sessionId, {
				type: target,
				prompt: text,
				model: agent?.model,
				background: true,
				origin: "mention",
				startKey: `mention:${key}`,
			});
			// The model was not there when the user said this: it reads of it with whatever comes next.
			if (subagents.list(sessionId).length > known)
				await tellSession(
					sessionId,
					`[the user started subagent ${record.handle} (id ${record.id}, ${record.agent}) themselves, with this task]\n${text}`,
					false,
					{ requestId: `subagent:${record.id}:mention`, data: { subagent: record.id, event: "started" } },
				);
			return { disposition: "started" as const, subagentId: record.id };
		},
		async deliverSubagents(sessionId) {
			const held = await subagents.takeHeld(sessionId);
			if (held.length > 0)
				await tellSession(
					sessionId,
					`[the user asked you to go on with the subagent reports above: ${held.map((record) => record.handle).join(", ")}]`,
					true,
				);
			return held.length;
		},
		start: () => {
			harness.resume();
			subagents.resume();
			for (const lost of lostJobs)
				void tellSession(
					lost.sessionId,
					`[background job ${lost.id} was stopped: the gateway restarted]\n$ ${lost.command.split("\n").at(-1)}`,
					false,
					{ branch: lost.branch },
				);
		},
		sessions: () => index,
		async updateSession(id, change) {
			return serializeRecord(id, async () => {
				const current = index[id];
				if (!current) return undefined;
				const record = structuredClone(current);
				change(record);
				await writeRecord(id, record);
				return record;
			});
		},
		defaultFor,
		async createSession(cwd, createdBy, folderless) {
			const user = createdBy ?? OWNER_ID;
			const model = defaultFor(user);
			const level = settings.levelFor(user, { provider: model.provider, id: model.modelId });
			const conversation = await harness.createConversation(
				{ ownership: { kind: "ownerless" }, agent: startingAgent(model, cwd, level) },
				context,
			);
			const id = localId(conversation.id as never);
			const now = Date.now();
			const record: SessionRecord = {
				conversationId: conversation.id as never,
				cwd,
				...(folderless ? { folderless } : {}),
				firstMessage: "",
				messageCount: 0,
				createdAt: now,
				modifiedAt: now,
				...(createdBy ? { createdBy } : {}),
			};
			await writeRecord(id, record);
			return { id, record };
		},
		async forkSession(id, at, view) {
			const source = index[id]!;
			const conversation = await forkConversation(id, at, view);
			const forkId = localId(conversation.id as never);
			const now = Date.now();
			const record: SessionRecord = {
				conversationId: conversation.id as never,
				cwd: source.cwd,
				...(source.folderless ? { folderless: source.folderless } : {}),
				firstMessage: "",
				messageCount: 0,
				createdAt: now,
				modifiedAt: now,
				...(source.permissionMode ? { permissionMode: source.permissionMode } : {}),
				// A fork or clone has a new session identity and must ask for its own session grants.
				...(source.createdBy ? { createdBy: source.createdBy } : {}),
			};
			await writeRecord(forkId, record);
			return { id: forkId, record };
		},
		async rewindSession(id, at, view, ordinal) {
			const source = index[id]!;
			const conversation = await forkConversation(id, at, view);
			const branch: Branch = { conversationId: conversation.id as never, parent: source.conversationId, at: ordinal };
			return patchRecord(id, {
				conversationId: conversation.id as never,
				modifiedAt: Date.now(),
				branches: [...(source.branches ?? []), branch],
			});
		},
		async showBranch(id, conversationId) {
			return patchRecord(id, { conversationId });
		},
		async ask(choice, systemPrompt, text, options) {
			const model = models.models.getModel(choice.provider, choice.modelId);
			if (!model) return undefined;
			try {
				const reply = await models.models.completeSimple(
					model,
					{
						systemPrompt,
						messages: [
							...(options?.context ? [{ role: "user" as const, content: options.context, timestamp: Date.now() }] : []),
							{ role: "user", content: text, timestamp: Date.now() },
						],
					},
					{
						maxTokens:
							options?.maxTokens && model.reasoning && model.thinkingLevelMap?.off === null
								? Math.max(options.maxTokens, 512)
								: options?.maxTokens,
						maxRetries: options?.maxRetries,
						signal: options
							? AbortSignal.any([options.signal, AbortSignal.timeout(30_000)])
							: AbortSignal.timeout(30_000),
					},
				);
				if (reply.stopReason === "error" || reply.stopReason === "aborted") return undefined;
				if (options?.maxTokens && reply.stopReason !== "stop") return undefined;
				return (
					reply.content
						.map((block) => (block.type === "text" ? block.text : ""))
						.join("")
						.trim() || undefined
				);
			} catch {
				return undefined;
			}
		},
		async sessionsUsingProvider(provider) {
			let count = 0;
			for (const record of Object.values(index)) {
				if (record.deleted || record.parent || !record.messageCount) continue;
				const pending = await harness.snapshot(Selection, record.conversationId as never, context);
				const agent = (pending?.next ?? (await harness.snapshot(AgentDoc, record.conversationId as never, context))) as
					| { model?: ModelChoice }
					| undefined;
				if (agent?.model?.provider === provider) count++;
			}
			return count;
		},
		async setModel(id, model, level, mode) {
			const chat = await required(id);
			const thinkingLevel = levelFor(model, level);
			await harness.commit(async (tx) => {
				const selection = await tx.doc(Selection, chat.id);
				const { run } = await tx.doc(LiveDoc, chat.id);
				if (mode === "draft" && (selection.temporary || run)) return;
				selection.temporary = mode === "temporary";
				const next = { model: { ...model }, thinkingLevel: thinkingLevel ?? "off" };
				if (run && !run.afterRun) selection.next = next;
				else {
					Object.assign(await tx.doc(AgentDoc, chat.id), next);
					delete selection.next;
				}
			}, context);
		},
		async setThinkingLevel(id, level) {
			const chat = await required(id);
			return harness.commit(async (tx) => {
				const selection = await tx.doc(Selection, chat.id);
				const agent = await tx.doc(AgentDoc, chat.id);
				const model = selection.next?.model ?? agent.model;
				if (!model || !models.info(model)?.thinkingLevels?.includes(level))
					throw new Error("Unsupported thinking level");
				const { run } = await tx.doc(LiveDoc, chat.id);
				const next = { model: { provider: model.provider, modelId: model.modelId }, thinkingLevel: level };
				if (run && !run.afterRun) selection.next = next;
				else {
					Object.assign(agent, next);
					delete selection.next;
				}
				return next.model;
			}, context);
		},
		changeSessionRule,
		permissionMode: modeOf,
		async setPermissionMode(id, mode) {
			const current = index[id];
			if (!current) throw new Error(`No such session: ${id}`);
			await patchRecord(id, { permissionMode: mode });
			await releaseAllowed(id);
		},
		conversation: conversationOf,
		async sendPending(id, submissionId, runId) {
			if (delivering.has(id)) return "busy";
			if (index[id]?.parent) return "stale";
			delivering.add(id);
			try {
				const chat = await required(id);
				// Reserve in the same transaction as the identity check. A post-tools
				// boundary cannot consume a follow-up in the run we are about to stop.
				// If the final boundary wins, it places it in a DIFFERENT task.
				const claim = await harness.commit(async (tx) => {
					const { run } = await tx.doc(LiveDoc, chat.id);
					if ((run ? String(run.taskId) : null) !== runId) return;
					const { items } = await tx.doc(InboxDoc, chat.id);
					const target = items.find((item) => String(item.id) === submissionId);
					if (!target || target.mode === "write" || target.entry?.kind !== USER_ENTRY) return;
					target.mode = "followUp";
					return { task: run?.taskId };
				}, context);
				if (!claim) return "stale";
				if (claim.task !== undefined) {
					// Conversation.abort would also withdraw other queued inputs.
					await harness.abortTask(claim.task, context);
					await harness.waitForTask(claim.task, context);
				}
				return await harness.commit(async (tx) => {
					const { run } = await tx.doc(LiveDoc, chat.id);
					const { items } = await tx.doc(InboxDoc, chat.id);
					const position = items.findIndex((item) => String(item.id) === submissionId);
					if (position < 0 || index[id]?.deleted || index[id]?.conversationId !== chat.id) return "stale" as const;
					const item = items[position]!;
					if (item.mode === "write") return "stale" as const;
					item.mode = "steer";
					if (run) return "busy" as const;
					// Continue consumes the existing inbox submission, including its images,
					// author and requestId. Never recreate it from the text preview.
					if (position > 0) {
						const first = copyJson(item) as typeof item;
						items.splice(position, 1);
						items.unshift(first);
					}
					await chat.admit(tx, { type: "continue" });
					return "sent" as const;
				}, context);
			} finally {
				delivering.delete(id);
			}
		},
		async abortSession(id, conversation) {
			jobs.silence(id);
			await patchRecord(id, { jobsQuiet: true });
			const drained = await harness.commit((tx) => drainShellSteers(tx, conversation.id), context);
			for (const jobId of drained) jobs.releaseNotice(jobId);
			await conversation.abort(context);
			// A stop at a tool boundary has no partial model answer to mark aborted.
			// Keep that break through retries, later questions and cold reloads.
			await conversation.commit(async (tx) => {
				const live = await tx.doc(LiveDoc, conversation.id);
				if (live.run || live.runFailure?.reason !== "aborted") return;
				const { todo } = await tx.doc(WorkflowDoc, conversation.id);
				if (todo?.runId !== String(live.runFailure.inputs[0])) return;
				await tx.appendEntry(conversation.id, { kind: "argonium.task-stop" });
			}, context);
		},
		async withdraw(submissionIds) {
			for (const submissionId of submissionIds) {
				const submission = await harness.submission(submissionId as never, context);
				await submission?.abort(context);
			}
		},
		async watch(conversation, listener, summary) {
			const window = new HistoryWindow(conversation, context);
			const watch = await conversation.watch(context, HISTORY_WINDOW);
			// Durable's conversation watch includes only built-in documents.
			let selection = await harness.watchDoc(Selection, conversation.id, context);
			let workflow = await harness.watchDoc(WorkflowDoc, conversation.id, context);
			if (!selection || !workflow) {
				await harness.commit(async (tx) => {
					await tx.doc(Selection, conversation.id);
					await tx.doc(WorkflowDoc, conversation.id);
				}, context);
				selection ??= await harness.watchDoc(Selection, conversation.id, context);
				workflow ??= await harness.watchDoc(WorkflowDoc, conversation.id, context);
			}
			const update = async () => {
				const view = watch.value as unknown as DurableView;
				const chosen = selection?.value;
				const run = (view.docs["pi.live"] as { run?: { inputs: number[] } } | undefined)?.run;
				if (chosen?.next && !run) {
					// Aborts and failures skip afterRun. This also covers recovery after a restart.
					await applySelection(conversation.id);
				}
				const meter = workflow?.value.run;
				if (meter && !run?.inputs.includes(meter.submission) && mainConversation(conversation.id))
					await settleGoal(conversation, context);
				// Always use the latest view after awaiting a commit; other watches may have advanced.
				const latest = watch.value;
				const { entries, history } = await window.update(latest, summary);
				listener(
					{
						entries,
						docs: {
							...latest.docs,
							...(selection?.value.next ? { "argonium.selection": selection.value } : {}),
							[WORKFLOW]: workflow?.value,
						},
					},
					history,
				);
			};
			// The three independent watches share one mutable Pi transcript. Serialize
			// their merges, including the asynchronous fill of a spliced-out gap.
			let pending = Promise.resolve();
			const publish = () => {
				const result = pending.then(update);
				pending = result.catch(() => {});
				return result;
			};
			await publish();
			watch.start(async (call) => {
				if (call.kind === "value") await publish();
			});
			selection?.start(async (call) => {
				if (call.kind === "value") await publish();
			});
			workflow?.start(async (call) => {
				if (call.kind === "value") await publish();
			});
			return async () => {
				await Promise.all([watch.stop(), selection?.stop(), workflow?.stop()]);
			};
		},
		async compact(id, instructions) {
			const conversation = await conversationOf(id);
			if (!conversation) return false;
			const taskId = await conversation.compact(instructions, context);
			const settled = await Promise.race([
				harness.waitForTask(taskId, context),
				new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 1500)),
			]);
			if (!settled) return true;
			const outcome = settled.state.outcome;
			// A compaction that failed shows its reason in the session's diagnostics instead.
			if (outcome.status !== "completed") return true;
			return outcome.result.entryId !== undefined || outcome.result.submissionId !== undefined;
		},
		previewOf: (toolCallId) => previews.get(toolCallId),
		approvals: (sessionId) =>
			[...pending.values()]
				.filter((item) => item.sessionId === sessionId)
				.map(({ rawTaskId: _raw, sessionId: _session, ...item }) => item),
		onSharingChanged: (listener) => void sharingListeners.add(listener),
		onApprovalsChanged: (listener) => void approvalListeners.add(listener),
		async contextForBreakdown(conversation) {
			const [{ messages, head }, agent] = await Promise.all([
				conversation.context(context),
				harness.snapshot(AgentDoc, conversation.id, context),
			]);
			const current = agent?.model;
			const request = await projectRequest(conversation.id, current, messages);
			const model = current && models.models.getModel(current.provider, current.modelId);
			const compat = model?.compat;
			const describe = model && wantsDescriptions(settings.argon.toolDescriptions, model);
			return {
				messages: requestWithDescriptions(request, !!describe).messages,
				grammarTools: !!(compat && "supportsOpenAIGrammarTools" in compat && compat.supportsOpenAIGrammarTools),
				lastCompactionAt: head?.kind === "pi.compaction" ? head.model?.[0]?.timestamp : undefined,
			};
		},
		async sessionModelUsage(id) {
			const record = index[id];
			if (!record) return;
			// Each fork starts with an empty ledger. Summing these includes summaries and inactive branches
			// without charging the shared prefix twice or counting other sessions on the same harness.
			const total: UsageInfo = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 };
			for (const conversationId of conversationsOf(record.branches ?? [], record.conversationId)) {
				const [ledger, samples] = await Promise.all([
					harness.snapshot(UsageDoc, conversationId as never, context),
					harness.snapshot(PredictionUsage, conversationId as never, context),
				]);
				for (const usage of [...Object.values(ledger?.models ?? {}), samples]) {
					if (!usage) continue;
					total.input += usage.input;
					total.output += usage.output;
					total.cacheRead += usage.cacheRead;
					total.cacheWrite += usage.cacheWrite;
					total.totalTokens += usage.totalTokens || usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
					total.costTotal += usage.cost.total;
				}
			}
			return total;
		},
		async branchViews(id) {
			const record = index[id];
			if (!record) return [];
			const views: { conversationId: number | string; view: DurableView }[] = [];
			for (const conversationId of conversationsOf(record.branches ?? [], record.conversationId)) {
				const conversation = await harness.conversation(conversationId as never, context);
				if (!conversation) continue;
				const watch = await conversation.watch(context, HISTORY_WINDOW);
				try {
					const { entries } = await new HistoryWindow(conversation, context).update(watch.value);
					views.push({ conversationId, view: { entries, docs: watch.value.docs } });
				} finally {
					await watch.stop();
				}
			}
			return views;
		},
		planMode: (id) => ({ active: index[id]?.planMode === true, planPath: planPathOf(id) }),
		workflow: (id, chat, command) =>
			serializeRecord(id, async () => {
				const current = index[id];
				if (!current || current.conversationId !== chat.id || current.parent || current.deleted)
					throw new RequestError("conflict", "No writable conversation on this branch.");
				const outcome = await applyCommand(chat, command, !!current.planMode);
				// Job/agent results join this context passively. A late completion must not start
				// another (unmetered) reply after a budget, turn limit, stall or model stop.
				if (outcome !== "handled" && !current.jobsQuiet) await writeRecord(id, { ...current, jobsQuiet: true });
				if (typeof outcome === "string") return outcome;
				// Never withdraw a queued user input or stop its successor run. The generation that
				// owns this input can hand off to another task between the snapshot and the mark.
				for (;;) {
					const run = (await harness.snapshot(LiveDoc, chat.id, context))?.run;
					if (!run?.inputs.includes(outcome.stop)) break;
					if ((await harness.abortTask(run.taskId, context)) === "marked") break;
				}
				return "handled" as const;
			}),
		async setPlanMode(id, active) {
			await serializeRecord(id, async () => {
				const current = index[id];
				if (!current || (current.planMode === true) === active) return;
				if (active) {
					if ((await harness.snapshot(WorkflowDoc, current.conversationId as never, context))?.run)
						throw new RequestError("conflict", "Pause the goal before entering Plan Mode.");
					mkdirSync(join(storage, "plans"), { recursive: true });
				}
				await writeRecord(id, { ...current, planMode: active });
			});
			if (active) {
				recheckExternalApprovals();
				await recheckApprovals(id);
			}
		},
		async answerQuestion(taskId, response) {
			const item = pending.get(taskId);
			if (!item) return { result: "not_found" };
			if (item.ask) return { result: await signal(item, true, validateAskResponse(item.ask, response)) };
			if (!item.plan) return { result: "invalid" };
			const answer = validatePlanResponse(item.plan, response);
			const current = index[item.sessionId];
			const approved = answer.plan !== "revise";
			if (approved && !current?.planMode) return { result: "invalid" };
			// The next model request must see the new mode as soon as the parked call resumes.
			if (approved && current) await patchRecord(item.sessionId, { planMode: false });
			let result: ApprovalAnswer | undefined;
			try {
				result = await signal(item, true, answer);
			} finally {
				const latest = index[item.sessionId];
				if (approved && result !== "delivered" && latest) await patchRecord(item.sessionId, { planMode: true });
			}
			const fresh = answer.plan === "implement_fresh" && result === "delivered" ? item.plan : undefined;
			return { result, ...(fresh ? { fresh } : {}) };
		},
		async answerApproval(taskId, decision, rule) {
			const item = pending.get(taskId);
			if (!item) return "not_found";
			if (item.ask || item.plan) return "invalid";
			const answer = externalAnswers.get(taskId);
			if (answer) {
				if (rule || (decision !== "allow" && decision !== "deny")) return "invalid";
				answer(decision === "allow" && allowsExternal(item.sessionId));
				return "delivered";
			}
			if (decision !== "deny" && !stillAllowed(item)) {
				await signal(item, false);
				return "closed";
			}
			const granted = item.suggestedRule;
			const shared = decision === "allow_project" || decision === "allow_always";
			const saving = decision === "allow_session" || shared;
			if (
				!["allow", "deny", "allow_session", "allow_project", "allow_always"].includes(decision) ||
				(saving && !granted) ||
				(decision === "allow_project" && index[item.sessionId]?.folderless) ||
				(shared && item.unsandboxed) ||
				(rule && (rule.tool !== granted?.tool || rule.command !== granted?.command))
			)
				throw new RequestError("bad_request", "Invalid approval scope for this request.");
			if (decision !== "deny" && item.files?.some(({ path, version }) => approvalFileVersion(path) !== version))
				throw new RequestError("conflict", "The target file changed. Deny this request and review a new one.");
			// Only the winning answer can install a grant. Never trust a broader client-supplied rule.
			const result = await signal(item, decision !== "deny");
			if (result !== "delivered" || !saving || !granted) return result;
			const current = index[item.sessionId];
			if (!current || !stillAllowed(item)) return result;
			if (shared) settings.changeRule(granted, true, decision === "allow_project" ? current.cwd : undefined);
			else await changeSessionRule(item.sessionId, granted, true);
			await releaseAllowed(item.sessionId);
			return result;
		},
		close: async () => {
			predictions.close();
			await subagents.closeExternal();
			await resources.close();
			jobs.dispose();
			// A script cut off here is not ended: it goes on from its journal when the gateway is back.
			await scriptVm.close();
			try {
				await harness.close(context);
			} finally {
				await models.magpie?.close();
			}
		},
	};
	return engine;
}
