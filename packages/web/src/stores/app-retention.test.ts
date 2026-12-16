import { createEmptySessionState, type SessionEventEnvelope } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { useApp } from "./app";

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
const connection = { status: "connected", capabilities: [], environment: { id: "test" } };
const connect = new Set<(state: typeof connection) => void>();
const events = new Set<(event: SessionEventEnvelope) => void>();
const calls = vi.fn(async (method: string, { sessionId }: { sessionId: string }) => {
	if (method === "sessions.list") return { sessions };
	if (method === "sessions.attach") {
		const state = createEmptySessionState({ sessionId, sessionPath: sessionId, cwd: "project" });
		return { snapshot: { state, seq: 0 } };
	}
	return { models: [], projects: [], status: { tools: [] } };
});

vi.mock("@argonium/shared", async (original) => ({
	...(await original<typeof import("@argonium/shared")>()),
	WebSocketAgentClient: class {
		connection = connection;
		request = calls;
		hasCapability = () => false;
		close() {}
		onGlobalEvent = () => () => {};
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
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("preserves a short background turn's unread marker and draft across idle eviction and reattach", async () => {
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
