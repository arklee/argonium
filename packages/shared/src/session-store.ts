/**
 * Framework-agnostic client-side session mirror. Keeps one SessionState per attached session,
 * applies events in seq order, detects gaps and resyncs after reconnects.
 */

import { type AgentClient, AgentClientError } from "./client.ts";
import type { SessionEvent, SessionEventEnvelope, SessionSnapshot, SessionState } from "./protocol.ts";
import { applySessionEvent } from "./reducer.ts";

interface Tracked {
	state: SessionState;
	earlier?: Promise<boolean>;
	seq: number;
	resyncing: boolean;
	unloaded?: boolean;
	reopening?: Promise<SessionState>;
	unloadedWhileReopening?: boolean;
	/** Events received while resyncing; applied after the snapshot when contiguous. */
	buffered: SessionEventEnvelope[];
}

export type SessionMirrorListener = (sessionId: string, state: SessionState | undefined) => void;
export type SessionNotificationListener = (
	sessionId: string,
	event: Extract<SessionEvent, { type: "notification" }>,
) => void;

export class SessionMirror {
	private readonly tracked = new Map<string, Tracked>();
	private readonly detaching = new Map<string, { sessionPath?: string; done: Promise<void> }>();
	private readonly opening = new Set<{ sessionId?: string; sessionPath?: string }>();
	private readonly listeners = new Set<SessionMirrorListener>();
	private readonly notificationListeners = new Set<SessionNotificationListener>();
	private wasConnected = false;
	private instanceId?: string;
	private readonly disposers: Array<() => void> = [];

	constructor(
		private readonly client: AgentClient,
		private readonly options: { paged?: boolean } = {},
	) {
		this.disposers.push(client.onSessionEvent((envelope) => this.handleEnvelope(envelope)));
		this.disposers.push(
			client.onGlobalEvent((event) => {
				if (event.type !== "session_unloaded") return;
				const tracked = this.tracked.get(event.sessionId);
				if (!tracked?.state.sessionPath) this.forget(event.sessionId);
				else {
					tracked.unloaded = true;
					if (tracked.reopening) tracked.unloadedWhileReopening = true;
					tracked.buffered = [];
					this.emit(event.sessionId);
				}
			}),
		);
		this.disposers.push(
			client.onConnectionChange((state) => {
				if (state.status === "disconnected" || state.status === "failed") {
					this.opening.clear();
					this.detaching.clear();
					// Invalidate pending replay/reopen callbacks, including ones racing a fast reconnect.
					for (const [id, tracked] of this.tracked) {
						if (!tracked.resyncing && !tracked.reopening) continue;
						this.tracked.set(id, {
							state: tracked.state,
							seq: tracked.seq,
							unloaded: tracked.unloaded,
							resyncing: false,
							buffered: [],
						});
					}
					return;
				}
				if (state.status !== "connected") return;
				if (state.capabilities.includes("collaboration.member")) {
					// A role change can reconnect to the same instance. Never replay developer sessions as a member.
					this.opening.clear();
					this.detaching.clear();
					for (const id of this.tracked.keys()) this.forget(id);
					this.wasConnected = false;
					return;
				}
				if (this.wasConnected) {
					const restarted =
						this.instanceId !== undefined && state.instanceId !== undefined && this.instanceId !== state.instanceId;
					for (const sessionId of this.tracked.keys()) {
						if (restarted) void this.reopenAfterRestart(sessionId);
						else void this.resync(sessionId);
					}
				}
				this.wasConnected = true;
				this.instanceId = state.instanceId;
			}),
		);
		if (client.connection.status === "connected") {
			this.wasConnected = true;
			this.instanceId = client.connection.instanceId;
		}
	}

	get(sessionId: string): SessionState | undefined {
		return this.tracked.get(sessionId)?.state;
	}

	private paging() {
		return this.options.paged && this.client.hasCapability("sessions.history") ? { paged: true } : {};
	}

