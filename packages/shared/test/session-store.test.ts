import { describe, expect, it } from "vitest";
import { type AgentClient, AgentClientError, type ConnectionState } from "../src/client.ts";
import type {
	GlobalEvent,
	MethodName,
	MethodParams,
	MethodResult,
	SessionEventEnvelope,
	SessionSnapshot,
	WorkerState,
} from "../src/protocol.ts";
import { createEmptySessionState } from "../src/reducer.ts";
import { SessionMirror } from "../src/session-store.ts";

const sessionId = "s1";
const sessionPath = "/project/s1.jsonl";
const connected: Extract<ConnectionState, { status: "connected" }> = {
	status: "connected",
	capabilities: [],
	environment: {
		id: "test",
		name: "Test backend",
		hostname: "localhost",
		platform: "linux",
		homeDir: "/home/test",
		argonVersion: "test",
		piVersion: "test",
		sandbox: { supported: false },
	},
};

class FakeAgentClient implements AgentClient {
	connection: ConnectionState = connected;
	hasCapability(): boolean {
		return false;
	}
	readonly calls: Array<{ method: MethodName; params: unknown }> = [];
	private readonly responses: Array<() => unknown> = [];
	private readonly sessionListeners = new Set<(event: SessionEventEnvelope) => void>();
	private readonly gapListeners = new Set<() => void>();
	private readonly globalListeners = new Set<(event: GlobalEvent) => void>();
	private readonly connectionListeners = new Set<(state: ConnectionState) => void>();

	respond<M extends MethodName>(method: M, response: MethodResult<M> | Error): void {
		this.responses.push(() => {
			expect(this.calls.at(-1)?.method).toBe(method);
			if (response instanceof Error) throw response;
			return response;
		});
	}

	async request<M extends MethodName>(method: M, params: MethodParams<M>): Promise<MethodResult<M>> {
		this.calls.push({ method, params });
		const respond = this.responses.shift();
		if (!respond) throw new Error(`Unexpected request: ${method}`);
		return respond() as MethodResult<M>;
	}

	onSessionEvent(listener: (event: SessionEventEnvelope) => void): () => void {
		this.sessionListeners.add(listener);
		return () => this.sessionListeners.delete(listener);
	}

	onSessionGap(listener: () => void) {
		this.gapListeners.add(listener);
		return () => this.gapListeners.delete(listener);
	}

	gap() {
		for (const listener of this.gapListeners) listener();
	}

	onConnectionChange(listener: (state: ConnectionState) => void): () => void {
		this.connectionListeners.add(listener);
		return () => this.connectionListeners.delete(listener);
	}

	onTerminalEvent(): () => void {
		return () => {};
	}
	onGlobalEvent(listener: (event: GlobalEvent) => void): () => void {
		this.globalListeners.add(listener);
		return () => this.globalListeners.delete(listener);
	}

	emitGlobal(event: GlobalEvent): void {
		if (event.type === "worker_changed" && this.connection.status === "connected" && this.connection.workers) {
			this.connection.workers = this.connection.workers.map((worker) =>
				worker.slot === event.worker.slot ? event.worker : worker,
			);
		}
		for (const listener of this.globalListeners) listener(event);
	}

	close(): void {
		this.setConnection({ status: "disconnected", reason: "Test disconnect" });
	}

	reconnect(instanceId?: string, workers?: WorkerState[], capabilities: string[] = []): void {
		this.setConnection({ ...connected, instanceId, workers, capabilities });
	}

	emit(event: SessionEventEnvelope): void {
		for (const listener of this.sessionListeners) listener(event);
	}

	private setConnection(state: ConnectionState): void {
		this.connection = state;
		for (const listener of this.connectionListeners) listener(state);
	}
}

function snapshot(seq: number, name = "Initial session"): SessionSnapshot {
	return { seq, state: { ...createEmptySessionState({ sessionId, sessionPath, cwd: "/project" }), name } };
}

function rename(seq: number, name: string): SessionEventEnvelope {
	return { sessionId, seq, event: { type: "name_changed", name } };
}

