import type {
	ContextBreakdownSnapshot,
	SessionTreeNode,
	SessionTreeNodeSummary,
	SessionTreeSummary,
} from "@argonium/shared";
import { useEffect } from "react";
import { toast } from "sonner";
import { create } from "zustand";
import { currentPage, type MainHistory } from "@/gui/runtime/navigation";
import { buildActiveTrajectory } from "@/lib/trajectory";
import { activeLoadedSessionId, getClient, useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";

export type InspectorViewMode = "trajectory" | "outline";

const storageKey = "argon.treeView";
const DEFAULT_DRAWER_RATIO = 0.55;
const MIN_DRAWER_RATIO = 0.25;
const MAX_DRAWER_RATIO = 0.75;

function clampDrawerRatio(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value)
		? Math.min(MAX_DRAWER_RATIO, Math.max(MIN_DRAWER_RATIO, value))
		: DEFAULT_DRAWER_RATIO;
}

interface Stored {
	syncWithChat: boolean;
	viewMode: InspectorViewMode;
	expandCalls: boolean;
	drawerRatio: number;
}

function read(): Stored {
	try {
		const raw = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Partial<Stored>;
		return {
			syncWithChat: raw.syncWithChat === true,
			viewMode: raw.viewMode === "outline" ? "outline" : "trajectory",
			expandCalls: raw.expandCalls === true,
			drawerRatio: clampDrawerRatio(raw.drawerRatio),
		};
	} catch {
		return {
			syncWithChat: false,
			viewMode: "trajectory",
			expandCalls: false,
			drawerRatio: DEFAULT_DRAWER_RATIO,
		};
	}
}

function write(state: Stored): void {
	try {
		localStorage.setItem(
			storageKey,
			JSON.stringify({
				syncWithChat: state.syncWithChat,
				viewMode: state.viewMode,
				expandCalls: state.expandCalls,
				drawerRatio: state.drawerRatio,
			}),
		);
	} catch {
		// Kept for this page only.
	}
}

export function findTreeNodeForEntry(
	snapshot: SessionTreeSummary | undefined,
	entryId: string,
): SessionTreeNodeSummary | undefined {
	if (!snapshot) return undefined;
	return snapshot.nodes.find(
		(n) =>
			n.entryIds.includes(entryId) ||
			n.headEntryId === entryId ||
			n.tailEntryId === entryId ||
			n.userEntryId === entryId,
	);
}

type Resource = "tree" | "context";
const recent = new Set<string>();
// Keep small presentation bookmarks with the same lifetime as the cached tree, never the session mirror.
const emptySelection = {
	selectedNodeId: undefined,
	selectedStepId: undefined,
	selectedToolCallId: undefined,
	labelDraft: undefined,
};
type InspectorBookmark = Pick<TreeViewState, keyof typeof emptySelection | "expandedNodeIds" | "query" | "viewMode">;
const bookmarks = new Map<string, InspectorBookmark>();
function restoreBookmark(id?: string) {
	return { ...emptySelection, expandedNodeIds: {}, query: "", ...(id ? bookmarks.get(id) : undefined) };
}
const anchors = new Map<string, { nodeId: string; offset: number }>();
export function inspectorAnchor(id: string) {
	return anchors.get(id);
}
export function rememberInspectorAnchor(id: string, nodeId: string, offset: number) {
	if (useTreeView.getState().sessionId === id) anchors.set(id, { nodeId, offset });
}
function inMain(id: string | undefined, history: MainHistory) {
	return currentPage(history, id)?.tab === "tree";
}
const jobs = new Map<string, Refresh>();
let generation = 0;
let selection = 0;
let locationRequest = 0;
let pending: { epoch: number; promise: Promise<void> } | undefined;
const visible = () => typeof document === "undefined" || !document.hidden;
function panelVisible() {
	const { open, tab } = useSidePanel.getState();
	return open && tab === "tree" && visible();
}

