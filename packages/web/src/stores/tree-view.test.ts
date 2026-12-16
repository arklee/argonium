import type { EnvironmentInfo, SessionState, SessionTreeNode, SessionTreeSummary } from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { inspectorAnchor, rememberInspectorAnchor, useTreeView, watchInspector } from "./tree-view";

type Listener = (message: { sessionId: string; event: { type: string } }) => void;
const { request, capability, listeners, breakdown } = vi.hoisted(() => ({
	request: vi.fn(),
	capability: vi.fn(),
	listeners: new Set<Listener>(),
	breakdown: vi.fn(),
}));
vi.mock("@/stores/app", async () => {
	const { create } = await import("zustand");
	const useApp = create(() => ({ activeSessionId: "s", sessionStates: {}, getContextBreakdown: breakdown }));
	return {
		useApp,
		activeLoadedSessionId: async () => useApp.getState().activeSessionId,
		getClient: () => ({
			request,
			hasCapability: capability,
			onSessionEvent: (fn: Listener) => {
				listeners.add(fn);
				return () => listeners.delete(fn);
			},
		}),
	};
});

function node(id: string, entryIds = [id]): SessionTreeNode {
	return {
		id,
		parentId: null,
		childIds: [],
		kind: "turn",
		entryIds,
		headEntryId: id,
		tailEntryId: entryIds.at(-1)!,
		timestamp: 0,
		toolCallCount: 0,
		llmCallCount: 0,
		steps: entryIds.map((entryId) => ({ entryId, timestamp: 0, kind: "user", preview: id })),
		isActiveLeaf: true,
		isOnActivePath: true,
	};
}
function tree(...nodes: SessionTreeNode[]): SessionTreeSummary {
	return {
		sessionId: "s",
		nodes,
		rootIds: nodes.map((n) => n.id),
		activeLeafId: nodes[0]?.id ?? null,
		branchCount: nodes.length,
	};
}
function emit(type: string) {
	for (const listener of listeners) listener({ sessionId: "s", event: { type } });
}
function hidden(value: boolean) {
	Object.assign(document, { hidden: value });
	document.dispatchEvent(new Event("visibilitychange"));
}
function defer<T>() {
	let release!: (value: T) => void;
	const promise = new Promise<T>((resolve) => {
		release = resolve;
	});
	return { promise, release };
}
const tick = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const view = useTreeView.getState;
const summary = "sessions.getTreeSummary";
const detail = "sessions.getTreeNodeDetail";
const connect = () =>
	useApp.setState({
		connection: { status: "connected", environment: {} as EnvironmentInfo, capabilities: ["sessions.tree"] },
		activeSessionId: "s",
		sessionStates: {},
	});

beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("document", new EventTarget());
	useSidePanel.setState({ open: true, tab: "tree" });
	connect();
	capability.mockReturnValue(true);
	request.mockResolvedValue(tree(node("a")));
	breakdown.mockResolvedValue({ percent: 1 });
});
afterEach(() => {
	listeners.clear();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.resetAllMocks();
});

it("throttles each mounted resource, flushes urgent events and suspends hidden reads", async () => {
	const stop = watchInspector("s", "tree");
	await tick();
	expect(request).toHaveBeenCalledExactlyOnceWith(summary, { sessionId: "s" });
	expect(breakdown).not.toHaveBeenCalled();
	const close = watchInspector("s", "context");
	await tick();
	for (let i = 0; i < 50; i++) emit("assistant_delta");
	await tick(349);
	expect(request).toHaveBeenCalledTimes(1);
	expect(breakdown).toHaveBeenCalledTimes(1);
	await tick(1);
	expect(request).toHaveBeenCalledTimes(2);
	expect(breakdown).toHaveBeenCalledTimes(2);
	emit("run_settled");
	await tick();
	expect(request).toHaveBeenCalledTimes(3);
	expect(breakdown).toHaveBeenCalledTimes(3);
	emit("assistant_delta");
	hidden(true);
	emit("reset");
	await tick(500);
	expect(request).toHaveBeenCalledTimes(3);
	expect(breakdown).toHaveBeenCalledTimes(3);
	hidden(false);
	await tick();
	expect(request).toHaveBeenCalledTimes(4);
	expect(breakdown).toHaveBeenCalledTimes(4);
	close();
	emit("reset");
	await tick();
	expect(request).toHaveBeenCalledTimes(5);
	expect(breakdown).toHaveBeenCalledTimes(4);
	stop();
	emit("run_settled");
	await tick(500);
	expect(request).toHaveBeenCalledTimes(5);
});

