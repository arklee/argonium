/**
 * Transport-independent client interface. Frontends depend only on `AgentClient`; the WebSocket
 * implementation below works in browsers and Node 22+. An Electron IPC implementation can be
 * added later without touching UI code.
 */

import {
	type Capability,
	type ClientFrame,
	type EnvironmentInfo,
	type GlobalEvent,
	type MethodName,
	type MethodParams,
	type MethodResult,
	MIN_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	type ProtocolError,
	type ServerFrame,
	type SessionEventEnvelope,
	type SessionSummary,
	type SharedConversation,
	type SharedTranscript,
	sessionWorker,
	type TerminalEvent,
	type WorkerState,
} from "./protocol.ts";

export type ConnectionState =
	| { status: "connecting"; attempt: number }
	| {
			status: "connected";
			environment: EnvironmentInfo;
			instanceId?: string;
			workers?: WorkerState[];
			capabilities: string[];
	  }
	| { status: "disconnected"; reason: string; retryInMs?: number }
	| { status: "failed"; error: ProtocolError };

export class AgentClientError extends Error {
	readonly code: ProtocolError["code"];
	constructor(error: ProtocolError) {
		super(error.message);
		this.name = "AgentClientError";
		this.code = error.code;
	}
}

export interface SharedView {
	sessions: SharedConversation[];
	detail: SharedTranscript | null;
	unavailable: boolean;
}

/** Available only for the lifetime of a negotiated connection. Writes still use request(). */
export interface ClientSync {
	onSessions(listener: (sessions: SessionSummary[]) => void): () => void;
	onShared(listener: (view: SharedView) => void): () => void;
	selectShared(id: string): Promise<void>;
}

export interface SyncTransport {
	member: boolean;
	send(data: string): void;
	event(envelope: SessionEventEnvelope): void;
	gap(): void;
	lost(): void;
}

export interface SyncChannel {
	receive(data: string): void;
	ready: Promise<ClientSync>;
	close(): void;
}

export interface AgentClient {
	readonly sync?: ClientSync;
	onSessionGap?(listener: () => void): () => void;
	readonly connection: ConnectionState;
	hasCapability(name: Capability): boolean;
	/** `timeoutMs` overrides the client's default request timeout for this call. */
	request<M extends MethodName>(
		method: M,
		params: MethodParams<M>,
		options?: { timeoutMs?: number },
	): Promise<MethodResult<M>>;
	onSessionEvent(listener: (envelope: SessionEventEnvelope) => void): () => void;
	onTerminalEvent(listener: (event: TerminalEvent) => void): () => void;
	onGlobalEvent(listener: (event: GlobalEvent) => void): () => void;
	/** Fires on every connection change. A transition to "connected" after a drop means: resync. */
	onConnectionChange(listener: (state: ConnectionState) => void): () => void;
	/** Immediately trigger the next reconnect attempt when waiting on backoff. */
	reconnectNow?(): void;
	close(): void;
}

export interface WebSocketAgentClientOptions {
	url: string;
	token: string;
	clientName: string;
	/** Request a local, management-only connection, even if all execution workers are down. */
	workerControl?: boolean;
	requestTimeoutMs?: number;
	/** Injected for tests or non-browser runtimes. Defaults to globalThis.WebSocket. */
	WebSocketImpl?: typeof WebSocket;
	/** Opt-in entry point so the default Web, CLI and mobile clients need no Chord runtime. */
	loadSync?: () => Promise<{ openSync(transport: SyncTransport): SyncChannel }>;
}

interface PendingRequest {
	resolve: (value: unknown) => void;
	reject: (error: Error) => void;
	timer: ReturnType<typeof setTimeout>;
}

const RECONNECT_DELAYS_MS = [250, 500, 1000, 2000, 4000, 8000];
/** Only reset backoff after a connection stays alive this long, preventing 250ms flapping loops. */
const STABLE_CONNECTION_MS = 5000;

export class WebSocketAgentClient implements AgentClient {
	private socket: WebSocket | undefined;
	private channel?: SyncChannel;
	private liveSync?: ClientSync;
	private skipSync = false;
	// May advance even while the optional Chord subscription is loading, before connected.
	private workers?: WorkerState[];
	private readonly gaps = new Set<() => void>();

	get sync() {
		return this.liveSync;
	}

	onSessionGap(listener: () => void) {
		this.gaps.add(listener);
		return () => void this.gaps.delete(listener);
	}
	private state: ConnectionState = { status: "connecting", attempt: 0 };
	private readonly pending = new Map<string, PendingRequest>();
	private readonly sessionListeners = new Set<(e: SessionEventEnvelope) => void>();
	private readonly terminalListeners = new Set<(e: TerminalEvent) => void>();
	private readonly globalListeners = new Set<(e: GlobalEvent) => void>();
	private readonly connectionListeners = new Set<(s: ConnectionState) => void>();
	private readonly queuedWhileConnecting: Array<{ send: () => void; reject: (error: Error) => void }> = [];
	private nextRequestId = 1;
	private attempt = 0;
	private closed = false;
	private heartbeatTimer: ReturnType<typeof setInterval> | undefined;
	private stableTimer: ReturnType<typeof setTimeout> | undefined;
	private lastReceivedAt = 0;
	private previousTickAt = 0;
	private nextNonce = 0;
	private reconnectTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(private readonly options: WebSocketAgentClientOptions) {
		this.connect();
	}