/** Explicit actions wait for a read started after the change, even when a read was underway. */
class Refresh {
	private flight?: Promise<void>;
	private timer?: ReturnType<typeof setTimeout>;
	private last = -Infinity;
	private dirty = false;
	private urgent = false;
	private revision = 0;
	private reading?: number;
	constructor(
		private id: string,
		private resource: Resource,
	) {}
	get inFlight() {
		return Boolean(this.flight);
	}
	cancel() {
		this.revision++;
		clearTimeout(this.timer);
		this.timer = undefined;
		this.dirty = false;
		this.urgent = false;
	}
	run(immediate: boolean, join = false): Promise<void> {
		// A panel mounted by locateEntry may join its read, but mutations must read again.
		if (join && this.flight && this.reading === this.revision) return this.flight;
		this.dirty = true;
		this.urgent ||= immediate;
		if (this.flight) return this.flight;
		const delay = this.last + 350 - Date.now();
		if (!this.urgent && delay > 0) {
			this.timer ??= setTimeout(() => {
				this.timer = undefined;
				void this.run(false);
			}, delay);
			return Promise.resolve();
		}
		clearTimeout(this.timer);
		this.timer = undefined;
		this.flight = Promise.resolve()
			.then(() => {
				if (!this.dirty) return;
				this.dirty = this.urgent = false;
				this.last = Date.now();
				this.reading = this.revision;
				return fetchResource(this.id, this.resource, () => this.reading === this.revision);
			})
			.finally(() => {
				this.reading = undefined;
				this.flight = undefined;
				// A stream can outlast many reads on a slow connection. Don't make an explicit
				// waiter (e.g. locate) wait for the stream to go quiet after its covering read.
				if (this.urgent) return this.run(true);
				if (this.dirty) void this.run(false);
				const key = `${this.resource}:${this.id}`;
				if (!recent.has(this.id) && jobs.get(key) === this) jobs.delete(key);
			});
		return this.flight;
	}
}
function sameNode(n: SessionTreeNodeSummary, d: SessionTreeNodeSummary) {
	return (
		n.id === d.id &&
		n.label === d.label &&
		n.parentId === d.parentId &&
		n.isActiveLeaf === d.isActiveLeaf &&
		n.isOnActivePath === d.isOnActivePath &&
		n.childIds.length === d.childIds.length &&
		n.childIds.every((key, i) => key === d.childIds[i]) &&
		n.entryIds.length === d.entryIds.length &&
		n.entryIds.every(
			(key, i) =>
				key === d.entryIds[i] &&
				n.steps[i]?.label === d.steps[i]?.label &&
				n.steps[i]?.hasLiveHttp === d.steps[i]?.hasLiveHttp &&
				n.steps[i]?.timestamp === d.steps[i]?.timestamp,
		)
	);
}
async function fetchResource(id: string, resource: Resource, current: () => boolean) {
	const epoch = generation;
	const valid = () =>
		epoch === generation &&
		current() &&
		useTreeView.getState().sessionId === id &&
		useApp.getState().activeSessionId === id &&
		visible();
	if (!valid()) return;
	if (resource === "tree" && !useTreeView.getState().snapshots[id]) useTreeView.setState({ loading: true });
	try {
		if (resource === "context") {
			const data = await useApp.getState().getContextBreakdown(id);
			if (data && valid()) useTreeView.setState((s) => ({ breakdowns: { ...s.breakdowns, [id]: data } }));
			return;
		}
		const client = getClient();
		const sessionId = await activeLoadedSessionId();
		if (!sessionId || !valid()) return;
		const snapshot = await client.request(
			client.hasCapability("sessions.treeSummary") ? "sessions.getTreeSummary" : "sessions.getTree",
			{ sessionId },
		);
		if (!valid()) return;
		const state = useTreeView.getState();
		const cached = state.details[id] ?? [];
		const details = cached.filter((d) => snapshot.nodes.some((n) => sameNode(n, d)));
		const missing = state.selectedNodeId && !snapshot.nodes.some((n) => n.id === state.selectedNodeId);
		if (missing) selection++;
		useTreeView.setState({
			...(missing ? { ...emptySelection, detailFailed: false } : {}),
			snapshots: { ...state.snapshots, [id]: snapshot },
			details: { ...state.details, [id]: details },
		});
	} catch (error) {
		if (valid() && resource === "tree") toast.error(error instanceof Error ? error.message : String(error));
	} finally {
		if (epoch === generation && resource === "tree") useTreeView.setState({ loading: false });
	}
}
function refresh(id: string, resource: Resource, immediate: boolean, join = false) {
	const key = `${resource}:${id}`;
	let job = jobs.get(key);
	if (!job) {
		job = new Refresh(id, resource);
		jobs.set(key, job);
	}
	return job.run(immediate, join);
}
/** Resume with a fresh read even when all changes happened while hidden. */
export function watchInspector(id: string, resource: Resource) {
	useTreeView.getState().ensureSession(id);
	const connection = useApp.getState().connection;
	const active = () => connection === useApp.getState().connection && id === useApp.getState().activeSessionId;
	const sync = (immediate: boolean, join = false) => {
		if (visible() && active()) void refresh(id, resource, immediate, join);
	};
	const cancel = () => {
		if (active()) jobs.get(`${resource}:${id}`)?.cancel();
	};
	const visibility = () => {
		if (visible()) sync(true);
		else cancel();
	};
	document.addEventListener("visibilitychange", visibility);
	const unsubscribe = getClient().onSessionEvent(({ sessionId, event }) => {
		if (id !== sessionId || !active()) return;
		if (event.type === "reset") cancel();
		if (event.type === "reset" && resource === "tree") {
			selection++;
			useTreeView.setState((s) => ({ details: { ...s.details, [id]: [] }, detailFailed: false }));
		}
		sync(event.type === "reset" || event.type === "run_settled");
	});
	sync(true, true);
	return () => {
		cancel();
		unsubscribe();
		document.removeEventListener("visibilitychange", visibility);
	};
}
export function useInspectorResource(id: string | undefined, resource: Resource) {
	const connection = useApp((s) => s.connection);
	const shown = useSidePanel((s) => s.open || (resource === "tree" && inMain(id, s.mainViews)));
	useEffect(() => {
		if (id && shown && connection?.status === "connected") return watchInspector(id, resource);
	}, [id, connection, resource, shown]);
}

