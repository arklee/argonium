/**
 * Pure session-state reducer. The backend runs it to keep the authoritative snapshot; clients run
 * the same code on the same events, so a snapshot plus the events after its `seq` always yields
 * the backend's current state.
 *
 * Returns new objects for anything it changes (safe for React/zustand), and leaves the rest shared.
 */

import type { SessionEvent, SessionState } from "./protocol.ts";
import type { AssistantBlock, TranscriptItem } from "./transcript.ts";

export function createEmptySessionState(init: { sessionId: string; cwd: string; sessionPath?: string }): SessionState {
	return {
		sessionId: init.sessionId,
		sessionPath: init.sessionPath,
		cwd: init.cwd,
		status: "idle",
		thinkingLevel: "off",
		availableThinkingLevels: [],
		permissionMode: "workspace-write",
		diagnostics: [],
		items: [],
		tools: {},
		pendingInteractions: [],
		queue: { steering: [], followUp: [] },
		statusEntries: [],
		widgets: [],
		compacting: false,
	};
}

function replaceItem(items: TranscriptItem[], item: TranscriptItem): TranscriptItem[] {
	const index = findItemIndex(items, item.id);
	if (index === -1) return [...items, item];
	const next = items.slice();
	next[index] = item;
	return next;
}

function findItemIndex(items: TranscriptItem[], id: string): number {
	// Updates almost always target the last items; search from the end.
	for (let i = items.length - 1; i >= 0; i--) {
		if (items[i]!.id === id) return i;
	}
	return -1;
}

function applyAssistantDelta(
	blocks: AssistantBlock[],
	event: Extract<SessionEvent, { type: "assistant_delta" }>,
): AssistantBlock[] {
	const next = blocks.slice();
	const existing = next[event.contentIndex];
	if (event.blockType === "toolCall") {
		const display = event.display === undefined ? {} : { display: event.display };
		if (existing?.type === "toolCall") {
			next[event.contentIndex] = { ...existing, argsText: (existing.argsText ?? "") + event.delta, ...display };
		} else {
			next[event.contentIndex] = {
				type: "toolCall",
				toolCallId: event.toolCall?.toolCallId ?? `pending-${event.contentIndex}`,
				name: event.toolCall?.name ?? "",
				args: {},
				argsText: event.delta,
				...display,
			};
		}
	} else if (existing && existing.type === event.blockType) {
		next[event.contentIndex] = { ...existing, text: existing.text + event.delta };
	} else {
		next[event.contentIndex] = { type: event.blockType, text: event.delta };
	}
	// Fill holes so array indexes always map to content indexes.
	for (let i = 0; i < next.length; i++) {
		if (next[i] == null) next[i] = { type: "text", text: "" };
	}
	return next;
}

