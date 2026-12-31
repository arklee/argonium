import {
	type ClientSync,
	createEmptySessionState,
	type GlobalEvent,
	type SessionEventEnvelope,
	type SessionSummary,
} from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { watchWorkspaces } from "@/gui/adapters/workspaces";
import { reserveVoiceSession, returnToVoiceSession, useApp } from "./app";
import { useSidePanel } from "./side-panel";
import { useUsers } from "./users";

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
const connection = { status: "connected", capabilities: ["audio.live"], environment: { id: "test" } };
const connect = new Set<(state: typeof connection) => void>();
const globalEvents = new Set<(event: GlobalEvent) => void>();
const events = new Set<(event: SessionEventEnvelope) => void>();
let sync: Pick<ClientSync, "onSessions"> | undefined;
const calls = vi.fn(async (method: string, { sessionId }: { sessionId: string }) => {
	if (method === "sessions.list") return { sessions };
	if (method === "users.list") return { users: [] };
	if (method === "sessions.attach") {
		const state = createEmptySessionState({ sessionId, sessionPath: sessionId, cwd: "project" });
		return { snapshot: { state, seq: 0 } };
	}
	return { models: [], projects: [] };
});

vi.mock("@argonium/shared", async (original) => ({
	...(await original<typeof import("@argonium/shared")>()),
	WebSocketAgentClient: class {
		get sync() {
			return sync;
		}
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
	sync = undefined;
	connection.capabilities = ["audio.live"];
	useApp.getState().disconnect();
	useSidePanel.setState(useSidePanel.getInitialState(), true);
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

it("uses live summaries, ignores a stale manual refresh and stops listening on role change", async () => {
	const stop = vi.fn();
	let push!: (sessions: SessionSummary[]) => void;
	sync = {
		onSessions(listener) {
			push = listener;
			listener(sessions.slice(0, 1));
			return stop;
		},
	};
	calls.mockClear();
	const app = setup();
	expect(app().sessions).toEqual(sessions.slice(0, 1));
	for (const listener of globalEvents) listener({ type: "sessions_changed" });
	await vi.advanceTimersByTimeAsync(200);
	expect(calls.mock.calls.map(([method]) => method)).not.toContain("sessions.list");

	const pending = app().refreshSessions();
	push(sessions.slice(1));
	await pending;
	expect(app().sessions).toEqual(sessions.slice(1));
	await app().refreshSessions();
	expect(app().sessions).toEqual(sessions);

	for (const listener of connect) listener({ ...connection, capabilities: ["collaboration.member"] });
	expect(stop).toHaveBeenCalledTimes(1);
	push(sessions);
	expect(app().sessions).toEqual([]);
});

it("allows dictation alone, keeps a blank origin on Welcome and excludes live calls in both directions", async () => {
	connection.capabilities = ["audio.transcribe"];
	const app = setup();
	await app().openSession(sessions[0]!);
	expect(reserveVoiceSession("0", new AbortController())).toBe(false);
	const mic = new AbortController();
	expect(reserveVoiceSession("0", mic, "audio.transcribe")).toBe(true);
	await app().openSession(sessions[1]!);
	connection.capabilities.push("audio.live");
	expect(reserveVoiceSession("1", new AbortController())).toBe(false);
	expect(reserveVoiceSession("1", new AbortController(), "audio.transcribe")).toBe(false);
	app().clearActiveSession();
	expect(mic.signal.aborted).toBe(false);
	returnToVoiceSession();
	expect(app().activeSessionId).toBe("0");
	mic.abort();
	const call = new AbortController();
	expect(reserveVoiceSession("0", call)).toBe(true);
	expect(reserveVoiceSession("0", new AbortController(), "audio.transcribe")).toBe(false);
	call.abort();
	expect(app().voiceCapability).toBeUndefined();
});

it("reopens an unlisted blank draft on New session after background transcription", async () => {
	const app = setup();
	await app().openSession({ ...sessions[0]!, sessionId: "blank", messageCount: 0 });
	await app().openSession(sessions[1]!);
	useApp.setState({ dictationDrafts: { blank: { text: "hello", cwd: "project", environmentId: "test" } } });
	app().clearActiveSession();
	await app().newSession();
	expect(app().activeSessionId).toBe("blank");
});

it("clears queued transcription on saved session removal or account change, not on blank disappearance", async () => {
	const app = setup();
	await app().refreshSessions();
	const draft = { text: "hello", cwd: "project", environmentId: "test" };
	useApp.setState({ dictationDrafts: { "0": draft, blank: draft } });
	useApp.setState({ sessions: sessions.slice(1) });
	expect(app().dictationDrafts).toEqual({ blank: draft });
	useUsers.setState({
		loaded: true,
		users: [{ id: "other", current: true, admin: true, name: "Other", createdAt: 0, deviceCount: 1, projects: [] }],
	});
	expect(app().dictationDrafts).toEqual({});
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
it("keeps one voice origin through navigation, welcome and trim, returning without a new attach", async () => {
	const app = setup();
	await app().openSession(sessions[0]!);
	const call = new AbortController();
	expect(reserveVoiceSession("0", call)).toBe(true);
	for (const summary of sessions.slice(1)) await app().openSession(summary);
	expect(reserveVoiceSession("12", new AbortController())).toBe(false);
	app().clearActiveSession();
	await vi.advanceTimersByTimeAsync(100);
	expect(app().activeSessionId).toBeUndefined();
	expect(app().voiceSessionId).toBe("0");
	expect(app().sessionStates["0"]).toBeDefined();
	expect(app().sessionStates["1"]).toBeUndefined();
	calls.mockClear();
	returnToVoiceSession();
	expect(app().activeSessionId).toBe("0");
	expect(calls).not.toHaveBeenCalled();
	expect(call.signal.aborted).toBe(false);
	for (const summary of sessions.slice(1)) await app().openSession(summary);
	call.abort();
	expect(app().voiceSessionId).toBeUndefined();
	await vi.advanceTimersByTimeAsync(100);
	expect(app().sessionStates["0"]).toBeUndefined();
	expect(app().activeSessionId).toBe("12");
});

it("only treats a missing voice origin as remote deletion after it has appeared as saved", async () => {
	const app = setup();
	const blank = { ...sessions[0]!, sessionId: "blank", sessionPath: "blank", messageCount: 0, firstMessage: "" };
	await app().openSession(blank);
	const call = new AbortController();
	expect(reserveVoiceSession(blank.sessionId, call)).toBe(true);
	await app().openSession(sessions[1]!);
	await app().refreshSessions();
	calls.mockResolvedValueOnce({ sessions: [...sessions, blank] });
	await app().refreshSessions();
	await app().refreshSessions();
	expect(call.signal.aborted).toBe(false);

	calls.mockResolvedValueOnce({ sessions: [...sessions, { ...blank, messageCount: 1 }] });
	await app().refreshSessions();
	expect(call.signal.aborted).toBe(false);
	for (const listener of globalEvents) listener({ type: "sessions_changed" });
	await vi.advanceTimersByTimeAsync(110);
	expect(call.signal.aborted).toBe(true);
	expect(app().voiceSessionId).toBeUndefined();
	expect(app().activeSessionId).toBe("1");
});

const revoked = ["disconnect", "delete", "readOnly", "identity", "unload"];
it.each([
	...revoked.map((reason) => ({ reason, capability: "audio.live" as const })),
	...[...revoked, "syncing"].map((reason) => ({ reason, capability: "audio.transcribe" as const })),
])("ends a background $capability reservation on $reason", async ({ reason, capability }) => {
	const app = setup();
	await app().openSession(sessions[0]!);
	const call = new AbortController();
	connection.capabilities.push("audio.transcribe");
	expect(reserveVoiceSession("0", call, capability)).toBe(true);
	await app().openSession(sessions[1]!);
	if (reason === "disconnect") app().disconnect();
	else if (reason === "syncing") useApp.setState({ syncingSessions: { "0": true } });
	else if (reason === "delete") await app().deleteSession(sessions[0]!);
	else if (reason === "identity")
		useUsers.setState({
			loaded: true,
			users: [{ id: "other", current: true, admin: true, name: "Other", createdAt: 0, deviceCount: 1, projects: [] }],
		});
	else if (reason === "unload") {
		for (const listener of globalEvents) listener({ type: "session_unloaded", sessionId: "0" });
	} else
		useApp.setState(({ sessionStates }) => ({
			sessionStates: { ...sessionStates, "0": { ...sessionStates["0"]!, readOnly: true } },
		}));
	expect(call.signal.aborted).toBe(true);
	expect(app().voiceSessionId).toBeUndefined();
});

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

it("keeps capture on unrelated worker loss and refreshes primary services after recovery", async () => {
	const app = setup();
	await app().openSession(sessions[0]!);
	const call = new AbortController();
	expect(reserveVoiceSession("0", call)).toBe(true);
	function worker(slot: number, ready: boolean) {
		for (const listener of globalEvents)
			listener({ type: "worker_changed", worker: { slot, ready, generation: "next" } });
	}
	calls.mockClear();
	worker(1, false);
	worker(1, true);
	expect(call.signal.aborted).toBe(false);
	expect(calls.mock.calls.map(([method]) => method)).toEqual(["projects.list"]);
	worker(0, false);
	expect(call.signal.aborted).toBe(true);
	worker(0, true);
	expect(calls.mock.calls.map(([method]) => method)).toContain("models.list");
});
