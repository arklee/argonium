import { createEmptySessionState, type GlobalEvent, type SessionEventEnvelope } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { watchWorkspaces } from "@/gui/adapters/workspaces";
import { useApp } from "./app";
import { useSidePanel } from "./side-panel";

const sessions = Array.from({ length: 13 }, (_, i) => ({
	sessionId: String(i),
	sessionPath: String(i),
	cwd: "project",
	loaded: true,
	running: false,
	createdAt: 0,
	modifiedAt: 0,
	messageCount: 1,
	firstMessage: "hello",
}));
const connection = { status: "connected", capabilities: [] as string[], environment: { id: "test" } };
const connect = new Set<(state: typeof connection) => void>();
const globalEvents = new Set<(event: GlobalEvent) => void>();
const events = new Set<(event: SessionEventEnvelope) => void>();
const calls = vi.fn(async (method: string, { sessionId }: { sessionId: string }) => {
	if (method === "sessions.list") return { sessions };
	if (method === "sessions.attach") {
		const state = createEmptySessionState({ sessionId, sessionPath: sessionId, cwd: "project" });
		return { snapshot: { state, seq: 0 } };
	}
	return { models: [], projects: [] };
});

vi.mock("@argonium/shared", async (original) => ({
	...(await original<typeof import("@argonium/shared")>()),
	WebSocketAgentClient: class {
		connection = connection;
		request = calls;
		hasCapability = () => false;
		close() {}
		onGlobalEvent(fn: (event: GlobalEvent) => void) {
			globalEvents.add(fn);
			return () => globalEvents.delete(fn);
		}
		onConnectionChange(fn: (state: typeof connection) => void) {
			connect.add(fn);
			return () => connect.delete(fn);
		}
		onSessionEvent(fn: (event: SessionEventEnvelope) => void) {
			events.add(fn);
			return () => events.delete(fn);
		}
	},
}));

afterEach(() => {
	useApp.getState().disconnect();
	useSidePanel.setState(useSidePanel.getInitialState(), true);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function setup() {
	vi.useFakeTimers();
	vi.stubGlobal("localStorage", { getItem: () => null, setItem: vi.fn() });
	vi.stubGlobal(
		"requestAnimationFrame",
		vi.fn(() => 1),
	);
	vi.stubGlobal("cancelAnimationFrame", vi.fn());
	const app = useApp.getState;
	app().connect({ url: "ws://test", token: "test" });
	for (const listener of connect) listener(connection);
	return app;
}
it("loads the model catalog once across session changes, without probing settings tools", async () => {
	calls.mockClear();
	const app = setup();
	await app().openSession(sessions[0]!);
	await app().openSession(sessions[1]!);
	expect(calls.mock.calls.filter(([method]) => method === "models.list")).toEqual([["models.list", {}]]);
	expect(calls.mock.calls.some(([method]) => method === "tools.status")).toBe(false);
});

it("preserves a short background turn's unread marker and draft across idle eviction and reattach", async () => {
	const app = setup();
	for (const summary of sessions) await app().openSession(summary);
	useApp.setState({ composerDrafts: { "0": "unsent" } });
	for (const listener of events) {
		listener({ sessionId: "0", seq: 1, event: { type: "run_started" } });
		listener({ sessionId: "0", seq: 2, event: { type: "run_settled", aborted: false } });
		listener({ sessionId: "1", seq: 1, event: { type: "run_started" } });
	}
	expect(app().unseenSessions["0"]).toBe("completed");
	await vi.advanceTimersByTimeAsync(60);
	expect(calls).toHaveBeenCalledWith("sessions.detach", { sessionId: "0" });
	expect(app().sessionStates["0"]).toBeUndefined();
	expect(app().sessionStates["1"]).toBeDefined(); // running in the mirror, not flushed to Zustand yet
	await vi.advanceTimersByTimeAsync(100);
	expect(app().sessionStates["1"]?.status).toBe("running");
	expect(app().sessionStates["0"]).toBeUndefined();
	expect(app().unseenSessions["0"]).toBe("completed");
	await app().openSession(sessions[0]!);
	expect(app().sessionStates["0"]).toBeDefined();
	expect(app().unseenSessions["0"]).toBeUndefined();
	expect(app().composerDrafts["0"]).toBe("unsent");
});

it.each([true, false])("keeps panel navigation independent of passive events with open=%s", async (open) => {
	const stop = watchWorkspaces();
	try {
		const app = setup();
		await app().openSession(sessions[0]!);
		useSidePanel.getState().show("files");
		useSidePanel.getState().show("git");
		useSidePanel.getState().setOpen(open);
		const panel = useSidePanel.getState();
		const state = createEmptySessionState({ sessionId: "0", cwd: "project", sessionPath: "0" });
		for (const listener of events) {
			listener({ sessionId: "0", seq: 1, event: { type: "run_started" } });
			listener({ sessionId: "0", seq: 2, event: { type: "queue_updated", steering: ["steer"], followUp: [] } });
			listener({ sessionId: "0", seq: 3, event: { type: "reset", state } });
		}
		for (const listener of globalEvents) {
			listener({ type: "session_requested", fromSessionId: "0", sessionPath: "1" });
			listener({ type: "terminals_changed", cwd: "project" });
			listener({ type: "fs_changed", directories: ["project"] });
		}
		await vi.advanceTimersByTimeAsync(150);
		expect(app().activeSessionId).toBe("0");
		expect(useSidePanel.getState()).toBe(panel);
		await app().openSession(sessions[1]!);
		const b = useSidePanel.getState();
		expect(b).toMatchObject({ open: false, tabs: [] });
		for (const listener of events) listener({ sessionId: "0", seq: 4, event: { type: "run_settled", aborted: false } });
		expect(useSidePanel.getState()).toBe(b);
		await app().openSession(sessions[0]!);
		expect(useSidePanel.getState()).toMatchObject({ open, tabs: panel.tabs, selected: "git" });
	} finally {
		stop();
	}
});

it("a slower attach cannot replace the workspace the user selected last", async () => {
	const stop = watchWorkspaces();
	try {
		const app = setup();
		let release!: () => void;
		const wait = new Promise<void>((r) => {
			release = r;
		});
		const request = calls.getMockImplementation()!;
		calls.mockImplementationOnce(async (method, params) => {
			await wait;
			return request(method, params);
		});
		const late = app().openSession(sessions[0]!);
		await app().openSession(sessions[1]!);
		useSidePanel.getState().show("git");
		const panel = useSidePanel.getState();
		release();
		await late;
		expect(app().activeSessionId).toBe("1");
		expect(useSidePanel.getState()).toBe(panel);
	} finally {
		stop();
	}
});

it("drops developer snapshots and scheduled frames before reconnecting as a member", async () => {
	const app = setup();
	await app().openSession(sessions[0]!);
	for (const listener of events) listener({ sessionId: "0", seq: 1, event: { type: "run_started" } });
	calls.mockClear();
	for (const listener of connect) listener({ ...connection, capabilities: ["collaboration.member"] });
	await vi.advanceTimersByTimeAsync(200);
	expect(app().memberView).toBe(true);
	expect(app().sessionStates).toEqual({});
	expect(app().activeSessionId).toBeUndefined();
	expect(calls.mock.calls.map(([name]) => name)).not.toContain("sessions.attach");
});