let requestNonce = 0;

interface TreeViewState extends Stored {
	query: string;
	setQuery(query: string): void;
	sessionId?: string;
	snapshots: Record<string, SessionTreeSummary>;
	breakdowns: Record<string, ContextBreakdownSnapshot>;
	loading: boolean;
	selectedNodeId?: string;
	selectedStepId?: string;
	/** A tool call inside the selected node; shows the call and its result together. */
	selectedToolCallId?: string;
	/** Moving between the split and expanded layouts remounts the detail drawer. */
	labelDraft?: { entryId: string; text: string };
	/** The user's choices; a turn they have not touched follows the default (the latest turn is open). */
	expandedNodeIds: Record<string, boolean>;
	focusRequest?: { sessionId: string; nodeId: string; nonce: number };
	scrollChatRequest?: { sessionId: string; entryIds: string[]; userOrdinal?: number; nonce: number };
	/** Node matching the chat scroll position. Highlight only: unlike selection it never opens the inspector. */
	scrollHighlight?: { sessionId: string; nodeId: string };

	ensureSession(sessionId: string): void;
	loadTree(sessionId: string): Promise<SessionTreeSummary | undefined>;
	details: Record<string, SessionTreeNode[]>;
	detailFailed: boolean;
	loadDetail(id: string, nodeId: string): Promise<void>;
	selectNode(nodeId?: string, stepId?: string, toolCallId?: string): void;
	clearSelection(): void;
	setNodeExpanded(nodeId: string, open: boolean): void;
	setViewMode(mode: InspectorViewMode): void;
	toggleExpandCalls(): void;
	setDrawerRatio(ratio: number): void;
	resetDrawerRatio(): void;
	setSyncWithChat(sync: boolean): void;
	toggleSyncWithChat(): void;
	requestFocusNode(sessionId: string, nodeId: string): void;
	setScrollHighlight(sessionId: string, nodeId: string | undefined): void;
	requestScrollChat(sessionId: string, entryIds: string[], userOrdinal?: number): void;
	locateEntry(sessionId: string, entryId: string): Promise<void>;
}

function dropCachedSession(id: string) {
	if (!recent.delete(id)) return;
	bookmarks.delete(id);
	anchors.delete(id);
	for (const resource of ["tree", "context"]) {
		const key = `${resource}:${id}`;
		const job = jobs.get(key);
		job?.cancel();
		// Keep the key locked if the user revisits before a late response arrives.
		if (!job?.inFlight) jobs.delete(key);
	}
	useTreeView.setState((state) => {
		const snapshots = { ...state.snapshots };
		const breakdowns = { ...state.breakdowns };
		const details = { ...state.details };
		delete snapshots[id];
		delete breakdowns[id];
		delete details[id];
		return { snapshots, breakdowns, details };
	});
}