export function applySessionEvent(state: SessionState, event: SessionEvent): SessionState {
	switch (event.type) {
		case "turn_diff":
			return { ...state, turnDiffs: { ...state.turnDiffs, [event.diff.id]: event.diff } };
		case "reset":
			return event.state;
		case "run_started":
			return { ...state, status: "running", lastRunOutcome: undefined };
		case "run_settled": {
			// Anything still marked streaming/running can no longer progress.
			let items = state.items;
			if (items.some((item) => item.kind === "assistant" && item.streaming)) {
				items = items.map((item) =>
					item.kind === "assistant" && item.streaming ? { ...item, streaming: false } : item,
				);
			}
			let tools = state.tools;
			const unfinished = Object.values(tools).filter((t) => t.status === "running" || t.status === "pending");
			if (unfinished.length > 0) {
				tools = { ...tools };
				for (const tool of unfinished) {
					tools[tool.toolCallId] = {
						...tool,
						status: event.aborted ? "error" : tool.status,
						waitingNamespaces: undefined,
					};
				}
			}
			const lastRunOutcome = event.outcome ?? (event.aborted ? "error" : "completed");
			return { ...state, status: "idle", lastRunOutcome, items, tools, retry: undefined };
		}
		case "item_added":
		case "item_replaced": {
			const item = event.item;
			let lastUsage = state.lastUsage;
			let tools = state.tools;
			if (item.kind === "assistant") {
				if (item.usage && !item.streaming) lastUsage = item.usage;
				// Register tool calls so the UI can show them before execution starts.
				for (const block of item.blocks) {
					if (block.type === "toolCall" && !tools[block.toolCallId] && !block.toolCallId.startsWith("pending-")) {
						if (tools === state.tools) tools = { ...tools };
						tools[block.toolCallId] = {
							toolCallId: block.toolCallId,
							name: block.name,
							args: block.args,
							status: "pending",
						};
					}
				}
			}
			return { ...state, items: replaceItem(state.items, item), lastUsage, tools };
		}
		case "assistant_delta": {
			const index = findItemIndex(state.items, event.itemId);
			if (index === -1) return state;
			const item = state.items[index]!;
			if (item.kind !== "assistant") return state;
			const items = state.items.slice();
			items[index] = { ...item, blocks: applyAssistantDelta(item.blocks, event) };
			return { ...state, items };
		}
		case "tool_started": {
			const prev = state.tools[event.toolCallId];
			// Preview events can precede execution. A repeated id after execution is ambiguous:
			// never pair a previous result or its attachments with another renderer.
			const reused = prev !== undefined && prev.status !== "pending";
			return {
				...state,
				tools: {
					...state.tools,
					[event.toolCallId]: {
						...(reused ? {} : prev),
						toolCallId: event.toolCallId,
						...(reused || event.recordedSource === undefined ? {} : { recordedSource: event.recordedSource }),
						name: event.name,
						args: event.args,
						status: "running",
						...(event.parentToolCallId === undefined ? {} : { parentToolCallId: event.parentToolCallId }),
						...(event.display === undefined ? {} : { display: event.display }),
						...(event.source === undefined ? {} : { source: event.source }),
					},
				},
			};
		}
		case "exec_process": {
			const prev = state.tools[event.toolCallId];
			let next = state;
			// Any tool that started a kernel process owns it (decisions D62): `bash` jobs as well as `exec_command`.
			if (prev) next = { ...next, tools: { ...next.tools, [event.toolCallId]: { ...prev, process: event.process } } };
			const { id, startedAt, status } = event.process;
			const listed = state.processes?.some((p) => p.id === id);
			if (status === "running" && event.command !== undefined && !listed) {
				const entry = { id, toolCallId: event.toolCallId, command: event.command, startedAt };
				next = { ...next, processes: [...(state.processes ?? []), entry] };
			} else if (status !== "running" && listed) {
				next = { ...next, processes: state.processes?.filter((p) => p.id !== id) };
			}
			return next;
		}
		case "tool_output_delta": {
			const previous = state.tools[event.toolCallId];
			if (!previous) return state;
			const stream = event.processId === undefined ? previous : previous.process;
			if (stream?.status !== "running" || stream.output?.length !== event.offset) return state;
			if (event.processId !== undefined && previous.process?.id !== event.processId) return state;
			const output = stream.output + event.delta;
			const tool =
				event.processId !== undefined && previous.process
					? { ...previous, process: { ...previous.process, output } }
					: { ...previous, output };
			return { ...state, tools: { ...state.tools, [event.toolCallId]: tool } };
		}
		case "tool_updated": {
			const prev = state.tools[event.toolCallId];
			if (!prev || (event.waitingNamespaces !== undefined && prev.status !== "running")) return state;
			return {
				...state,
				tools: {
					...state.tools,
					[event.toolCallId]: {
						...prev,
						output: event.output,
						...(event.recordedSource === undefined ? {} : { recordedSource: event.recordedSource }),
						...(event.waitingNamespaces !== undefined
							? { waitingNamespaces: event.waitingNamespaces.length ? event.waitingNamespaces : undefined }
							: {}),
						...(event.display === undefined ? {} : { display: event.display }),
					},
				},
			};
		}
		case "tool_ended": {
			const prev = state.tools[event.toolCallId];
			const status = prev?.status === "blocked" ? "blocked" : event.isError ? "error" : "done";
			return {
				...state,
				tools: {
					...state.tools,
					[event.toolCallId]: {
						// Keep fields set earlier (parent, display, source).
						...prev,
						toolCallId: event.toolCallId,
						...(event.recordedSource === undefined ? {} : { recordedSource: event.recordedSource }),
						name: prev?.name ?? "",
						args: prev?.args,
						status,
						waitingNamespaces: undefined,
						output: event.output,
						imageCount: event.imageCount,
						durationMs: event.durationMs,
						diffs: event.diffs ?? prev?.diffs,
						...(event.interactionResult && { interactionResult: event.interactionResult }),
						...(event.imageModel && { imageModel: event.imageModel }),
						...(event.display === undefined ? {} : { display: event.display }),
					},
				},
			};
		}
		case "tool_view": {
			const prev = state.tools[event.toolCallId];
			return {
				...state,
				tools: {
					...state.tools,
					[event.toolCallId]: {
						...(prev ?? { toolCallId: event.toolCallId, name: "", args: undefined, status: "pending" as const }),
						extensionView: event.view,
					},
				},
			};
		}
		case "extension_chrome_changed": {
			const chrome = { ...state.extensionChrome };
			if (event.lines === undefined) delete chrome[event.slot];
			else chrome[event.slot] = event.lines;
			const { extensionChrome: _previous, ...rest } = state;
			return chrome.header === undefined && chrome.footer === undefined ? rest : { ...rest, extensionChrome: chrome };
		}
		case "tool_diff": {
			// May arrive before tool_started (previews are computed in the tool_call hook).
			const prev = state.tools[event.toolCallId];
			return {
				...state,
				tools: {
					...state.tools,
					[event.toolCallId]: prev
						? { ...prev, diffs: event.diffs }
						: { toolCallId: event.toolCallId, name: "", args: undefined, status: "pending", diffs: event.diffs },
				},
			};
		}
		case "tool_blocked": {
			const prev = state.tools[event.toolCallId];
			return {
				...state,
				tools: {
					...state.tools,
					[event.toolCallId]: {
						...prev,
						toolCallId: event.toolCallId,
						name: prev?.name ?? "",
						args: prev?.args,
						status: "blocked",
						output: event.reason,
						diffs: prev?.diffs,
					},
				},
			};
		}
		case "queue_updated":
			return {
				...state,
				queue: { steering: event.steering, followUp: event.followUp, ...(event.pending && { pending: event.pending }) },
			};
		case "compaction_started":
			return { ...state, compacting: true };
		case "compaction_ended":
			return { ...state, compacting: false };
		case "retry_started":
			return {
				...state,
				retry: { attempt: event.attempt, maxAttempts: event.maxAttempts, errorMessage: event.errorMessage },
			};
		case "retry_ended":
			return { ...state, retry: undefined };
		case "name_changed":
			return { ...state, name: event.name };
		case "model_changed":
			return { ...state, model: event.model, modelPool: event.pool };
		case "thinking_level_changed":
			return event.availableLevels
				? { ...state, thinkingLevel: event.level, availableThinkingLevels: event.availableLevels }
				: { ...state, thinkingLevel: event.level };
		case "permission_mode_changed":
			return { ...state, permissionMode: event.mode };
		case "plan_mode_changed":
			return { ...state, planMode: { ...event.planMode } };
		case "project_trust_changed":
			return { ...state, projectTrust: event.trust };
		case "diagnostics_changed":
			return { ...state, diagnostics: event.diagnostics };
		case "interaction_requested":
			if (state.pendingInteractions.some((i) => i.id === event.interaction.id)) return state;
			return { ...state, pendingInteractions: [...state.pendingInteractions, event.interaction] };
		case "interaction_updated":
			if (!state.pendingInteractions.some((i) => i.id === event.interaction.id)) return state;
			return {
				...state,
				pendingInteractions: state.pendingInteractions.map((i) =>
					i.id === event.interaction.id ? event.interaction : i,
				),
			};
		case "interaction_resolved":
			return {
				...state,
				pendingInteractions: state.pendingInteractions.filter((i) => i.id !== event.interactionId),
			};
		case "status_entry": {
			const rest = state.statusEntries.filter((s) => s.key !== event.key);
			return {
				...state,
				statusEntries: event.text === undefined ? rest : [...rest, { key: event.key, text: event.text }],
			};
		}
		case "widget_changed": {
			const index = state.widgets.findIndex((w) => w.key === event.key);
			if (!event.widget) {
				return index === -1 ? state : { ...state, widgets: state.widgets.filter((w) => w.key !== event.key) };
			}
			const widgets = state.widgets.slice();
			if (index === -1) widgets.push(event.widget);
			else widgets[index] = event.widget;
			return { ...state, widgets };
		}
		case "working_message_changed":
			return { ...state, workingMessage: event.message };
		case "branches_changed":
			return { ...state, userBranches: event.userBranches };
		case "context_usage_changed":
			return { ...state, contextUsage: event.usage };
		case "mcp_changed":
			return { ...state, mcp: event.mcp };
		case "skills_changed":
			return { ...state, skills: event.skills };
		case "extensions_loaded":
			return {
				...state,
				loadedExtensions: event.ids,
				builtinSubagentTools: event.builtinSubagentTools,
				yieldedBuiltins: event.yieldedBuiltins,
			};
		case "extension_client_changed": {
			if (event.client !== undefined)
				return { ...state, extensionClients: { ...state.extensionClients, [event.namespace]: event.client } };
			const extensionClients = { ...state.extensionClients };
			delete extensionClients[event.namespace];
			return { ...state, extensionClients };
		}
		case "extension_state_changed": {
			const extensionStates = { ...state.extensionStates };
			if (event.state === undefined) delete extensionStates[event.namespace];
			else
				Object.defineProperty(extensionStates, event.namespace, {
					value: event.state,
					enumerable: true,
					configurable: true,
					writable: true,
				});
			return { ...state, extensionStates };
		}
		case "jobs_changed":
			return { ...state, jobs: event.jobs.length ? event.jobs : undefined };
		case "subagent_changed": {
			const list = state.subagents ?? [];
			const index = list.findIndex((record) => record.id === event.subagent.id);
			const subagents = index === -1 ? [...list, event.subagent] : list.with(index, event.subagent);
			return { ...state, subagents };
		}
		case "extension_event":
		case "notification":
		case "editor_text":
			// Transient events are delivered to listeners, not stored in session state.
			return state;
		default: {
			const exhaustive: never = event;
			void exhaustive;
			return state;
		}
	}
}