describe("paged mirrors", () => {
	const user = (id: string) => ({ kind: "user" as const, id, text: id, timestamp: 1, imageCount: 0 });
	const page = { items: [user("u1")], tools: {} };
	async function paged() {
		const client = new FakeAgentClient();
		client.hasCapability = () => true;
		const mirror = new SessionMirror(client, { paged: true });
		const initial = snapshot(2);
		initial.state.items = [user("u2")];
		initial.state.history = { before: "u2", remaining: 1 };
		client.respond("sessions.attach", { snapshot: initial });
		await mirror.attach(sessionId);
		expect(client.calls[0]?.params).toEqual({ sessionId, paged: true });
		return { client, mirror };
	}

	it("uses full snapshots when the server does not advertise paging", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client, { paged: true });
		client.respond("sessions.attach", { snapshot: snapshot(2) });
		await mirror.attach(sessionId);
		expect(client.calls[0]?.params).toEqual({ sessionId });
		expect(await mirror.loadEarlier(sessionId)).toBe(false);
	});

	it("coalesces page reads without losing live events or consuming a seq", async () => {
		const { client, mirror } = await paged();
		client.respond("sessions.history", page);
		const reads = [mirror.loadEarlier(sessionId), mirror.loadEarlier(sessionId)];
		client.emit({ sessionId, seq: 3, event: { type: "item_added", item: user("u3") } });
		expect(await Promise.all(reads)).toEqual([true, true]);
		expect(client.calls).toHaveLength(2);
		client.emit(rename(4, "after"));
		expect(mirror.get(sessionId)).toMatchObject({ items: [user("u1"), user("u2"), user("u3")], name: "after" });
		expect(await mirror.loadEarlier(sessionId)).toBe(false);
	});

	it("ignores a late page after a branch reset even when the cursor values match", async () => {
		const { client, mirror } = await paged();
		client.respond("sessions.history", page);
		const pending = mirror.loadEarlier(sessionId);
		const state = structuredClone(mirror.get(sessionId)!);
		client.emit({ sessionId, seq: 3, event: { type: "reset", state } });
		expect(await pending).toBe(false);
		expect(mirror.get(sessionId)?.items).toEqual([user("u2")]);
	});

	it("rejects a non-progressing page and ignores results after disconnect", async () => {
		const { client, mirror } = await paged();
		client.respond("sessions.history", { items: [], tools: {} });
		await expect(mirror.loadEarlier(sessionId)).rejects.toThrow("Inconsistent");
		client.respond("sessions.history", page);
		const pending = mirror.loadEarlier(sessionId);
		client.close();
		expect(await pending).toBe(false);
	});

	it("reconstructs reused UTF-16 output on the exact previous seq", async () => {
		const { client, mirror } = await paged();
		client.emit({ sessionId, seq: 3, event: { type: "tool_started", toolCallId: "t", name: "bash", args: {} } });
		client.emit({ sessionId, seq: 4, event: { type: "tool_updated", toolCallId: "t", output: "😀old尾" } });
		client.emit({
			sessionId,
			seq: 5,
			reuse: { length: 6, head: 2, tail: 1 },
			event: { type: "tool_ended", toolCallId: "t", output: "new", imageCount: 0, isError: false },
		});
		expect(mirror.get(sessionId)?.tools.t).toMatchObject({ status: "done", output: "😀new尾" });
	});
});

async function attach(initialSeq = 3) {
	const client = new FakeAgentClient();
	const mirror = new SessionMirror(client);
	client.respond("sessions.attach", { snapshot: snapshot(initialSeq) });
	await mirror.attach(sessionId);
	return { client, mirror };
}