	get connection(): ConnectionState {
		return this.state;
	}

	hasCapability(name: Capability): boolean {
		return !this.closed && this.state.status === "connected" && this.state.capabilities.includes(name);
	}

	request<M extends MethodName>(
		method: M,
		params: MethodParams<M>,
		options?: { timeoutMs?: number },
	): Promise<MethodResult<M>> {
		return new Promise((resolve, reject) => {
			const send = () => {
				const id = `r${this.nextRequestId++}`;
				const timer = setTimeout(
					() => {
						this.pending.delete(id);
						reject(new AgentClientError({ code: "timeout", message: `Request ${method} timed out` }));
					},
					options?.timeoutMs ?? this.options.requestTimeoutMs ?? 60_000,
				);
				this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
				this.sendFrame({ kind: "request", id, method, params });
			};
			if (this.state.status === "connected") send();
			else if (this.state.status === "failed") reject(new AgentClientError(this.state.error));
			else this.queuedWhileConnecting.push({ send, reject });
		});
	}

	onSessionEvent(listener: (envelope: SessionEventEnvelope) => void): () => void {
		this.sessionListeners.add(listener);
		return () => this.sessionListeners.delete(listener);
	}

	onTerminalEvent(listener: (event: TerminalEvent) => void): () => void {
		this.terminalListeners.add(listener);
		return () => this.terminalListeners.delete(listener);
	}

	onGlobalEvent(listener: (event: GlobalEvent) => void): () => void {
		this.globalListeners.add(listener);
		return () => this.globalListeners.delete(listener);
	}

	onConnectionChange(listener: (state: ConnectionState) => void): () => void {
		this.connectionListeners.add(listener);
		return () => this.connectionListeners.delete(listener);
	}

	reconnectNow(): void {
		if (this.closed || this.state.status !== "disconnected") return;
		clearTimeout(this.reconnectTimer);
		this.reconnectTimer = undefined;
		this.connect();
	}

	close(): void {
		this.closed = true;
		this.stopSync();
		clearInterval(this.heartbeatTimer);
		clearTimeout(this.stableTimer);
		clearTimeout(this.reconnectTimer);
		this.socket?.close(1000, "client closed");
		this.failPending({ code: "disconnected", message: "Client closed" });
	}

	private setState(state: ConnectionState): void {
		this.state = state;
		for (const listener of this.connectionListeners) listener(state);
	}

	private connect(): void {
		if (this.closed) return;
		clearInterval(this.heartbeatTimer);
		this.workers = undefined;
		this.setState({ status: "connecting", attempt: this.attempt });
		const Impl = this.options.WebSocketImpl ?? globalThis.WebSocket;
		const socket = new Impl(this.options.url);
		this.socket = socket;

		socket.onopen = () => {
			this.sendFrame({
				kind: "hello",
				protocolVersion: PROTOCOL_VERSION,
				minProtocolVersion: MIN_PROTOCOL_VERSION,
				token: this.options.token,
				clientName: this.options.clientName,
				capabilities: this.options.workerControl
					? ["workers.manage.v1"]
					: [
							"interaction.ask",
							"sessions.worker.v1",
							...(this.options.loadSync && !this.skipSync ? ["sync.chord.v1"] : []),
						],
			});
		};
		socket.onmessage = (message) => {
			if (this.socket !== socket) return;
			this.lastReceivedAt = Date.now();
			let frame: ServerFrame;
			try {
				frame = JSON.parse(typeof message.data === "string" ? message.data : String(message.data));
			} catch {
				return;
			}
			this.handleFrame(frame);
		};
		socket.onclose = (event) => {
			if (this.socket !== socket) return;
			this.lost(event.reason || `code ${event.code}`);
		};
		socket.onerror = () => {
			// onclose follows and handles reconnection.
		};
	}

	private stopSync() {
		this.liveSync = undefined;
		const channel = this.channel;
		this.channel = undefined;
		channel?.close();
	}

	private async startSync(frame: Extract<ServerFrame, { kind: "welcome" }>, socket: WebSocket) {
		const current = () => this.socket === socket && !this.closed && !this.skipSync && this.state.status !== "failed";
		const lost = () => {
			if (!current()) return;
			// An unavailable chunk or incompatible Chord handshake should not trap clients in a reconnect loop.
			this.skipSync = true;
			socket.close(4002, "sync unavailable");
		};
		const timer = setTimeout(lost, 20_000);
		try {
			const { openSync } = await this.options.loadSync!();
			if (!current()) return;
			const channel = openSync({
				member: frame.capabilities?.includes("collaboration.member") ?? false,
				send: (data) => {
					if (current()) this.sendFrame({ kind: "chord", data });
				},
				event: (envelope) => {
					if (current()) this.handleFrame({ kind: "session_event", envelope });
				},
				gap: () => {
					if (current()) for (const listener of this.gaps) listener();
				},
				lost,
			});
			this.channel = channel;
			const sync = await channel.ready;
			if (!current() || this.channel !== channel) return;
			this.liveSync = sync;
			this.welcome(frame);
		} catch {
			lost();
		} finally {
			clearTimeout(timer);
		}
	}