it("coalesces locate and mount, queues one fresh read after a mutation, and drops pre-reset data", async () => {
	const pending = defer<SessionTreeSummary>();
	const updated = defer<SessionTreeSummary>();
	request.mockReturnValueOnce(pending.promise).mockReturnValueOnce(updated.promise);
	const located = view().locateEntry("s", "target");
	await tick();
	const stop = watchInspector("s", "tree");
	emit("reset");
	const refresh = view().loadTree("s");
	await tick(500);
	expect(request).toHaveBeenCalledTimes(1);
	pending.release(tree(node("old")));
	await tick();
	expect(request).toHaveBeenCalledTimes(2);
	expect(view().snapshots.s).toBeUndefined();
	updated.release(tree(node("new", ["new", "target"])));
	await located;
	expect((await refresh)?.nodes[0]?.id).toBe("new");
	expect(view().focusRequest?.nodeId).toBe("new");
	stop();
});

it("ignores old sessions, connections and out-of-order node selections", async () => {
	const stale = defer<SessionTreeSummary>();
	const oldContext = defer<unknown>();
	request.mockReturnValueOnce(stale.promise);
	breakdown.mockReturnValueOnce(oldContext.promise);
	const stop = watchInspector("s", "context");
	const first = view().loadTree("s");
	await tick();
	useApp.setState({ activeSessionId: "z" });
	stale.release(tree(node("stale")));
	oldContext.release({ percent: 50 });
	await first;
	expect(view().snapshots.s).toBeUndefined();
	expect(view().breakdowns.s).toBeUndefined();
	stop();
	const old = defer<SessionTreeSummary>();
	request.mockReturnValueOnce(old.promise).mockResolvedValueOnce(tree(node("a"), node("b")));
	useApp.setState({ activeSessionId: "s" });
	const second = view().loadTree("s");
	await tick();
	connect();
	await view().loadTree("s");
	old.release(tree(node("stale")));
	await second;
	expect(view().snapshots.s?.nodes.map((n) => n.id)).toEqual(["a", "b"]);
	const a = defer<SessionTreeNode>();
	request.mockReturnValueOnce(a.promise).mockResolvedValueOnce(node("b"));
	view().selectNode("a");
	const pending = view().loadDetail("s", "a");
	await tick();
	view().selectNode("b");
	await view().loadDetail("s", "b");
	a.release(node("a"));
	await pending;
	expect(view().details.s).toEqual([node("b")]);
	connect();
	expect(view().details).toEqual({});
	expect(view().snapshots).toEqual({});
});

it("keeps the selection, filter, outline and scroll anchor with the session, not the connection", () => {
	view().ensureSession("s");
	view().selectNode("a", "step", "tool");
	view().setNodeExpanded("a", true);
	view().setQuery("inspect");
	view().setViewMode("outline");
	rememberInspectorAnchor("s", "a", 8);
	useApp.setState({ activeSessionId: "b" });
	view().ensureSession("b");
	expect(view().selectedNodeId).toBeUndefined();
	expect(view().query).toBe("");
	view().setViewMode("trajectory");
	view().selectNode("b");
	rememberInspectorAnchor("s", "stale", 0);
	useApp.setState({ activeSessionId: "s" });
	view().ensureSession("s");
	expect(view()).toMatchObject({
		selectedNodeId: "a",
		selectedStepId: "step",
		selectedToolCallId: "tool",
		expandedNodeIds: { a: true },
		query: "inspect",
		viewMode: "outline",
	});
	expect(inspectorAnchor("s")).toEqual({ nodeId: "a", offset: 8 });
	connect();
	view().ensureSession("s");
	expect(inspectorAnchor("s")).toBeUndefined();
	expect(view().selectedNodeId).toBeUndefined();
	expect(view().query).toBe("");
});

it("does not let a late locate steal focus after closing and reopening the panel", async () => {
	const pending = defer<SessionTreeSummary>();
	request.mockReturnValueOnce(pending.promise);
	const locate = view().locateEntry("s", "a");
	await tick();
	useSidePanel.getState().setOpen(false);
	useSidePanel.getState().show("tree");
	pending.release(tree(node("a")));
	await locate;
	expect(view().selectedNodeId).toBeUndefined();
	expect(view().focusRequest).toBeUndefined();
});

it("does not retry a mismatch after the drawer is hidden", async () => {
	await view().loadTree("s");
	view().selectNode("a");
	const stale = defer<null>();
	request.mockReturnValueOnce(stale.promise);
	const pending = view().loadDetail("s", "a");
	await tick();
	useSidePanel.setState({ open: false });
	stale.release(null);
	await pending;
	await view().loadTree("s");
	expect(request.mock.calls.map((c) => c[0])).toEqual([summary, detail]);
});