export const useTreeView = create<TreeViewState>((set, get) => {
	const updateStored = (patch: Partial<Stored>) => {
		set(patch);
		write(get());
	};

	return {
		...read(),
		...restoreBookmark(),
		setQuery(query) {
			locationRequest++;
			const id = get().sessionId;
			if (id) anchors.delete(id);
			set({ query });
		},
		sessionId: undefined,
		snapshots: {},
		details: {},
		detailFailed: false,
		breakdowns: {},
		loading: false,

		ensureSession(sessionId) {
			if (get().sessionId === sessionId) return;
			generation++;
			selection++;
			recent.delete(sessionId);
			recent.add(sessionId);
			if (recent.size > 5) dropCachedSession(recent.values().next().value!);
			set({
				sessionId,
				loading: false,
				detailFailed: false,
				...restoreBookmark(sessionId),
			});
		},
		async loadTree(id) {
			if (useApp.getState().activeSessionId !== id || useApp.getState().connection?.status !== "connected") return;
			if (!panelVisible() && !inMain(id, useSidePanel.getState().mainViews)) return;
			get().ensureSession(id);
			const epoch = generation;
			await refresh(id, "tree", true);
			if (epoch === generation) return get().snapshots[id];
		},
		async loadDetail(id, nodeId) {
			const epoch = selection;
			const current = () =>
				epoch === selection &&
				get().sessionId === id &&
				get().selectedNodeId === nodeId &&
				useApp.getState().activeSessionId === id &&
				panelVisible();
			if (!current()) return;
			const hit = get().details[id]?.find((n) => n.id === nodeId);
			const save = (detail: SessionTreeNode) =>
				set((s) => ({
					details: {
						...s.details,
						[id]: [detail, ...(s.details[id] ?? []).filter((n) => n.id !== nodeId)].slice(0, 10),
					},
					detailFailed: false,
				}));
			if (hit) {
				if (get().details[id]?.[0] !== hit) save(hit);
				return;
			}
			if (pending?.epoch === epoch) return pending.promise;
			const client = getClient();
			set({ detailFailed: false });
			const read = async () => {
				const sessionId = await activeLoadedSessionId();
				if (!sessionId || !current()) return;
				for (let attempt = 0; attempt < 2; attempt++) {
					const node = get().snapshots[id]?.nodes.find((n) => n.id === nodeId);
					if (!node) return;
					if (!client.hasCapability("sessions.treeSummary")) {
						save(node as SessionTreeNode);
						return;
					}
					const detail = await client.request("sessions.getTreeNodeDetail", {
						sessionId,
						nodeId,
						entryIds: node.entryIds,
					});
					if (!current()) return;
					const latest = get().snapshots[id]?.nodes.find((n) => n.id === nodeId);
					if (detail && latest && sameNode(latest, detail)) {
						save(detail);
						return;
					}
					if (!attempt) {
						await get().loadTree(id);
						if (!current()) return;
					}
				}
			};
			const promise = read()
				.catch(() => undefined)
				.finally(() => {
					if (pending?.epoch === epoch) pending = undefined;
					if (current() && !get().details[id]?.some((n) => n.id === nodeId)) set({ detailFailed: true });
				});
			pending = { epoch, promise };
			return promise;
		},
		selectNode(selectedNodeId, selectedStepId, selectedToolCallId) {
			locationRequest++;
			const { selectedNodeId: node, selectedStepId: step } = get();
			if (node !== selectedNodeId) selection++;
			set({
				selectedNodeId,
				selectedStepId,
				selectedToolCallId,
				detailFailed: false,
				...(node !== selectedNodeId || step !== selectedStepId ? { labelDraft: undefined } : {}),
			});
		},

		clearSelection() {
			get().selectNode();
		},

		setNodeExpanded(nodeId, open) {
			set((s) => ({ expandedNodeIds: { ...s.expandedNodeIds, [nodeId]: open } }));
		},

		setViewMode(viewMode) {
			const id = get().sessionId;
			if (id) anchors.delete(id);
			updateStored({ viewMode });
		},

		toggleExpandCalls() {
			set({ expandedNodeIds: {} });
			updateStored({ expandCalls: !get().expandCalls });
		},

		setDrawerRatio(ratio) {
			updateStored({ drawerRatio: clampDrawerRatio(ratio) });
		},

		resetDrawerRatio() {
			updateStored({ drawerRatio: DEFAULT_DRAWER_RATIO });
		},

		setSyncWithChat(syncWithChat) {
			updateStored({ syncWithChat });
		},

		toggleSyncWithChat() {
			const syncWithChat = !get().syncWithChat;
			updateStored({ syncWithChat });
			if (!syncWithChat) set({ scrollHighlight: undefined });
		},

		setScrollHighlight(sessionId, nodeId) {
			set({ scrollHighlight: nodeId ? { sessionId, nodeId } : undefined });
		},

		requestFocusNode(sessionId, nodeId) {
			requestNonce += 1;
			set({ focusRequest: { sessionId, nodeId, nonce: requestNonce } });
		},

		requestScrollChat(sessionId, entryIds, userOrdinal) {
			const { activeSessionId, sessionStates } = useApp.getState();
			const session = sessionStates[sessionId];
			if (activeSessionId !== sessionId || !session) return;
			useSidePanel.getState().returnToChat(sessionId, session.cwd);
			requestNonce += 1;
			set({
				scrollChatRequest: {
					sessionId,
					entryIds,
					...(userOrdinal !== undefined ? { userOrdinal } : {}),
					nonce: requestNonce,
				},
			});
		},

		async locateEntry(sessionId, entryId) {
			if (useApp.getState().activeSessionId !== sessionId) return;
			useSidePanel.getState().show("tree");
			const epoch = ++locationRequest;
			const snapshot = await get().loadTree(sessionId);
			let node = findTreeNodeForEntry(snapshot, entryId);
			if (!node && snapshot) {
				const items = useApp.getState().sessionStates[sessionId]?.items ?? [];
				const idx = items.findIndex((item) => item.id === entryId || item.entryId === entryId);
				if (idx >= 0) {
					let userCount = 0;
					for (let i = 0; i <= idx; i += 1) {
						if (items[i]?.kind === "user") userCount += 1;
					}
					const ordinal = userCount - 1;
					if (ordinal >= 0) {
						const userRows = buildActiveTrajectory(snapshot).filter((row) => Boolean(row.node.userEntryId));
						node = userRows[ordinal]?.node;
					}
				}
			}
			if (!node || epoch !== locationRequest || !panelVisible()) return;
			get().setQuery("");
			get().selectNode(node.id);
			get().requestFocusNode(sessionId, node.id);
		},
	};
});