	private handleFrame(frame: ServerFrame): void {
		switch (frame.kind) {
			case "welcome": {
				if (this.state.status !== "connecting" || !this.socket) return;
				this.workers = frame.workers;
				if (this.options.loadSync && !this.skipSync && frame.capabilities?.includes("sync.chord.v1"))
					void this.startSync(frame, this.socket);
				else this.welcome(frame);
				return;
			}
			case "chord":
				this.channel?.receive(frame.data);
				return;
			case "chord_unavailable":
				this.skipSync = true;
				this.socket?.close(4002, "sync unavailable");
				return;
			case "pong":
				return;
			case "response": {
				const pending = this.pending.get(frame.id);
				if (!pending) return;
				this.pending.delete(frame.id);
				clearTimeout(pending.timer);
				if (frame.ok) pending.resolve(frame.result);
				else pending.reject(new AgentClientError(frame.error));
				return;
			}
			case "session_event": {
				if (this.workers) {
					const slot = sessionWorker(frame.envelope.sessionId);
					const worker = this.workers.find((entry) => entry.slot === slot);
					if (!worker?.ready || frame.envelope.workerGeneration !== worker.generation) return;
				}
				for (const listener of this.sessionListeners) listener(frame.envelope);
				return;
			}
			case "terminal_event":
				for (const listener of this.terminalListeners) listener(frame.event);
				return;
			case "global_event":
				if (frame.event.type === "worker_changed") {
					const { worker } = frame.event;
					if (!this.workers) return;
					this.workers = this.workers.map((entry) => (entry.slot === worker.slot ? worker : entry));
					if (this.state.status !== "connected") return;
					// Preserve the socket identity used to guard unrelated in-flight requests.
					this.state.workers = this.workers;
				}
				for (const listener of this.globalListeners) listener(frame.event);
				return;
			case "fatal":
				clearInterval(this.heartbeatTimer);
				clearTimeout(this.stableTimer);
				this.stopSync();
				this.setState({ status: "failed", error: frame.error });
				for (const queued of this.queuedWhileConnecting.splice(0)) queued.reject(new AgentClientError(frame.error));
				this.failPending(frame.error);
				this.socket?.close();
				return;
		}
	}

	private welcome(frame: Extract<ServerFrame, { kind: "welcome" }>) {
		clearTimeout(this.stableTimer);
		this.stableTimer = setTimeout(() => {
			this.attempt = 0;
		}, STABLE_CONNECTION_MS);
		this.setState({
			status: "connected",
			environment: frame.environment,
			instanceId: frame.instanceId,
			...(this.workers && { workers: this.workers }),
			capabilities: frame.capabilities ?? [],
		});
		clearInterval(this.heartbeatTimer);
		if (this.hasCapability("heartbeat")) {
			this.previousTickAt = Date.now();
			this.heartbeatTimer = setInterval(() => {
				const now = Date.now();
				const late = now - this.previousTickAt > 10_000;
				this.previousTickAt = now;
				if (late) this.lastReceivedAt = now;
				if (now - this.lastReceivedAt >= 20_000) {
					// Abandon the socket now: on a dead link the browser only fires onclose after its closing
					// handshake times out (about a minute in Chromium), which would delay the reconnect.
					const dead = this.socket;
					if (dead) {
						dead.onopen = dead.onmessage = dead.onclose = dead.onerror = null;
						try {
							dead.close(4000, "heartbeat timeout");
						} catch {
							// already closing
						}
					}
					this.lost("heartbeat timeout");
					return;
				}
				this.sendFrame({ kind: "ping", nonce: String(++this.nextNonce) });
			}, 5000);
		}
		for (const queued of this.queuedWhileConnecting.splice(0)) queued.send();
	}

	/** The current socket is gone (closed, or abandoned after a heartbeat timeout): fail requests, schedule a reconnect. */
	private lost(reason: string): void {
		clearInterval(this.heartbeatTimer);
		clearTimeout(this.stableTimer);
		this.socket = undefined;
		this.stopSync();
		this.failPending({ code: "disconnected", message: "Connection lost" });
		if (this.closed || this.state.status === "failed") return;
		const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]!;
		this.attempt++;
		this.setState({ status: "disconnected", reason, retryInMs: delay });
		this.reconnectTimer = setTimeout(() => this.connect(), delay);
	}

	private sendFrame(frame: ClientFrame): void {
		this.socket?.send(JSON.stringify(frame));
	}

	private failPending(error: ProtocolError): void {
		for (const [id, pending] of this.pending) {
			clearTimeout(pending.timer);
			pending.reject(new AgentClientError(error));
			this.pending.delete(id);
		}
	}
}