it("loads only selected details, deduplicates readers and retries an entry mismatch once", async () => {
	const next = node("a", ["a", "new"]);
	request
		.mockResolvedValueOnce(tree(node("a")))
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(tree(next))
		.mockResolvedValueOnce(next);
	await view().loadTree("s");
	view().toggleExpandCalls();
	view().setNodeExpanded("a", true);
	await view().loadDetail("s", "a");
	expect(request).toHaveBeenCalledTimes(1);
	view().selectNode("a");
	await Promise.all([view().loadDetail("s", "a"), view().loadDetail("s", "a")]);
	expect(request.mock.calls.map((c) => c[0])).toEqual([summary, detail, summary, detail]);
	expect(request).toHaveBeenLastCalledWith(detail, { sessionId: "s", nodeId: "a", entryIds: ["a", "new"] });
	expect(view().details.s).toEqual([next]);
	await view().loadTree("s");
	expect(view().details.s).toEqual([]);
	request
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(tree(node("a")))
		.mockResolvedValueOnce(null);
	await view().loadDetail("s", "a");
	expect(view().detailFailed).toBe(true);
	expect(request).toHaveBeenCalledTimes(8);
});

it("shares a five-session LRU, keeps the ten most recent details, and releases detached sessions", async () => {
	const nodes = Array.from({ length: 11 }, (_, i) => node(String(i)));
	request.mockImplementation(async (method, params) => (method === summary ? tree(...nodes) : node(params.nodeId)));
	for (const id of ["a", "b", "c", "d", "e", "a", "s"]) {
		useApp.setState({ activeSessionId: id });
		const close = watchInspector(id, "context");
		await view().loadTree(id);
		close();
	}
	expect(Object.keys(view().snapshots)).toEqual(["a", "c", "d", "e", "s"]);
	expect(Object.keys(view().breakdowns)).toEqual(Object.keys(view().snapshots));
	for (const id of [...nodes.slice(0, 10).map((n) => n.id), "0", "10"]) {
		view().selectNode(id);
		await view().loadDetail("s", id);
	}
	expect(view().details.s?.map((n) => n.id)).toEqual(["10", "0", "9", "8", "7", "6", "5", "4", "3", "2"]);
	useApp.setState({ sessionStates: { s: {} as SessionState } });
	useApp.setState({ activeSessionId: "a", sessionStates: {} });
	expect(view().details.s).toBeUndefined();
	expect(view().breakdowns.s).toBeUndefined();
	expect(view().snapshots.s).toBeUndefined();
});

it("uses the original full tree as detail without new methods on an older backend", async () => {
	capability.mockReturnValue(false);
	const full = node("a");
	full.steps[0]!.fullText = "full";
	request.mockResolvedValue(tree(full));
	await view().loadTree("s");
	view().selectNode("a");
	await view().loadDetail("s", "a");
	expect(request).toHaveBeenCalledExactlyOnceWith("sessions.getTree", { sessionId: "s" });
	expect(view().details.s?.[0]?.steps[0]?.fullText).toBe("full");
});

it("resets per-node overrides on toggleExpandCalls, clamps drawerRatio, and keeps userOrdinal", () => {
	view().ensureSession("s");
	const before = view().expandCalls;
	view().setNodeExpanded("a", false);
	expect(view().expandedNodeIds).toEqual({ a: false });
	view().toggleExpandCalls();
	expect(view().expandCalls).toBe(!before);
	expect(view().expandedNodeIds).toEqual({});

	view().setDrawerRatio(0.95);
	expect(view().drawerRatio).toBe(0.75);
	view().setDrawerRatio(0.05);
	expect(view().drawerRatio).toBe(0.25);
	view().resetDrawerRatio();
	expect(view().drawerRatio).toBe(0.55);

	useApp.setState({ sessionStates: { s: { sessionId: "s", cwd: "/repo" } as SessionState } });
	view().requestScrollChat("s", ["e1"], 2);
	expect(view().scrollChatRequest).toMatchObject({ sessionId: "s", entryIds: ["e1"], userOrdinal: 2 });
});

it("falls back to user-turn ordinal in locateEntry for live items without entryId", async () => {
	const t1 = { ...node("t1", ["e1"]), userEntryId: "e1", isActiveLeaf: false };
	const t2 = { ...node("t2", ["e2"]), parentId: "t1", userEntryId: "e2", isActiveLeaf: true };
	request.mockResolvedValueOnce(tree(t1, t2));
	useApp.setState({
		sessionStates: {
			s: {
				sessionId: "s",
				cwd: "/repo",
				items: [
					{ kind: "user", id: "live-1", text: "first", imageCount: 0, timestamp: 1 },
					{ kind: "user", id: "live-2", text: "second", imageCount: 0, timestamp: 2 },
				],
			} as SessionState,
		},
	});
	await view().locateEntry("s", "live-2");
	expect(view().selectedNodeId).toBe("t2");
	expect(view().focusRequest?.nodeId).toBe("t2");
});