	/** Merge against the latest live tail, never the one captured when the request started. */
	async loadEarlier(sessionId: string): Promise<boolean> {
		const tracked = this.tracked.get(sessionId);
		const cursor = tracked?.state.history;
		if (!tracked || !cursor || tracked.unloaded || this.isSyncing(sessionId)) return false;
		if (tracked.earlier) return tracked.earlier;
		const connection = this.client.connection;
		if (connection.status !== "connected") return false;
		const pending = this.client.request("sessions.history", { sessionId, cursor }).then((page) => {
			const state = tracked.state;
			if (
				this.client.connection !== connection ||
				this.tracked.get(sessionId) !== tracked ||
				tracked.unloaded ||
				state.history !== cursor ||
				state.items[0]?.id !== cursor.before
			)
				return false;
			const older = page.history?.remaining ?? 0;
			if (
				!page.items.length ||
				older < 0 ||
				(page.history && (page.history.before !== page.items[0]?.id || older >= cursor.remaining)) ||
				older + page.items.filter((item) => item.kind === "user").length !== cursor.remaining
			)
				throw new Error("Inconsistent history page");
			tracked.state = {
				...state,
				history: page.history,
				items: [...page.items, ...state.items],
				tools: { ...page.tools, ...state.tools },
			};
			this.emit(sessionId);
			return true;
		});
		tracked.earlier = pending;
		try {
			return await pending;
		} finally {
			if (tracked.earlier === pending) tracked.earlier = undefined;
		}
	}

	/**
	 * True while the session is being brought up to date after a reconnect (replay, snapshot or reopen).
	 * Clients should hold back writes (prompts, interaction answers) until it is false: the state shown
	 * may be stale, e.g. an approval that was already answered elsewhere.
	 */
	isSyncing(sessionId: string): boolean {
		const tracked = this.tracked.get(sessionId);
		return tracked !== undefined && (tracked.resyncing || tracked.reopening !== undefined);
	}

	isUnloaded(sessionId: string): boolean {
		return this.tracked.get(sessionId)?.unloaded === true;
	}

	isOpening(sessionId: string): boolean {
		const path = this.get(sessionId)?.sessionPath;
		for (const target of this.opening) {
			if (target.sessionId === sessionId || (path && target.sessionPath === path)) return true;
		}
		return false;
	}

	reopen(sessionId: string): Promise<SessionState> {
		const tracked = this.tracked.get(sessionId);
		if (!tracked) return Promise.reject(new AgentClientError({ code: "not_found", message: "Session not tracked" }));
		if (!tracked.unloaded) return Promise.resolve(tracked.state);
		if (tracked.reopening) return tracked.reopening;
		const sessionPath = tracked.state.sessionPath;
		if (!sessionPath) return Promise.reject(new Error("Session has no path"));
		tracked.unloadedWhileReopening = false;
		tracked.reopening = this.client
			.request("sessions.open", { sessionPath, ...this.paging() })
			.then((snapshot) => {
				if (this.tracked.get(sessionId) !== tracked) throw staleRequest();
				if (snapshot.state.sessionId !== sessionId) this.forget(sessionId);
				this.adopt(snapshot, true);
				const current = this.tracked.get(snapshot.state.sessionId)!;
				for (const envelope of tracked.buffered.sort((a, b) => a.seq - b.seq)) {
					if (envelope.seq === current.seq + 1) this.apply(current, envelope);
					else if (envelope.seq > current.seq + 1) current.buffered.push(envelope);
				}
				current.unloaded = tracked.unloadedWhileReopening;
				this.emit(snapshot.state.sessionId);
				if (current.buffered.length > 0) void this.resync(snapshot.state.sessionId);
				return current.state;
			})
			.catch((error: unknown) => {
				if (this.tracked.get(sessionId) === tracked && error instanceof AgentClientError && error.code === "not_found")
					this.forget(sessionId);
				throw error;
			})
			.finally(() => {
				tracked.reopening = undefined;
			});
		return tracked.reopening;
	}

	subscribe(listener: SessionMirrorListener): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	onNotification(listener: SessionNotificationListener): () => void {
		this.notificationListeners.add(listener);
		return () => this.notificationListeners.delete(listener);
	}

	/** `{ folderless: true }` needs the backend's "sessions.folderless" capability (decisions D53). */
	async create(target: { cwd: string } | { folderless: true }): Promise<SessionState> {
		return this.load({}, () => this.client.request("sessions.create", { ...target, ...this.paging() }));
	}

	open(sessionPath: string): Promise<SessionState> {
		return this.load({ sessionPath }, () => this.client.request("sessions.open", { sessionPath, ...this.paging() }));
	}

