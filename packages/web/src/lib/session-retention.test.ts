import { createEmptySessionState, type SessionState, type SessionSummary } from "@argonium/shared";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { type CacheView, SessionRetention } from "./session-retention";
import { clearTranscriptCache, readingPosition, rememberPosition, transcriptCache } from "./transcript/cache";

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
	clearTranscriptCache();
});

function setup(view: Partial<CacheView> = {}) {
	const states = new Map<string, SessionState>();
	const summaries: SessionSummary[] = [];
	const opening = new Set<string>();
	const syncing = new Set<string>();
	const context = { connected: true, globalClients: {}, ...view };
	const detach = vi.fn(async (id: string) => {
		states.delete(id);
		cache.forget(id);
	});
	const cache = new SessionRetention(
		{
			get: (id) => states.get(id),
			detach,
			isOpening: (id) => opening.has(id),
			isSyncing: (id) => syncing.has(id),
		},
		() => context,
	);
	function add(id: string, overrides?: Partial<SessionState>) {
		const init = { sessionId: id, cwd: "project", sessionPath: `/${id}` };
		states.set(id, { ...createEmptySessionState(init), ...overrides });
		summaries.push({
			...init,
			firstMessage: "message",
			messageCount: 1,
			createdAt: 0,
			modifiedAt: 0,
			loaded: true,
			running: false,
		});
		cache.touch(id);
	}
	function fill() {
		for (let i = 0; i < 10; i++) add(String(i));
		cache.listed(summaries);
	}
	return { cache, context, add, fill, detach, states, opening, syncing, summaries };
}

it("trims in visit order using the latest state, excluding protected sessions from the idle count", () => {
	const { cache, add, fill, detach, states, opening, syncing, summaries } = setup({
		activeSessionId: "active",
		sendingId: "sending",
	});
	for (const id of ["active", "sending", "opening", "syncing", "stale", "writing", "old", "visited", "unsaved"])
		add(id);
	summaries.at(-1)!.messageCount = 0;
	add("pathless", { sessionPath: undefined });
	add("waiting", {
		pendingInteractions: [
			{ id: "ask", createdAt: 0, kind: "tool_approval", toolCallId: "tool", toolName: "write", args: {} },
		],
	});
	add("retry", { retry: { attempt: 1, maxAttempts: 2, errorMessage: "retry" } });
	add("compact", { compacting: true });
	add("queue", { queue: { followUp: ["next"], steering: [] } });
	opening.add("opening");
	syncing.add("syncing");
	const release = cache.hold("writing");
	fill();
	cache.touch("visited");
	states.get("stale")!.status = "running";
	vi.runAllTimers();
	expect(detach.mock.calls.flat()).toEqual(["old", "0"]);
	release();
	vi.runAllTimers();
	expect(detach).toHaveBeenLastCalledWith("writing");
});

it("preserves visible children and parents, active subagent hosts and the last settings host", () => {
	const { add, fill, detach, context, cache } = setup();
	add("parent");
	add("child", { readOnly: true, parentSessionId: "parent" });
	const release = cache.hold("child");
	add("host", {
		subagents: [
			{
				id: "job",
				handle: "job",
				agent: "agent",
				description: "",
				prompt: "",
				origin: "tool",
				mode: "background",
				status: "queued",
				round: 1,
				inheritContext: false,
				createdAt: 0,
			},
		],
	});
	const extensionClients = { example: { moduleHash: "module", contributes: [] } };
	add("older", { extensionClients });
	add("newer", { extensionClients });
	fill();
	vi.runAllTimers();
	expect(detach.mock.calls.flat()).toEqual(["older"]);
	context.globalClients = extensionClients;
	cache.schedule();
	vi.runAllTimers();
	expect(detach).toHaveBeenLastCalledWith("newer");
	release();
	vi.runAllTimers();
	expect(detach.mock.calls.flat()).toEqual(["older", "newer", "parent", "child"]);
});

it("applies the soft byte budget even to fewer than ten idle states, never during disconnect", () => {
	const { cache, add, summaries, states, context } = setup({ connected: false });
	const text = "a".repeat(1024 * 1024);
	for (const id of ["old", "new"]) add(id, { extensionStates: { results: Array(33).fill(text) } });
	cache.listed(summaries);
	vi.runAllTimers();
	expect(states.size).toBe(2);
	context.connected = true;
	cache.schedule();
	vi.runAllTimers();
	expect([...states.keys()]).toEqual(["new"]);
	add("other", { extensionStates: { results: Array(65).fill(text) } });
	cache.listed(summaries);
	cache.dispose();
	vi.runAllTimers();
	expect(states.size).toBe(2);
});

it("bounds transcript views separately and clears confirmed deletions or backend changes", () => {
	const first = transcriptCache("first");
	const second = transcriptCache("second");
	for (let i = 0; i < 18; i++) transcriptCache(String(i));
	expect(transcriptCache("first")).toBe(first);
	transcriptCache("extra");
	expect(transcriptCache("second")).not.toBe(second);
	clearTranscriptCache("first");
	expect(transcriptCache("first")).not.toBe(first);
	const other = transcriptCache("other");
	clearTranscriptCache();
	expect(transcriptCache("other")).not.toBe(other);
});

it("keeps lightweight reading positions past height eviction, not deletion or a backend switch", () => {
	const position = { key: "item-u", offset: 23 };
	rememberPosition("a", transcriptCache("a"), position);
	for (let i = 0; i < 21; i++) transcriptCache(String(i));
	expect(readingPosition("a")).toEqual(position);
	const view = transcriptCache("a");
	clearTranscriptCache("a");
	rememberPosition("a", view, position);
	expect(readingPosition("a")).toBeUndefined();
	rememberPosition("b", transcriptCache("b"), position);
	clearTranscriptCache();
	expect(readingPosition("b")).toBeUndefined();
});