describe("events racing snapshots and replay", () => {
	it.each(["open", "create", "attach"] as const)(
		"catches the last update before the first %s returns",
		async (method) => {
			const client = new FakeAgentClient();
			client.hasCapability = () => true;
			const mirror = new SessionMirror(client, { paged: true });
			if (method === "attach") client.respond("sessions.attach", { snapshot: snapshot(3) });
			else client.respond(`sessions.${method}`, snapshot(3));
			const pending =
				method === "attach"
					? mirror.attach(sessionId)
					: method === "open"
						? mirror.open(sessionPath)
						: mirror.create({ cwd: "/project" });
			client.emit(rename(4, "Early"));
			client.emit(rename(3, "Older"));
			client.respond("sessions.attach", { events: [rename(4, "Recovered")] });
			await pending;
			expect(client.calls.at(-1)?.params).toEqual({ sessionId, paged: true, sinceSeq: 3 });
			expect(mirror.get(sessionId)?.name).toBe("Recovered");
			expect(mirror.isSyncing(sessionId)).toBe(false);
		},
	);

	it("ignores other session ids and early events already included in the snapshot", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client);
		client.respond("sessions.open", snapshot(5));
		const pending = mirror.open(sessionPath);
		client.emit({ ...rename(12, "Other"), sessionId: "other" });
		client.emit(rename(5, "Already included"));
		await pending;
		expect(client.calls).toHaveLength(1);
		expect(mirror.get(sessionId)?.name).toBe("Initial session");
	});

	it("coalesces gaps during open and an empty replay without briefly marking the mirror ready", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client);
		const syncing: boolean[] = [];
		mirror.subscribe((id) => syncing.push(mirror.isSyncing(id)));
		client.respond("sessions.open", snapshot(3));
		client.respond("sessions.attach", { events: [] });
		client.respond("sessions.attach", { events: [rename(4, "Last change")] });
		const pending = mirror.open(sessionPath);
		client.gap();
		await Promise.resolve();
		expect(mirror.isSyncing(sessionId)).toBe(true);
		client.gap();
		client.gap();
		await pending;
		await Promise.resolve();
		expect(mirror.get(sessionId)?.name).toBe("Last change");
		expect(syncing).toEqual([true, false]);
		expect(client.calls).toHaveLength(3);
	});

	it.each(["restart", "unload"])(
		"replays from the new sequence if the feed overflows during %s recovery",
		async (reason) => {
			const client = new FakeAgentClient();
			client.reconnect("old");
			const mirror = new SessionMirror(client);
			client.respond("sessions.attach", { snapshot: snapshot(50) });
			await mirror.attach(sessionId);
			client.respond("sessions.open", snapshot(0));
			client.respond("sessions.attach", { events: [rename(1, "Recovered")] });
			if (reason === "restart") {
				client.close();
				client.reconnect("new");
			} else {
				client.emitGlobal({ type: "session_unloaded", sessionId });
				void mirror.reopen(sessionId);
			}
			client.gap();
			await Promise.resolve();
			await Promise.resolve();
			expect(client.calls.at(-1)?.params).toEqual({ sessionId, sinceSeq: 0 });
			expect(mirror.get(sessionId)?.name).toBe("Recovered");
		},
	);

	it("does not retry an empty replay indefinitely or reuse a pending gap after disconnect", async () => {
		const { client, mirror } = await attach();
		client.respond("sessions.attach", { events: [] });
		client.respond("sessions.attach", { events: [] });
		client.gap();
		client.gap();
		await Promise.resolve();
		await Promise.resolve();
		expect(client.calls).toHaveLength(3);
		expect(mirror.isSyncing(sessionId)).toBe(false);
		client.respond("sessions.attach", { events: [rename(4, "Stale")] });
		client.gap();
		client.gap();
		client.close();
		client.respond("sessions.attach", { events: [rename(4, "Fresh")] });
		client.reconnect();
		await Promise.resolve();
		expect(mirror.get(sessionId)?.name).toBe("Fresh");
		expect(client.calls).toHaveLength(5);
	});

	it("uses one snapshot to catch up after a burst overflows the live buffer", async () => {
		const { client, mirror } = await attach();
		client.respond("sessions.attach", { events: [] });
		client.respond("sessions.attach", { snapshot: snapshot(500, "Latest") });
		client.gap();
		for (let seq = 4; seq <= 500; seq++) client.emit(rename(seq, "Streaming"));
		await Promise.resolve();
		await Promise.resolve();
		expect(client.calls).toHaveLength(3);
		expect(mirror.get(sessionId)?.name).toBe("Latest");
		expect(mirror.isSyncing(sessionId)).toBe(false);
	});
});