	async attach(sessionId: string, sessionPath?: string): Promise<SessionState> {
		const existing = this.tracked.get(sessionId);
		if (existing) return existing.unloaded ? this.reopen(sessionId) : existing.state;
		const target = { sessionId, sessionPath };
		return this.load(target, async () => {
			try {
				const result = await this.client.request("sessions.attach", { sessionId, ...this.paging() });
				if (!("snapshot" in result)) throw new Error("Expected snapshot from attach without sinceSeq");
				return result.snapshot;
			} catch (error) {
				// A list entry can still say loaded after the backend unloaded the session.
				if (!sessionPath || !(error instanceof AgentClientError && error.code === "not_found")) throw error;
				if (!this.opening.has(target)) throw staleRequest();
				return this.client.request("sessions.open", { sessionPath, ...this.paging() });
			}
		});
	}

	private async load(target: { sessionId?: string; sessionPath?: string }, request: () => Promise<SessionSnapshot>) {
		this.opening.add(target);
		try {
			for (const [id, pending] of this.detaching) {
				if (id === target.sessionId || (target.sessionPath && pending.sessionPath === target.sessionPath)) {
					await pending.done;
					if (!this.opening.has(target)) throw staleRequest();
				}
			}
			const snapshot = await request();
			if (!this.opening.has(target)) throw staleRequest();
			return this.adopt(snapshot, this.isUnloaded(snapshot.state.sessionId));
		} finally {
			this.opening.delete(target);
		}
	}

	/** A confirmed deletion can race the very first open, before we know the path locally. */
	detach(sessionId: string, sessionPath = this.get(sessionId)?.sessionPath): Promise<void> {
		for (const target of this.opening) {
			if (target.sessionId === sessionId || (sessionPath && target.sessionPath === sessionPath))
				this.opening.delete(target);
		}
		const pending = this.detaching.get(sessionId);
		if (pending) return pending.done;
		const done = this.client
			.request("sessions.detach", { sessionId })
			.then(
				() => undefined,
				() => undefined,
			)
			.finally(() => {
				if (this.detaching.get(sessionId)?.done === done) this.detaching.delete(sessionId);
			});
		this.detaching.set(sessionId, { sessionPath, done });
		this.forget(sessionId);
		return done;
	}

	dispose(): void {
		for (const dispose of this.disposers) dispose();
		this.opening.clear();
		this.detaching.clear();
		this.tracked.clear();
		this.listeners.clear();
		this.notificationListeners.clear();
	}

	/** `force` replaces even a newer local state (the backend restarted and its seq began again). */
	private adopt(snapshot: SessionSnapshot, force = false): SessionState {
		const sessionId = snapshot.state.sessionId;
		const existing = this.tracked.get(sessionId);
		// A snapshot older than what we already applied would move state backwards.
		if (!force && existing && existing.seq > snapshot.seq) return existing.state;
		this.tracked.set(sessionId, { state: snapshot.state, seq: snapshot.seq, resyncing: false, buffered: [] });
		this.emit(sessionId);
		this.deliverNotifications(snapshot);
		return snapshot.state;
	}

	private readonly notifiedSnapshots = new WeakSet<SessionSnapshot>();

	private deliverNotifications(snapshot: SessionSnapshot): void {
		if (this.notifiedSnapshots.has(snapshot)) return;
		this.notifiedSnapshots.add(snapshot);
		for (const event of snapshot.notifications ?? []) {
			for (const listener of this.notificationListeners) listener(snapshot.state.sessionId, event);
		}
	}

	private forget(sessionId: string): void {
		if (this.tracked.delete(sessionId)) this.emit(sessionId);
	}

	private handleEnvelope(envelope: SessionEventEnvelope): void {
		const tracked = this.tracked.get(envelope.sessionId);
		if (!tracked) return;
		if (tracked.reopening) {
			tracked.buffered.push(envelope);
			return;
		}
		if (tracked.unloaded) return;
		if (tracked.resyncing) {
			tracked.buffered.push(envelope);
			return;
		}
		if (envelope.seq <= tracked.seq) return; // duplicate
		if (envelope.seq !== tracked.seq + 1) {
			tracked.buffered.push(envelope);
			void this.resync(envelope.sessionId);
			return;
		}
		if (!this.apply(tracked, envelope)) {
			// Replay is uncompressed. Never accept a patch against a different output.
			void this.resync(envelope.sessionId);
			return;
		}
		this.emit(envelope.sessionId);
	}