useSidePanel.subscribe((next, prev) => {
	if (prev.open && prev.tab === "tree" && (!next.open || next.tab !== "tree")) locationRequest++;
});

useApp.subscribe((next, prev) => {
	const changed = next.connection !== prev.connection;
	// Mirror removal covers both explicit deletion and local eviction. No app -> inspector import.
	if (!changed && next.sessionStates !== prev.sessionStates) {
		for (const id of recent) {
			if (prev.sessionStates[id] && !next.sessionStates[id]) dropCachedSession(id);
		}
	}
	if (!changed && next.activeSessionId === prev.activeSessionId) return;
	generation++;
	selection++;
	for (const job of jobs.values()) job.cancel();
	if (changed) {
		recent.clear();
		jobs.clear();
		bookmarks.clear();
		anchors.clear();
	} else {
		const state = useTreeView.getState();
		if (state.sessionId && recent.has(state.sessionId))
			bookmarks.set(state.sessionId, {
				selectedNodeId: state.selectedNodeId,
				selectedStepId: state.selectedStepId,
				selectedToolCallId: state.selectedToolCallId,
				labelDraft: state.labelDraft,
				expandedNodeIds: state.expandedNodeIds,
				query: state.query,
				viewMode: state.viewMode,
			});
	}
	useTreeView.setState({
		...(changed ? { snapshots: {}, breakdowns: {}, details: {} } : {}),
		sessionId: undefined,
		loading: false,
		detailFailed: false,
		focusRequest: undefined,
		scrollHighlight: undefined,
		scrollChatRequest: undefined,
		...restoreBookmark(next.activeSessionId),
	});
});