describe("SessionMirror", () => {
	it("applies consecutive events in sequence order", async () => {
		const { client, mirror } = await attach();
		const names: Array<string | undefined> = [];
		mirror.subscribe((_, state) => names.push(state?.name));

		client.emit(rename(4, "First"));
		client.emit(rename(5, "Second"));

		expect(names).toEqual(["First", "Second"]);
		expect(mirror.get(sessionId)?.name).toBe("Second");
		expect(client.calls).toEqual([{ method: "sessions.attach", params: { sessionId } }]);
	});

	it("ignores duplicate and older sequence numbers", async () => {
		const { client, mirror } = await attach();
		client.emit(rename(4, "Current"));
		const current = mirror.get(sessionId);
		let updates = 0;
		mirror.subscribe(() => updates++);

		client.emit(rename(4, "Duplicate"));
		client.emit(rename(2, "Old"));

		expect(mirror.get(sessionId)).toBe(current);
		expect(updates).toBe(0);
		expect(client.calls).toHaveLength(1);
	});

	it("fills a sequence gap from replay and applies buffered live events in order", async () => {
		const { client, mirror } = await attach();
		const notifications: string[] = [];
		mirror.onNotification((_, event) => notifications.push(event.message));
		const notify = (seq: number): SessionEventEnvelope => ({
			sessionId,
			seq,
			event: { type: "notification", level: "info", message: String(seq) },
		});
		client.respond("sessions.attach", { events: [notify(4), notify(5)] });

		client.emit(notify(7));
		client.emit(notify(6));
		client.emit(notify(5));
		expect(notifications).toEqual([]);
		expect(client.calls).toEqual([
			{ method: "sessions.attach", params: { sessionId } },
			{ method: "sessions.attach", params: { sessionId, sinceSeq: 3 } },
		]);

		await Promise.resolve();
		expect(notifications).toEqual(["4", "5", "6", "7"]);
		client.emit(notify(8));
		expect(notifications).toEqual(["4", "5", "6", "7", "8"]);
	});

	it("reattaches after reconnect with the last applied sequence", async () => {
		const { client, mirror } = await attach();
		client.emit(rename(4, "Before disconnect"));
		client.respond("sessions.attach", { events: [rename(5, "While disconnected")] });

		client.close();
		expect(client.calls).toHaveLength(1);
		client.reconnect();

		expect(client.calls.at(-1)).toEqual({ method: "sessions.attach", params: { sessionId, sinceSeq: 4 } });
		await Promise.resolve();
		expect(mirror.get(sessionId)?.name).toBe("While disconnected");
	});

	it("reports syncing from reconnect until the replay is applied, notifying listeners at both ends", async () => {
		const { client, mirror } = await attach();
		const seen: boolean[] = [];
		mirror.subscribe((id) => seen.push(mirror.isSyncing(id)));
		let resolveReplay!: (value: MethodResult<"sessions.attach">) => void;
		const replay = { promise: new Promise<MethodResult<"sessions.attach">>((resolve) => (resolveReplay = resolve)) };
		client.respond("sessions.attach", { events: [] });
		// Hold the replay so the in-between state is observable.
		const request = client.request.bind(client);
		client.request = (async (method: MethodName, params: never) => {
			if (method === "sessions.attach") {
				await request(method, params);
				return replay.promise;
			}
			return request(method, params);
		}) as typeof client.request;

		expect(mirror.isSyncing(sessionId)).toBe(false);
		client.close();
		client.reconnect();
		expect(mirror.isSyncing(sessionId)).toBe(true);
		resolveReplay({ events: [rename(4, "Caught up")] });
		await new Promise((resolve) => setTimeout(resolve, 0));
		expect(mirror.isSyncing(sessionId)).toBe(false);
		expect(mirror.get(sessionId)?.name).toBe("Caught up");
		expect(seen[0]).toBe(true);
		expect(seen.at(-1)).toBe(false);
	});

	it("adopts a snapshot when replay is unavailable and then applies newer live events", async () => {
		const { client, mirror } = await attach();
		const fallback = snapshot(10, "From snapshot");
		client.respond("sessions.attach", { snapshot: fallback });

		client.emit(rename(10, "Already in snapshot"));
		expect(client.calls.at(-1)).toEqual({ method: "sessions.attach", params: { sessionId, sinceSeq: 3 } });

		await Promise.resolve();
		expect(mirror.get(sessionId)).toEqual(fallback.state);
		client.emit(rename(11, "After snapshot"));
		expect(mirror.get(sessionId)?.name).toBe("After snapshot");
	});

	it("reopens by path after a backend restart and adopts the lower sequence snapshot", async () => {
		const { client, mirror } = await attach(20);
		const restarted = snapshot(0, "Reopened session");
		client.respond("sessions.attach", new AgentClientError({ code: "not_found", message: "Session not loaded" }));
		client.respond("sessions.open", restarted);

		client.close();
		client.reconnect();
		await Promise.resolve();
		await Promise.resolve();

		expect(client.calls).toEqual([
			{ method: "sessions.attach", params: { sessionId } },
			{ method: "sessions.attach", params: { sessionId, sinceSeq: 20 } },
			{ method: "sessions.open", params: { sessionPath } },
		]);
		expect(mirror.get(sessionId)).toEqual(restarted.state);
		client.emit(rename(1, "After restart"));
		expect(mirror.get(sessionId)?.name).toBe("After restart");
	});

	it("requests another replay when buffered events still contain a gap", async () => {
		const { client, mirror } = await attach();
		client.respond("sessions.attach", { events: [rename(4, "First replay")] });
		client.respond("sessions.attach", { events: [rename(5, "Second replay"), rename(6, "Latest")] });
		client.close();
		client.reconnect();

		client.emit(rename(6, "Latest"));
		await Promise.resolve();
		await Promise.resolve();

		expect(client.calls.at(-1)).toEqual({ method: "sessions.attach", params: { sessionId, sinceSeq: 4 } });
		expect(mirror.get(sessionId)?.name).toBe("Latest");
	});
});