	private apply(tracked: Tracked, envelope: SessionEventEnvelope): boolean {
		let { event } = envelope;
		if (envelope.reuse) {
			if (event.type !== "exec_process" && event.type !== "tool_updated" && event.type !== "tool_ended") return false;
			const tool = tracked.state.tools[event.toolCallId];
			if (event.type === "exec_process" && event.process.id !== tool?.process?.id) return false;
			const prior = event.type === "exec_process" ? tool?.process?.output : tool?.output;
			const { length, head, tail } = envelope.reuse;
			if (prior === undefined || prior.length !== length || head < 0 || tail < 0 || head + tail > length) return false;
			const middle = event.type === "exec_process" ? event.process.output : event.output;
			const output = prior.slice(0, head) + middle + prior.slice(length - tail);
			event =
				event.type === "exec_process" ? { ...event, process: { ...event.process, output } } : { ...event, output };
		}
		tracked.state = applySessionEvent(tracked.state, event);
		tracked.seq = envelope.seq;
		if (envelope.event.type === "notification") {
			for (const listener of this.notificationListeners) listener(envelope.sessionId, envelope.event);
		}
		return true;
	}

	private async reopenAfterRestart(sessionId: string): Promise<void> {
		const tracked = this.tracked.get(sessionId);
		if (!tracked?.state.sessionPath) {
			this.forget(sessionId);
			return;
		}
		// Replace the tracking object so an outstanding attach cannot overwrite the new process.
		const replacement: Tracked = { state: tracked.state, seq: tracked.seq, resyncing: true, buffered: [] };
		this.tracked.set(sessionId, replacement);
		this.emit(sessionId);
		try {
			const snapshot = await this.client.request("sessions.open", {
				sessionPath: tracked.state.sessionPath,
				...this.paging(),
			});
			if (this.tracked.get(sessionId) !== replacement) return;
			if (snapshot.state.sessionId !== sessionId) this.forget(sessionId);
			this.adopt(snapshot, true);
			for (const envelope of replacement.buffered.sort((a, b) => a.seq - b.seq)) this.handleEnvelope(envelope);
		} catch {
			if (this.tracked.get(sessionId) === replacement) this.forget(sessionId);
		}
	}

	private async resync(sessionId: string): Promise<void> {
		const tracked = this.tracked.get(sessionId);
		if (!tracked || tracked.unloaded || tracked.resyncing) return;
		tracked.resyncing = true;
		this.emit(sessionId);
		const startSeq = tracked.seq;
		try {
			const result = await this.client.request("sessions.attach", {
				sessionId,
				sinceSeq: tracked.seq,
				...this.paging(),
			});
			const current = this.tracked.get(sessionId);
			if (current !== tracked || tracked.unloaded) return;
			if ("snapshot" in result) {
				tracked.state = result.snapshot.state;
				tracked.seq = result.snapshot.seq;
				this.deliverNotifications(result.snapshot);
			} else {
				for (const envelope of result.events) {
					if (envelope.seq === tracked.seq + 1) this.apply(tracked, envelope);
				}
			}
			const buffered = tracked.buffered.splice(0).sort((a, b) => a.seq - b.seq);
			for (const envelope of buffered) {
				if (envelope.seq === tracked.seq + 1) this.apply(tracked, envelope);
			}
			tracked.resyncing = false;
			this.emit(sessionId);
			// Still a gap before some buffered events: keep them and replay again, as long as this
			// round made progress (otherwise the next live event retries).
			const ahead = buffered.filter((envelope) => envelope.seq > tracked.seq);
			if (ahead.length > 0 && tracked.seq > startSeq) {
				tracked.buffered.push(...ahead);
				void this.resync(sessionId);
			}
		} catch (error) {
			if (this.tracked.get(sessionId) !== tracked || tracked.unloaded) return;
			tracked.resyncing = false;
			if (this.client.connection.status !== "connected") {
				this.emit(sessionId);
				return;
			}
			// The backend no longer has the session loaded (e.g. it restarted): reopen it from its file.
			const sessionPath = tracked.state.sessionPath;
			if (error instanceof AgentClientError && error.code === "not_found" && sessionPath) {
				await this.reopenAfterRestart(sessionId);
				return;
			}
			this.forget(sessionId);
		}
	}

	private emit(sessionId: string): void {
		const state = this.tracked.get(sessionId)?.state;
		for (const listener of this.listeners) listener(sessionId, state);
	}
}

function staleRequest(): AgentClientError {
	return new AgentClientError({ code: "disconnected", message: "Session request is no longer current" });
}
