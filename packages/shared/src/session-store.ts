/**
 * Framework-agnostic client-side session mirror. Keeps one SessionState per attached session,
 * applies events in seq order, detects gaps and resyncs after reconnects.
 */

import { type AgentClient, AgentClientError } from "./client.ts";
import {
	type SessionEvent,
	type SessionEventEnvelope,
	type SessionSnapshot,
	type SessionState,
	sessionWorker,
	type WorkerState,
} from "./protocol.ts";
import { applySessionEvent } from "./reducer.ts";

interface Opening {
	sessionId?: string;
	sessionPath?: string;
	/** A create or open by path does not know its id until the snapshot arrives. */
	early?: Map<string, number>;
	changedWorkers?: Set<number>;
	gap?: boolean;
}

interface Tracked {
	state: SessionState;
	earlier?: Promise<boolean>;
	seq: number;
	resyncing: boolean;
	/** The previous seq is invalid until a fresh snapshot arrives, even across another reconnect. */
	needsSnapshot?: boolean;
	unloaded?: boolean;
	reopening?: Promise<SessionState>;
	unloadedWhileReopening?: boolean;
	/** A gap after the current read started requires one more read, even if the first was empty. */
	gap?: boolean;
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
	private readonly opening = new Set<Opening>();
	private readonly listeners = new Set<SessionMirrorListener>();
	private readonly notificationListeners = new Set<SessionNotificationListener>();
	private wasConnected = false;
	private instanceId?: string;
	private workers = new Map<number, WorkerState>();
	private readonly disposers: Array<() => void> = [];