describe("worker recovery", () => {
	const id = "w1-c8~child";
	const path = `argonium:${id}`;
	const primary = { slot: 0, generation: "primary", ready: true };
	const worker = (generation: string, ready = true) => ({ slot: 1, generation, ready });
	function secondary(seq: number, name: string): SessionSnapshot {
		return {
			seq,
			state: { ...createEmptySessionState({ sessionId: id, sessionPath: path, cwd: "/project" }), name },
		};
	}
	async function setup(both = false) {
		const client = new FakeAgentClient();
		client.reconnect("gateway", [primary, worker("a")]);
		const mirror = new SessionMirror(client);
		if (both) {
			client.respond("sessions.attach", { snapshot: snapshot(8) });
			await mirror.attach(sessionId);
		}
		client.respond("sessions.attach", { snapshot: secondary(42, "original") });
		await mirror.attach(id);
		client.calls.length = 0;
		const change = (generation: string, ready = true) =>
			client.emitGlobal({ type: "worker_changed", worker: worker(generation, ready) });
		return { client, mirror, change };
	}

	it("pauses only the lost slot and drains new events from the replacement's lower sequence", async () => {
		const { client, mirror, change } = await setup(true);
		const saved = mirror.get(id);
		change("b", false);
		expect(mirror.isSyncing(id)).toBe(true);
		expect(mirror.isSyncing(sessionId)).toBe(false);
		client.emit({ ...rename(43, "late"), sessionId: id });
		client.emit(rename(9, "live"));
		client.respond("sessions.attach", { events: [] });
		client.gap();
		await expect(mirror.open(path)).rejects.toMatchObject({ code: "unavailable" });
		expect(mirror.get(id)).toBe(saved);
		expect(mirror.get(sessionId)?.name).toBe("live");
		expect(client.calls).toEqual([{ method: "sessions.attach", params: { sessionId, sinceSeq: 9 } }]);

		client.respond("sessions.open", secondary(0, "fresh"));
		change("b");
		change("b");
		client.emit({ ...rename(1, "new tail"), sessionId: id });
		await Promise.resolve();
		expect(client.calls.slice(1)).toEqual([{ method: "sessions.open", params: { sessionPath: path } }]);
		expect(mirror.get(id)?.name).toBe("new tail");
		expect(mirror.isSyncing(id)).toBe(false);
	});

	it("reopens only changed generations after a missed restart on the same gateway", async () => {
		const { client, mirror } = await setup(true);
		client.close();
		client.respond("sessions.attach", { events: [rename(9, "replayed")] });
		client.respond("sessions.open", secondary(0, "reopened"));
		client.reconnect("gateway", [primary, worker("b")]);
		await Promise.resolve();
		expect(client.calls).toEqual([
			{ method: "sessions.attach", params: { sessionId, sinceSeq: 8 } },
			{ method: "sessions.open", params: { sessionPath: path } },
		]);
		expect(mirror.get(sessionId)?.name).toBe("replayed");
		expect(mirror.get(id)?.name).toBe("reopened");
	});

	it("waits through an offline welcome and retries a recovery interrupted by a disconnect", async () => {
		const { client, mirror, change } = await setup();
		client.close();
		client.reconnect("new gateway", [primary, worker("b", false)]);
		client.gap();
		expect(client.calls).toEqual([]);
		expect(mirror.isSyncing(id)).toBe(true);
		client.respond("sessions.open", secondary(10, "stale"));
		change("b");
		client.close();
		client.respond("sessions.open", secondary(0, "fresh"));
		client.reconnect("new gateway", [primary, worker("b")]);
		await Promise.resolve();
		expect(client.calls.map((call) => call.method)).toEqual(["sessions.open", "sessions.open"]);
		expect(mirror.get(id)?.name).toBe("fresh");
		expect(mirror.isSyncing(id)).toBe(false);
	});

	it("invalidates in-flight replay, recovery and first loads only on the lost slot", async () => {
		const { client, mirror, change } = await setup();
		client.respond("sessions.attach", { snapshot: secondary(45, "stale replay") });
		client.gap();
		client.respond("sessions.open", secondary(50, "stale open"));
		const pending = mirror.open(path);
		client.respond("sessions.create", secondary(60, "stale create"));
		const create = mirror.create({ cwd: "/project" });
		client.respond("sessions.open", snapshot(1, "unaffected"));
		const other = mirror.open(sessionPath);
		client.respond("sessions.open", secondary(0, "stale restart"));
		change("b");
		change("c", false);
		await Promise.all([pending, create].map((read) => expect(read).rejects.toMatchObject({ code: "disconnected" })));
		expect((await other).name).toBe("unaffected");
		expect(mirror.get(id)?.name).toBe("original");
		expect(mirror.isSyncing(id)).toBe(true);
		client.respond("sessions.open", secondary(0, "latest"));
		change("c");
		await Promise.resolve();
		expect(mirror.get(id)?.name).toBe("latest");
	});

	it("keeps the snapshot when an unavailable response races the loss notification", async () => {
		const { client, mirror, change } = await setup();
		client.respond("sessions.attach", new AgentClientError({ code: "unavailable", message: "worker lost" }));
		client.gap();
		await Promise.resolve();
		expect(mirror.get(id)?.name).toBe("original");
		expect(mirror.isSyncing(id)).toBe(true);
		change("b", false);
		client.gap();
		client.respond("sessions.open", secondary(0, "recovered"));
		change("b");
		await Promise.resolve();
		expect(mirror.get(id)?.name).toBe("recovered");
		expect(client.calls).toHaveLength(2);
	});

	it("does not resurrect a session detached during recovery", async () => {
		const { client, mirror, change } = await setup();
		client.respond("sessions.open", secondary(0, "stale"));
		change("b");
		client.respond("sessions.detach", {});
		await mirror.detach(id);
		change("c");
		expect(mirror.get(id)).toBeUndefined();
		expect(client.calls).toHaveLength(2);
	});

	it("leaves unloaded sessions idle but recovers a user-initiated reopen interrupted by a restart", async () => {
		const { client, mirror, change } = await setup();
		client.emitGlobal({ type: "session_unloaded", sessionId: id });
		change("b", false);
		await expect(mirror.attach(id)).rejects.toMatchObject({ code: "unavailable" });
		expect(mirror.isSyncing(id)).toBe(true);
		client.close();
		client.reconnect("gateway", [primary, worker("b")]);
		expect(mirror.isUnloaded(id)).toBe(true);
		expect(mirror.isSyncing(id)).toBe(false);
		expect(client.calls).toEqual([]);
		client.respond("sessions.open", secondary(3, "stale"));
		const pending = mirror.reopen(id);
		change("c", false);
		client.respond("sessions.open", secondary(0, "fresh"));
		change("c");
		await expect(pending).rejects.toMatchObject({ code: "disconnected" });
		expect(mirror.get(id)?.name).toBe("fresh");
		expect(mirror.isUnloaded(id)).toBe(false);
		expect(client.calls).toHaveLength(2);
	});

	it("drops suspended developer sessions on a member downgrade", async () => {
		const { client, mirror, change } = await setup();
		change("b", false);
		client.close();
		client.reconnect("gateway", [primary, worker("b")], ["collaboration.member"]);
		change("c");
		expect(mirror.get(id)).toBeUndefined();
		expect(client.calls).toEqual([]);
	});
});

