import type { SessionScope, SubagentItem } from "@argonium/gui-sdk";
import type { SessionState, SubagentRecord } from "@argonium/shared";
import { toast } from "sonner";
import { create, createStore } from "zustand";
import type { SteerDraft } from "@/components/SubagentSteer";
import type { SubagentViewItem } from "@/components/subagents/SubagentRow";
import { t } from "@/i18n";
import { isActiveSubagent, isLegacySubagent, nativeSubagentOwner } from "@/lib/subagents";
import { isOwnerAvailable, type SlotOwner, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { GuiError } from "../runtime/lifecycle";
import { currentPage } from "../runtime/navigation";
import { asGuiError, type Bindings } from "./bindings";

export interface ViewItem extends SubagentViewItem {
	conversation?: SubagentItem["conversation"];
	/** Populated exclusively by the native adapter. */
	transcript?: { path: string; sessionId?: string };
	legacyCallId?: string;
}

type Failure =
	"subagents.stopFailed" | "subagents.backgroundFailed" | "subagents.deliverFailed" | "tools.subagent.steerFailed";

/** One selection per provider activation and parent. No transcript, mirror or RPC handle in navigation history. */
export function createSubagentViews(bindings: Bindings, policy: SlotOwner, tab: string) {
	const { client, instance } = bindings;
	const useSelection = create<{ selected: ReadonlyMap<string, string> }>(() => ({ selected: new Map() }));
	const drafts = new Map<string, Map<string, SteerDraft>>();
	const draft = (parent: string, id: string) => {
		let group = drafts.get(parent);
		if (!group) {
			group = new Map();
			drafts.set(parent, group);
		}
		let value = group.get(id);
		if (!value) {
			const store = createStore(() => ({ text: "", sending: false }));
			value = {
				read: store.getState,
				subscribe: store.subscribe,
				update: (text, sending) => store.setState({ text, sending }),
			};
			group.set(id, value);
		}
		return value;
	};
	const select = (parent: string, id?: string) => {
		const selected = new Map(useSelection.getState().selected);
		if (id) selected.set(parent, id);
		else selected.delete(parent);
		useSelection.setState({ selected });
	};
	const available = (parent: string) => {
		const app = useApp.getState();
		return (
			instance.ready &&
			client.connection.status === "connected" &&
			client.connection === app.connection &&
			!app.unloadedSessions[parent] &&
			isOwnerAvailable(policy, {
				session: app.sessionStates[parent],
				capabilities: client.connection.capabilities,
				globalExtensions: useSlots.getState().globalExtensions,
			})
		);
	};
	const open = (parent: string, id?: string) => {
		if (useApp.getState().activeSessionId !== parent || !available(parent)) return;
		const panel = useSidePanel.getState();
		const expanded = currentPage(panel.mainViews, parent)?.tab === tab;
		// "All" in the main area reveals the sibling list without discarding the current detail.
		if (id || !expanded) select(parent, id);
		if (expanded && id) panel.expandTab(parent, tab);
		else panel.show(tab);
	};

	const watch = () =>
		useApp.subscribe((next, prev) => {
			if (
				next.sessionStates === prev.sessionStates &&
				next.unloadedSessions === prev.unloadedSessions &&
				next.connection === prev.connection
			)
				return;
			for (const parent of new Set([...useSelection.getState().selected.keys(), ...drafts.keys()])) {
				if (
					!next.sessionStates[parent] ||
					next.unloadedSessions[parent] ||
					(next.connection?.status === "connected" && !available(parent))
				) {
					drafts.delete(parent);
					if (!useSelection.getState().selected.has(parent)) continue;
					select(parent);
					useSidePanel.setState((s) => ({
						mainViews: s.mainViews.filter((page) => page.sessionId !== parent || page.tab !== tab),
					}));
					if (parent === next.activeSessionId) toast.info(t("subagents.unavailable"));
				}
			}
		});

	/** Validate the live owner and the exact record, even for actions rendered in transcript lines. */
	async function run(
		parent: string,
		failure: Failure,
		send: () => Promise<unknown>,
		scope?: SessionScope,
		record?: SubagentRecord | { legacy: ViewItem },
	) {
		try {
			const app = useApp.getState();
			const state = app.sessionStates[parent];
			if (
				!available(parent) ||
				app.activeSessionId !== parent ||
				!state ||
				state.readOnly ||
				app.syncingSessions[parent]
			)
				throw new GuiError("stale");
			if (scope && bindings.requireWritable(scope) !== parent) throw new GuiError("stale");
			if (policy === nativeSubagentOwner) {
				if (record && "legacy" in record) {
					if (client.hasCapability("subagents.async") || !legacyTarget(app, parent, record.legacy))
						throw new GuiError("stale");
				} else {
					if (!client.hasCapability("subagents.async")) throw new GuiError("stale");
					if (record) {
						// Activity and token counts may advance between render and click. Fence the actual round.
						const live = state.subagents?.find((r) => r.id === record.id);
						if (
							!live ||
							live.round !== record.round ||
							live.mode !== record.mode ||
							live.status !== record.status ||
							live.sessionId !== record.sessionId ||
							live.sessionPath !== record.sessionPath
						)
							throw new GuiError("stale");
					}
				}
			}
			await send();
			return true;
		} catch (error) {
			const { code, message } = asGuiError(error);
			if (code === "unknown_outcome") toast.warning(t("extensionFrame.resultUnknown"));
			else if (code !== "stale" && !scope?.signal.aborted && instance.ready)
				toast.error(t(failure, { error: message }));
			return false;
		}
	}
	function background(parent: string, record: SubagentRecord, scope?: SessionScope) {
		if (record.mode !== "foreground" || record.status !== "running") return;
		void run(
			parent,
			"subagents.backgroundFailed",
			() => client.request("subagents.background", { sessionId: parent, target: record.id }),
			scope,
			record,
		);
	}
	return { tab, useSelection, select, draft, open, watch, run, background, bindings };
}

export type SubagentViews = ReturnType<typeof createSubagentViews>;

/** The D47 adapter is the sole place that turns a parent record into session operations. */
export function nativeItems(
	views: SubagentViews,
	scope: SessionScope,
	records: readonly SubagentRecord[],
	writable: boolean,
	externalAllowed = true,
): ViewItem[] {
	const { client } = views.bindings;
	const sessionId = scope.owner.id;
	return records.map((record) => {
		const target = record.id;
		const item: ViewItem = {
			...record,
			transcript: record.sessionPath ? { path: record.sessionPath, sessionId: record.sessionId } : undefined,
		};
		if (!writable) return item;
		if (isActiveSubagent(record.status)) {
			item.stop = () =>
				void views.run(
					sessionId,
					"subagents.stopFailed",
					() => client.request("subagents.stop", { sessionId, target }),
					scope,
					record,
				);
		}
		if (record.mode === "foreground" && record.status === "running")
			item.background = () => views.background(sessionId, record, scope);
		if (
			record.external
				? !externalAllowed || isActiveSubagent(record.status) || !record.external.resumable
				: !isActiveSubagent(record.status) && !record.sessionPath
		)
			return item;
		item.steer = (text) =>
			views.run(
				sessionId,
				"tools.subagent.steerFailed",
				async () => {
					const { disposition } = await client.request("subagents.steer", {
						sessionId,
						target,
						text,
						clientMessageId: crypto.randomUUID(),
					});
					if (!scope.signal.aborted) toast.success(t(`subagents.steerResult.${disposition}`));
				},
				scope,
				record,
			);
		return item;
	});
}

/** A pre-D47 run in a modern history can never still be running. */
export function legacyItems(tools: SessionState["tools"], historical: boolean): ViewItem[] {
	return Object.values(tools).flatMap((tool) => {
		const display = tool.display;
		if (!isLegacySubagent(tool) || display?.kind !== "subagent") return [];
		return display.runs.map((run, index): ViewItem => {
			const interrupted = historical && (run.status === "running" || run.status === "queued");
			const status = run.status === "done" ? "completed" : run.status === "aborted" ? "stopped" : run.status;
			return {
				id: `legacy:${tool.toolCallId}:${index}`,
				handle: run.runName || run.agent,
				agent: run.agent,
				description: run.task.trim().split(/\r?\n/, 1)[0] ?? "",
				status: interrupted ? "interrupted" : status,
				legacy: interrupted ? { ...run, status: "aborted" } : run,
				legacyCallId: tool.toolCallId,
				transcript: run.sessionPath ? { path: run.sessionPath, sessionId: run.sessionId } : undefined,
			};
		});
	});
}

/** A legacy operation requires the actual running child in the mirror, not just a tool result's id. */
export function legacyTarget(app: ReturnType<typeof useApp.getState>, parent: string, item?: ViewItem) {
	const run = item?.legacy;
	if (!run?.sessionId || !run.sessionPath || run.status !== "running" || !item?.legacyCallId) return;
	const tool = app.sessionStates[parent]?.tools[item.legacyCallId];
	if (!isLegacySubagent(tool) || tool?.display?.kind !== "subagent" || !tool.display.runs.includes(run)) return;
	const child = app.sessionStates[run.sessionId];
	if (
		!child?.readOnly ||
		child.status !== "running" ||
		child.parentSessionId !== parent ||
		child.sessionPath !== run.sessionPath ||
		app.syncingSessions[run.sessionId] ||
		app.unloadedSessions[run.sessionId]
	)
		return;
	return run.sessionId;
}

/** Old protocol v4 servers explicitly advertise a steer-only form of sessions.prompt on a running child.
 * Never try this on an async server, after an RPC failure, or to resume a finished child. */
export function legacyControls(views: SubagentViews, scope: SessionScope, item: ViewItem): ViewItem {
	const { client } = views.bindings;
	const parent = scope.owner.id;
	const sessionId = legacyTarget(useApp.getState(), parent, item);
	if (!sessionId || client.hasCapability("subagents.async")) return item;
	const target = { legacy: item };
	return {
		...item,
		stop: () =>
			void views.run(
				parent,
				"subagents.stopFailed",
				() => client.request("sessions.abort", { sessionId }),
				scope,
				target,
			),
		steer: client.hasCapability("subagents.steer")
			? (text) =>
					views.run(
						parent,
						"tools.subagent.steerFailed",
						async () => {
							if (!client.hasCapability("subagents.steer")) throw new GuiError("stale");
							await client.request("sessions.prompt", {
								sessionId,
								clientMessageId: crypto.randomUUID(),
								text,
								streamingBehavior: "steer",
							});
							if (!scope.signal.aborted) toast.success(t("tools.subagent.steerSent"));
						},
						scope,
						target,
					)
			: undefined,
	};
}

const statuses = new Set(["queued", "running", "completed", "failed", "stopped", "interrupted"]);

/** Copy by allowlist. An external module can never supply paths, approval metadata or native action targets. */
export function externalItems(
	views: SubagentViews,
	scope: SessionScope,
	entries: readonly SubagentItem[],
	writable: boolean,
): ViewItem[] {
	if (!Array.isArray(entries)) throw new GuiError("invalid");
	const ids = new Set<string>();
	return Array.from(entries, (entry: SubagentItem) => {
		const { id, handle, agent, description, status, activity, resultPreview, error, conversation, steer, stop } = entry;
		if (
			!id ||
			ids.has(id) ||
			!statuses.has(status) ||
			![id, handle, agent, description].every((v) => typeof v === "string") ||
			![activity, resultPreview, error].every((v) => v === undefined || typeof v === "string") ||
			![stop, steer].every((v) => v === undefined || typeof v === "function")
		)
			throw new GuiError("invalid");
		ids.add(id);
		const parent = scope.owner.id;
		return {
			id,
			handle,
			agent,
			description,
			status,
			activity,
			resultPreview,
			error,
			conversation,
			stop:
				writable && stop && isActiveSubagent(status)
					? () => void views.run(parent, "subagents.stopFailed", stop, scope)
					: undefined,
			steer:
				writable && steer
					? (text) => views.run(parent, "tools.subagent.steerFailed", () => steer(text), scope)
					: undefined,
		};
	});
}