	constructor(
		private readonly client: AgentClient,
		private readonly options: { paged?: boolean } = {},
	) {
		if (client.onSessionGap)
			this.disposers.push(
				client.onSessionGap(() => {
					for (const target of this.opening) target.gap = true;
					for (const [id, tracked] of this.tracked) {
						if (this.workerDown(id)) continue;
						if (tracked.resyncing || tracked.reopening) tracked.gap = true;
						else void this.resync(id);
					}
				}),
			);
		this.disposers.push(client.onSessionEvent((envelope) => this.handleEnvelope(envelope)));
		this.disposers.push(
			client.onGlobalEvent((event) => {
				if (event.type === "worker_changed") return this.workerChanged(event.worker);
				if (event.type !== "session_unloaded" || this.workerDown(event.sessionId)) return;
				const tracked = this.tracked.get(event.sessionId);
				if (!tracked?.state.sessionPath) this.forget(event.sessionId);
				else {
					tracked.unloaded = true;
					if (tracked.reopening || tracked.needsSnapshot) tracked.unloadedWhileReopening = true;
					if (!tracked.needsSnapshot) tracked.resyncing = false;
					tracked.gap = false;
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
							needsSnapshot: !tracked.unloaded && tracked.needsSnapshot,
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
					this.workers.clear();
					for (const id of this.tracked.keys()) this.forget(id);
					this.wasConnected = false;
					return;
				}
				const previous = this.workers;
				this.workers = workerMap(state.workers);
				if (this.wasConnected) {
					const restarted =
						this.instanceId !== undefined && state.instanceId !== undefined && this.instanceId !== state.instanceId;
					for (const [sessionId, tracked] of this.tracked) {
						const slot = sessionWorker(sessionId);
						const current = this.workers.get(slot);
						if (tracked.unloaded && !restarted) {
							if (previous.get(slot)?.ready !== current?.ready) this.emit(sessionId);
							continue;
						}
						if (
							restarted ||
							tracked.needsSnapshot ||
							current?.ready === false ||
							previous.get(slot)?.generation !== current?.generation
						)
							void this.reopenAfterRestart(sessionId);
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
			this.workers = workerMap(client.connection.workers);
		}
	}

	private workerDown(sessionId: string) {
		return this.workers.size !== 0 && this.workers.get(sessionWorker(sessionId))?.ready === false;
	}

	private workerChanged(worker: WorkerState) {
		const previous = this.workers.get(worker.slot);
		if (previous?.generation === worker.generation && previous.ready === worker.ready) return;
		this.workers.set(worker.slot, { ...worker });
		for (const id of this.detaching.keys()) {
			if (sessionWorker(id) === worker.slot) this.detaching.delete(id);
		}
		for (const target of this.opening) {
			const id = openingId(target);
			if (id === undefined) {
				// A create request does not reveal its assigned slot until the response arrives.
				target.changedWorkers ??= new Set();
				target.changedWorkers.add(worker.slot);
			} else if (sessionWorker(id) === worker.slot) this.opening.delete(target);
		}
		for (const [id, tracked] of this.tracked) {
			if (sessionWorker(id) !== worker.slot) continue;
			if (tracked.unloaded && (!tracked.reopening || tracked.unloadedWhileReopening)) {
				// Leave idle sessions unloaded and invalidate any read that raced the unload.
				this.tracked.set(id, {
					state: tracked.state,
					seq: tracked.seq,
					unloaded: true,
					resyncing: false,
					buffered: [],
				});
				this.emit(id);
				continue;
			}
			void this.reopenAfterRestart(id);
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
		return (
			tracked !== undefined &&
			(tracked.resyncing || tracked.reopening !== undefined || !!tracked.needsSnapshot || this.workerDown(sessionId))
		);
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
		if (this.workerDown(sessionId)) return Promise.reject(workerUnavailable());
		if (!tracked.unloaded) return Promise.resolve(tracked.state);
		if (tracked.reopening) return tracked.reopening;
		const sessionPath = tracked.state.sessionPath;
		if (!sessionPath) return Promise.reject(new Error("Session has no path"));
		tracked.unloadedWhileReopening = false;
		tracked.gap = false;
		tracked.buffered = [];
		tracked.reopening = this.client
			.request("sessions.open", { sessionPath, ...this.paging() })
			.then((snapshot) => {
				if (this.tracked.get(sessionId) !== tracked) throw staleRequest();
				return this.adopt(snapshot, { reopened: tracked });
			})
			.catch((error: unknown) => {
				if (this.tracked.get(sessionId) === tracked) {
					if (error instanceof AgentClientError && error.code === "not_found") this.forget(sessionId);
					else this.handleUnavailable(sessionId, error);
				}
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

	private async load(target: Opening, request: () => Promise<SessionSnapshot>) {
		const id = openingId(target);
		if (id !== undefined && this.workerDown(id)) throw workerUnavailable();
		this.opening.add(target);
		try {
			for (const [id, pending] of this.detaching) {
				if (id === target.sessionId || (target.sessionPath && pending.sessionPath === target.sessionPath)) {
					await pending.done;
					if (!this.opening.has(target)) throw staleRequest();
				}
			}
			const snapshot = await request();
			if (!this.opening.has(target) || target.changedWorkers?.has(sessionWorker(snapshot.state.sessionId)))
				throw staleRequest();
			return this.adopt(snapshot, { target });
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

	private adopt(
		snapshot: SessionSnapshot,
		{ target, reopened }: { target?: Opening; reopened?: Tracked },
	): SessionState {
		const sessionId = snapshot.state.sessionId;
		if (reopened && reopened.state.sessionId !== sessionId) this.forget(reopened.state.sessionId);
		const existing = this.tracked.get(sessionId);
		// Only a restart or an unload can reset the sequence.
		if (!reopened && existing && !existing.unloaded && existing.seq > snapshot.seq) return existing.state;
		const tracked: Tracked = {
			state: snapshot.state,
			seq: snapshot.seq,
			unloaded: reopened?.unloadedWhileReopening,
			resyncing: false,
			buffered: reopened || !existing?.unloaded ? (existing?.buffered ?? []) : [],
		};
		this.tracked.set(sessionId, tracked);
		this.deliverNotifications(snapshot);
		this.drain(tracked);
		const missed = (target?.early?.get(sessionId) ?? 0) > tracked.seq || target?.gap || reopened?.gap;
		const interrupted = !reopened && existing?.resyncing;
		if (!tracked.unloaded && (missed || interrupted || tracked.buffered.length)) void this.resync(sessionId);
		else this.emit(sessionId);
		return tracked.state;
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
		if (this.workerDown(envelope.sessionId)) return;
		const tracked = this.tracked.get(envelope.sessionId);
		if (!tracked || tracked.unloaded) {
			// Keep only sequence numbers while awaiting an initial snapshot. If many ids race a
			// path-based open, conservatively replay once instead of retaining an unbounded map.
			for (const target of this.opening) {
				if (target.gap || (target.sessionId && target.sessionId !== envelope.sessionId)) continue;
				target.early ??= new Map();
				const early = target.early;
				if (early.size >= 16 && !early.has(envelope.sessionId)) target.gap = true;
				else early.set(envelope.sessionId, Math.max(early.get(envelope.sessionId) ?? 0, envelope.seq));
			}
			if (!tracked?.reopening) return;
		}
		if (tracked.reopening || tracked.resyncing) {
			if (tracked.buffered.length < 128) tracked.buffered.push(envelope);
			else tracked.gap = true;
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

	private drain(tracked: Tracked) {
		const buffered = tracked.buffered.sort((a, b) => a.seq - b.seq);
		tracked.buffered = [];
		for (const envelope of buffered) {
			if (envelope.seq === tracked.seq + 1) this.apply(tracked, envelope);
			if (envelope.seq > tracked.seq) tracked.buffered.push(envelope);
		}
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
		if (!tracked) return;
		const down = this.workerDown(sessionId);
		if (!down && !tracked.state.sessionPath) {
			this.forget(sessionId);
			return;
		}
		// Replace the tracking object so an outstanding attach cannot overwrite the new process.
		const replacement: Tracked = {
			state: tracked.state,
			seq: tracked.seq,
			needsSnapshot: true,
			resyncing: true,
			buffered: [],
		};
		this.tracked.set(sessionId, replacement);
		this.emit(sessionId);
		if (down || !tracked.state.sessionPath || this.tracked.get(sessionId) !== replacement) return;
		try {
			const snapshot = await this.client.request("sessions.open", {
				sessionPath: tracked.state.sessionPath,
				...this.paging(),
			});
			if (this.tracked.get(sessionId) !== replacement) return;
			this.adopt(snapshot, { reopened: replacement });
		} catch (error) {
			if (this.tracked.get(sessionId) !== replacement) return;
			if (!this.handleUnavailable(sessionId, error)) this.forget(sessionId);
		}
	}

	/** A failed request can reach the client just before the worker loss notification. */
	private handleUnavailable(sessionId: string, error: unknown): boolean {
		const worker = this.workers.get(sessionWorker(sessionId));
		if (!worker || !(error instanceof AgentClientError) || error.code !== "unavailable") return false;
		this.workerChanged({ ...worker, ready: false });
		return true;
	}

	private async resync(sessionId: string): Promise<void> {
		const tracked = this.tracked.get(sessionId);
		if (!tracked || tracked.unloaded || tracked.resyncing || tracked.needsSnapshot || this.workerDown(sessionId))
			return;
		tracked.resyncing = true;
		this.emit(sessionId);
		try {
			for (;;) {
				if (this.tracked.get(sessionId) !== tracked || tracked.unloaded) return;
				const sinceSeq = tracked.seq;
				tracked.gap = false;
				const result = await this.client.request("sessions.attach", { sessionId, sinceSeq, ...this.paging() });
				if (this.tracked.get(sessionId) !== tracked || tracked.unloaded) return;
				if ("snapshot" in result) {
					tracked.state = result.snapshot.state;
					tracked.seq = result.snapshot.seq;
					this.deliverNotifications(result.snapshot);
				} else {
					for (const envelope of result.events) {
						if (envelope.seq === tracked.seq + 1) this.apply(tracked, envelope);
					}
				}
				this.drain(tracked);
				// A fresh gap always gets one more read. A persistent sequence hole alone
				// may retry only while making progress, so an empty replay cannot spin.
				if (!tracked.gap && (!tracked.buffered.length || tracked.seq <= sinceSeq)) break;
			}
			tracked.buffered = [];
			tracked.resyncing = false;
			this.emit(sessionId);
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
			if (!this.handleUnavailable(sessionId, error)) this.forget(sessionId);
		}
	}

	private emit(sessionId: string): void {
		const state = this.tracked.get(sessionId)?.state;
		for (const listener of this.listeners) listener(sessionId, state);
	}
}

function workerMap(workers?: WorkerState[]) {
	return new Map(workers?.map((worker) => [worker.slot, { ...worker }]));
}

function openingId(target: Opening) {
	return target.sessionId ?? target.sessionPath?.replace(/^argonium:/, "");
}

function workerUnavailable() {
	return new AgentClientError({ code: "unavailable", message: "Session worker is unavailable" });
}

function staleRequest(): AgentClientError {
	return new AgentClientError({ code: "disconnected", message: "Session request is no longer current" });
}