describe("client-side cache eviction", () => {
	it.each(["attach", "open"] as const)(
		"serializes detach and immediate %s without replaying stale state",
		async (method) => {
			const { client, mirror } = await attach(20);
			client.respond("sessions.detach", {});
			const detached = mirror.detach(sessionId);
			expect(mirror.get(sessionId)).toBeUndefined();
			if (method === "attach") client.respond("sessions.attach", { snapshot: snapshot(0, "fresh") });
			else client.respond("sessions.open", snapshot(0, "fresh"));
			const pending = method === "attach" ? mirror.attach(sessionId) : mirror.open(sessionPath);
			expect(client.calls.at(-1)?.method).toBe("sessions.detach");
			await detached;
			expect((await pending).name).toBe("fresh");
			expect(client.calls.at(-1)?.params).toEqual(method === "attach" ? { sessionId } : { sessionPath });
		},
	);

	it("recovers through the summary path when the session is no longer loaded", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client);
		client.respond("sessions.attach", new AgentClientError({ code: "not_found", message: "unloaded" }));
		client.respond("sessions.open", snapshot(1, "restored"));
		expect((await mirror.attach(sessionId, sessionPath)).name).toBe("restored");
		expect(client.calls.at(-1)).toEqual({ method: "sessions.open", params: { sessionPath } });
	});

	it("does not resurrect a deleted session from a pending first open by path", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client);
		client.respond("sessions.open", snapshot(0, "deleted"));
		const pending = mirror.open(sessionPath);
		client.emit(rename(1, "Late update"));
		client.gap();
		client.respond("sessions.detach", {});
		await Promise.all([
			mirror.detach(sessionId, sessionPath),
			expect(pending).rejects.toMatchObject({ code: "disconnected" }),
		]);
		expect(mirror.get(sessionId)).toBeUndefined();
		expect(client.calls).toHaveLength(2);
	});

	it("does not reattach evicted sessions on reconnect or adopt a late reopen", async () => {
		const { client, mirror } = await attach();
		client.emitGlobal({ type: "session_unloaded", sessionId });
		client.respond("sessions.open", snapshot(0, "stale"));
		const reopening = mirror.reopen(sessionId);
		client.respond("sessions.detach", {});
		await Promise.all([mirror.detach(sessionId), expect(reopening).rejects.toMatchObject({ code: "disconnected" })]);
		client.close();
		client.reconnect();
		expect(mirror.get(sessionId)).toBeUndefined();
		expect(client.calls).toHaveLength(3);
	});

	it("does not replace fresh state with a late response from a disconnected backend", async () => {
		const { client, mirror } = await attach();
		client.respond("sessions.open", snapshot(100, "stale"));
		const late = mirror.open(sessionPath);
		expect(mirror.isOpening(sessionId)).toBe(true);
		client.close();
		client.respond("sessions.attach", { snapshot: snapshot(4, "current") });
		client.reconnect();
		await expect(late).rejects.toMatchObject({ code: "disconnected" });
		expect(mirror.isOpening(sessionId)).toBe(false);
		expect(mirror.get(sessionId)?.name).toBe("current");
	});
});

describe("unloaded sessions", () => {
	it("keeps saved state, emits it, ignores events and skips reconnect resync", async () => {
		const { client, mirror } = await attach();
		const state = mirror.get(sessionId);
		const updates: unknown[] = [];
		mirror.subscribe((_, next) => updates.push(next));
		client.emitGlobal({ type: "session_unloaded", sessionId });
		expect(mirror.get(sessionId)).toBe(state);
		expect(mirror.isUnloaded(sessionId)).toBe(true);
		expect(updates).toEqual([state]);
		client.emit(rename(4, "Ignored"));
		client.close();
		client.reconnect();
		expect(mirror.get(sessionId)).toBe(state);
		expect(client.calls).toHaveLength(1);
	});

	it("shares reopening requests and adopts a lower sequence through attach", async () => {
		const { client, mirror } = await attach(20);
		client.emitGlobal({ type: "session_unloaded", sessionId });
		client.respond("sessions.open", snapshot(0, "Fresh"));
		const first = mirror.reopen(sessionId);
		expect(mirror.reopen(sessionId)).toBe(first);
		const attached = mirror.attach(sessionId);
		await first;
		expect(await attached).toBe(mirror.get(sessionId));
		expect(mirror.isUnloaded(sessionId)).toBe(false);
		client.emit(rename(1, "Next"));
		expect(mirror.get(sessionId)?.name).toBe("Next");
		expect(client.calls).toHaveLength(2);
	});

	it("applies sorted, deduplicated live events received while reopening", async () => {
		const { client, mirror } = await attach(20);
		client.emitGlobal({ type: "session_unloaded", sessionId });
		const fresh = snapshot(0);
		fresh.state.status = "running";
		client.respond("sessions.open", fresh);
		const pending = mirror.reopen(sessionId);
		client.emit({ sessionId, seq: 2, event: { type: "run_settled", aborted: false } });
		client.emit(rename(1, "Recovered"));
		client.emit(rename(1, "Duplicate"));
		await pending;
		expect(mirror.get(sessionId)?.status).toBe("idle");
		expect(mirror.get(sessionId)?.name).toBe("Recovered");
	});

	it("resyncs a gap in events buffered while reopening", async () => {
		const { client, mirror } = await attach(20);
		client.emitGlobal({ type: "session_unloaded", sessionId });
		client.respond("sessions.open", snapshot(0));
		const pending = mirror.reopen(sessionId);
		client.emit(rename(2, "Recovered"));
		client.respond("sessions.attach", { events: [rename(1, "Missing")] });
		await pending;
		expect(mirror.get(sessionId)?.name).toBe("Recovered");
		expect(client.calls.at(-1)?.params).toEqual({ sessionId, sinceSeq: 0 });
	});

	it("preserves an unload received while reopening", async () => {
		const { client, mirror } = await attach(20);
		client.emitGlobal({ type: "session_unloaded", sessionId });
		client.respond("sessions.open", snapshot(0, "Reopened"));
		const pending = mirror.reopen(sessionId);
		client.emitGlobal({ type: "session_unloaded", sessionId });
		await pending;
		expect(mirror.isUnloaded(sessionId)).toBe(true);
		expect(mirror.get(sessionId)?.name).toBe("Reopened");
		client.emit(rename(1, "Ignored"));
		expect(mirror.get(sessionId)?.name).toBe("Reopened");
	});

	it("forgets a missing file but keeps state on other reopen failures", async () => {
		const { client, mirror } = await attach();
		client.emitGlobal({ type: "session_unloaded", sessionId });
		client.respond("sessions.open", new Error("Offline"));
		await expect(mirror.reopen(sessionId)).rejects.toThrow("Offline");
		expect(mirror.isUnloaded(sessionId)).toBe(true);
		client.respond("sessions.open", new AgentClientError({ code: "not_found", message: "Deleted" }));
		await expect(mirror.reopen(sessionId)).rejects.toThrow("Deleted");
		expect(mirror.get(sessionId)).toBeUndefined();
		expect(mirror.isUnloaded(sessionId)).toBe(false);
	});

	it("forgets unsaved sessions on unload", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client);
		const initial = snapshot(0);
		delete initial.state.sessionPath;
		client.respond("sessions.attach", { snapshot: initial });
		await mirror.attach(sessionId);
		client.emitGlobal({ type: "session_unloaded", sessionId });
		expect(mirror.get(sessionId)).toBeUndefined();
	});

	it("delivers snapshot notifications once, without replaying them on attach or duplicate events", async () => {
		const client = new FakeAgentClient();
		const mirror = new SessionMirror(client);
		const initial = snapshot(3);
		const event = { type: "notification", level: "info", message: "Hello" } as const;
		initial.notifications = [event];
		const messages: string[] = [];
		mirror.onNotification((_, notification) => messages.push(notification.message));
		client.respond("sessions.open", initial);
		await mirror.open(sessionPath);
		await mirror.attach(sessionId);
		client.respond("sessions.open", initial);
		await mirror.open(sessionPath);
		client.emit({ sessionId, seq: 3, event });
		expect(messages).toEqual(["Hello"]);
	});
});

it("reopens by path on a changed instance and removes a replaced id", async () => {
	const client = new FakeAgentClient();
	client.reconnect("old");
	const mirror = new SessionMirror(client);
	client.respond("sessions.attach", { snapshot: snapshot(100) });
	await mirror.attach(sessionId);
	const listener = [] as Array<[string, boolean]>;
	mirror.subscribe((id, state) => listener.push([id, state !== undefined]));
	const fresh = snapshot(1, "Restarted");
	fresh.state.sessionId = "new-id";
	client.respond("sessions.open", fresh);
	client.close();
	client.reconnect("new");
	await new Promise<void>((resolve) => queueMicrotask(resolve));
	expect(client.calls.at(-1)).toEqual({ method: "sessions.open", params: { sessionPath } });
	expect(mirror.get(sessionId)).toBeUndefined();
	expect(mirror.get("new-id")?.name).toBe("Restarted");
	expect(listener).toContainEqual([sessionId, false]);
	mirror.dispose();
});

it("forgets pathless sessions after restart", async () => {
	const client = new FakeAgentClient();
	client.reconnect("old");
	const mirror = new SessionMirror(client);
	const initial = snapshot(10);
	initial.state.sessionPath = undefined;
	client.respond("sessions.attach", { snapshot: initial });
	await mirror.attach(sessionId);
	client.reconnect("new");
	expect(mirror.get(sessionId)).toBeUndefined();
	expect(client.calls).toHaveLength(1);
});

it.each([
	["same", "same"],
	[undefined, "new"],
	["old", undefined],
])("keeps sequence resync for instance %s -> %s", async (oldId, newId) => {
	const client = new FakeAgentClient();
	client.reconnect(oldId);
	const mirror = new SessionMirror(client);
	client.respond("sessions.attach", { snapshot: snapshot(10) });
	await mirror.attach(sessionId);
	client.respond("sessions.attach", { events: [] });
	client.reconnect(newId);
	expect(client.calls.at(-1)).toEqual({ method: "sessions.attach", params: { sessionId, sinceSeq: 10 } });
	mirror.dispose();
});
