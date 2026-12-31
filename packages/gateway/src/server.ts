/**
 * The protocol endpoint: HTTP for health, pairing and the bundled web client, WebSocket for everything else.
 * The same protocol session also runs over relay tunnels (relay.ts), through `accept()`.
 *
 * The gateway can run shell commands, so the checks here are deliberately strict: Host and Origin are validated on
 * upgrade, the first frame must carry a token (compared in constant time), and failed attempts are rate-limited per
 * address. Do not loosen them.
 */

import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import {
	type ClientFrame,
	type EnvironmentInfo,
	type GlobalEvent,
	type MethodName,
	MIN_PROTOCOL_VERSION,
	PROTOCOL_VERSION,
	type ProtocolError,
	protocolMismatch,
	type ServerFrame,
	type SessionEventEnvelope,
	type SessionState,
	type WorkerState,
} from "@argonium/shared";
import { type WebSocket, WebSocketServer } from "ws";
import { serveWeb } from "../../server/web-assets.ts";
import { accessVersion, isAdmin, roleOf } from "./access.ts";
import { type GatewayConfig, log } from "./config.ts";
import { AttemptLimiter, type DeviceStore, OWNER_ID } from "./devices.ts";
import { pagedEnvelope } from "./history.ts";

export interface ClientConnection {
	readonly id: string;
	readonly name: string;
	/** Sessions whose events this client receives. */
	readonly attached: Set<string>;
	readonly closed?: boolean;
	/** A negotiated, read-only projection on the outer gateway only. */
	sync?: {
		receive(data: string): void;
		publish(envelope: SessionEventEnvelope): void;
		refresh(): void;
		workerChanged(worker: WorkerState): void;
	};
	paged?: Set<string>;
	/** The paired device behind this connection; undefined for the gateway's own token. */
	readonly deviceId?: string;
	/** The person behind this connection; the gateway's own token is the owner. */
	readonly userId: string;
	readonly via: "direct" | "relay";
	readonly loopback?: boolean;
	readonly workerControl?: boolean;
	readonly localDesktop?: boolean;
	/** Push a frame to this client alone (terminal output, uploads): everything that is not a broadcast. */
	send(frame: ServerFrame): void;
	/** Run when this client goes away, to drop what it subscribed to. */
	onClose(listener: () => void): () => void;
}

export type ClientIdentity = Pick<
	ClientConnection,
	"id" | "name" | "userId" | "deviceId" | "via" | "loopback" | "localDesktop" | "workerControl"
>;

/** Revocation must take effect even when a transport never completes its close handshake. */
export function createConnection(identity: ClientIdentity, send: ClientConnection["send"]) {
	const listeners = new Set<() => void>();
	let closed = false;
	const client: ClientConnection & { close(): void } = {
		...identity,
		attached: new Set(),
		get closed() {
			return closed;
		},
		send(frame) {
			if (closed) return;
			if (client.sync && frame.kind === "session_event") return client.sync.publish(frame.envelope);
			if (client.sync && frame.kind === "global_event" && frame.event.type === "shared_changed")
				return client.sync.refresh();
			send(frame);
		},
		onClose(listener) {
			if (closed) listener();
			else listeners.add(listener);
			return () => void listeners.delete(listener);
		},
		close() {
			if (closed) return;
			closed = true;
			client.attached.clear();
			client.paged?.clear();
			for (const listener of listeners) listener();
			listeners.clear();
		},
	};
	return client;
}

/** One client's byte pipe, whatever carries it: a WebSocket, or an encrypted relay tunnel. */
export interface Transport {
	readonly desktopOrigin?: boolean;
	send(text: string): void;
	close(code?: number, reason?: string): void;
	onMessage(listener: (text: string) => void): void;
	onClose(listener: () => void): void;
	/** Where the client is, for rate limiting. */
	readonly remote: string;
	readonly via: "direct" | "relay";
}

export class RequestError extends Error {
	constructor(
		readonly code: ProtocolError["code"],
		message: string,
	) {
		super(message);
	}
}

export type RequestHandler = (method: MethodName, params: unknown, client: ClientConnection) => Promise<unknown>;

export interface GatewayServer {
	readonly http: Server;
	/** Run a protocol session over a transport. */
	accept(transport: Transport): void;
	connections(): ClientConnection[];
	/** A replacement execution owner has a new replay sequence. Disconnect all old consumers. */
	reset(): void;
	workerChanged(worker: WorkerState): void;
	broadcastSessionEvent(envelope: SessionEventEnvelope, previous: SessionState): void;
	broadcastGlobalEvent(event: GlobalEvent): void;
	listen(): Promise<void>;
	close(): Promise<void>;
}

export function createGatewayServer(options: {
	config: GatewayConfig;
	devices: DeviceStore;
	environment: EnvironmentInfo;
	capabilities: string[];
	desktopMethods: readonly MethodName[];
	handle: RequestHandler;
	ready?(): boolean;
	workers?(): WorkerState[];
	workerControl?: boolean;
	connected?(client: ClientConnection): void;
	connectSync?(
		client: ClientConnection,
		developer: boolean,
		read: RequestHandler,
		lost: () => void,
	): NonNullable<ClientConnection["sync"]>;
}): GatewayServer {
	const { config, devices } = options;
	let instanceId = randomUUID();
	// Legacy clients only understand a single, gateway-wide replay epoch.
	let legacyId = instanceId;
	const selective = new WeakSet<ClientConnection>();
	const clients = new Map<Transport, ReturnType<typeof createConnection>>();
	const versions = new WeakMap<ClientConnection, string>();
	const limiter = new AttemptLimiter();

	const json = (response: ServerResponse, status: number, body: unknown) => {
		response.writeHead(status, {
			"content-type": "application/json",
			"cache-control": "no-store",
			// Pairing is guarded by its one-time code, not by the caller's origin: the desktop app and a web client
			// served from elsewhere both have to reach it.
			"access-control-allow-origin": "*",
			"access-control-allow-headers": "content-type",
		});
		response.end(JSON.stringify(body));
	};

	const http = createServer((request, response) => {
		if (!hostAllowed(request, config)) {
			response.writeHead(403).end();
			return;
		}
		const path = new URL(request.url ?? "/", "http://gateway").pathname;
		if (path === "/healthz") {
			const ok = options.ready?.() ?? true;
			return json(response, ok ? 200 : 503, { ok, name: options.environment.name });
		}
		if (path === "/pair") {
			if (request.method === "OPTIONS") return json(response, 204, {});
			if (request.method !== "POST") return json(response, 405, { error: "POST only" });
			const remote = request.socket.remoteAddress ?? "unknown";
			if (limiter.blocked(remote)) return json(response, 429, { error: "Too many attempts. Try again later." });
			let body = "";
			request.on("data", (chunk) => {
				body += chunk;
				if (body.length > 4096) request.destroy();
			});
			request.on("end", () => {
				try {
					const { code, name } = JSON.parse(body) as { code?: string; name?: string };
					const paired = typeof code === "string" ? devices.redeem(code, name) : undefined;
					if (!paired) {
						limiter.fail(remote);
						return json(response, 403, { error: "That pairing code is wrong or has expired." });
					}
					log(`paired device ${paired.device.id} (${paired.device.name})`);
					json(response, 200, { token: paired.token, deviceId: paired.device.id, gateway: options.environment.name });
				} catch {
					json(response, 400, { error: "Bad request" });
				}
			});
			return;
		}
		if (!config.webRoot) {
			response
				.writeHead(404)
				.end("No web client is bundled with this gateway. Build it (bun run build), or set ARGONIUM_WEB_ROOT.");
			return;
		}
		// Static files only, confined to webRoot; unknown paths fall back to the app shell.
		void serveWeb(config.webRoot, path, request, response);
	});

	const wss = new WebSocketServer({ noServer: true, maxPayload: 32 * 1024 * 1024 });
	http.on("upgrade", (request, socket, head) => {
		if (!hostAllowed(request, config) || !originAllowed(request, config)) {
			socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
			socket.destroy();
			return;
		}
		wss.handleUpgrade(request, socket, head, (ws: WebSocket) => {
			accept({
				send: (text) => {
					if (ws.readyState === ws.OPEN) ws.send(text);
				},
				close: (code, reason) => ws.close(code, reason),
				onMessage: (listener) => void ws.on("message", (data) => listener(String(data))),
				onClose: (listener) => void ws.on("close", listener),
				remote: request.socket.remoteAddress ?? "unknown",
				desktopOrigin: DESKTOP_ORIGINS.has(request.headers.origin ?? ""),
				via: "direct",
			});
		});
	});

	const sendFrame = (transport: Transport, frame: ServerFrame) => transport.send(JSON.stringify(frame));

	function accept(transport: Transport) {
		let client: ReturnType<typeof createConnection> | undefined;
		const helloTimer = setTimeout(() => transport.close(4401, "hello timeout"), 10_000);

		transport.onMessage((text) => {
			let frame: ClientFrame;
			try {
				frame = JSON.parse(text) as ClientFrame;
			} catch {
				transport.close(4400, "bad frame");
				return;
			}
			if (!client) {
				clearTimeout(helloTimer);
				const capabilities = frame.kind === "hello" && Array.isArray(frame.capabilities) ? frame.capabilities : [];
				const wantsControl = capabilities.includes("workers.manage.v1");
				const control = !!options.workerControl && wantsControl;
				const workers = !control && capabilities.includes("sessions.worker.v1") ? options.workers?.() : undefined;
				if (!control && options.ready && !options.ready() && !workers?.some((worker) => worker.ready))
					return transport.close(1012, "execution restarting");
				const refuse = (message: string) => {
					sendFrame(transport, { kind: "fatal", error: { code: "unauthorized", message } });
					transport.close(4401, "unauthorized");
				};
				if (limiter.blocked(transport.remote)) return refuse("Too many failed attempts. Try again later.");
				const token = frame.kind === "hello" && typeof frame.token === "string" ? frame.token : "";
				const device = devices.verify(token);
				if (frame.kind !== "hello" || (!device && !tokenMatches(token, config.token))) {
					limiter.fail(transport.remote);
					return refuse("Invalid token");
				}
				const mismatch = protocolMismatch(
					{ version: PROTOCOL_VERSION, min: MIN_PROTOCOL_VERSION },
					{ version: frame.protocolVersion, min: frame.minProtocolVersion ?? frame.protocolVersion },
				);
				if (mismatch) {
					sendFrame(transport, {
						kind: "fatal",
						error: { code: "protocol_mismatch", message: "Incompatible protocol version", mismatch },
					});
					transport.close(4426, "protocol mismatch");
					return;
				}
				const user = devices.users.get(device ? devices.userOf(device) : OWNER_ID);
				if (!user) return refuse("Unknown user");
				const role = roleOf(user);
				const loopback = transport.via === "direct" && LOOPBACK.has(transport.remote.replace(/^::ffff:/, ""));
				if (wantsControl && (!loopback || device || user.id !== OWNER_ID))
					return refuse("Local gateway owner required.");
				if (wantsControl && !control) {
					sendFrame(transport, {
						kind: "fatal",
						error: { code: "not_found", message: "Gateway is not in worker mode." },
					});
					return transport.close(4404, "no workers");
				}
				if (device) devices.touch(device.id);
				client = createConnection(
					{
						id: randomUUID(),
						name: String(frame.clientName ?? "client"),
						...(device ? { deviceId: device.id } : {}),
						userId: device ? devices.userOf(device) : OWNER_ID,
						via: transport.via,
						loopback,
						...(control ? { workerControl: true } : {}),
						localDesktop: !!(config.desktopPipe && role === "owner" && loopback && !device && transport.desktopOrigin),
					},
					(pushed) => sendFrame(transport, pushed),
				);
				clients.set(transport, client);
				versions.set(client, accessVersion(user)!);
				if (workers) selective.add(client);
				if (!control) options.connected?.(client);
				if (!control && options.connectSync && capabilities.includes("sync.chord.v1")) {
					client.sync = options.connectSync(client, isAdmin(user), options.handle, () => {
						const peer = clients.get(transport);
						if (!peer) return;
						clients.delete(transport);
						peer.close();
						// Relay tunnels propagate frames but do not preserve WebSocket close codes.
						sendFrame(transport, { kind: "chord_unavailable" });
						transport.close(4002, "sync unavailable");
					});
				}
				const sync = client.sync ? ["sync.chord.v1"] : [];
				sendFrame(transport, {
					kind: "welcome",
					protocolVersion: PROTOCOL_VERSION,
					minProtocolVersion: MIN_PROTOCOL_VERSION,
					environment:
						role === "member"
							? {
									...options.environment,
									hostname: "",
									homeDir: "",
									folderlessDefaultRoot: undefined,
									sandbox: { supported: false },
								}
							: options.environment,
					instanceId: workers ? instanceId : legacyId,
					...(workers && role !== "member" ? { workers } : {}),
					capabilities: control
						? ["heartbeat", "workers.manage.v1"]
						: role === "member"
							? ["heartbeat", "users", "devices", "collaboration.roles", "collaboration.member", ...sync]
							: [
									...sync,
									...(workers ? ["sessions.worker.v1"] : []),
									...(client.localDesktop ? options.desktopMethods : []),
									...options.capabilities.filter(
										(c) =>
											role === "owner" ||
											![
												"aiServices",
												"git.write",
												"network.proxy",
												"settings.prompt",
												"onboarding",
												"subagents.customize",
												"plugins",
												"providers.account",
												"providers.multiAccount",
												"mcp",
												"projects.trust",
												"sessions.reloadResources",
											].includes(c),
									),
									"collaboration.roles",
									...(role === "owner" ? ["collaboration.owner"] : []),
								],
					user: { id: client.userId },
				});
				return;
			}
			if (!clients.has(transport)) return;
			if (frame.kind === "chord") {
				if (!client.sync || typeof frame.data !== "string" || frame.data.length > 64 * 1024)
					return transport.close(4400, "invalid sync frame");
				client.sync.receive(frame.data);
				return;
			}
			if (frame.kind === "ping") {
				sendFrame(transport, { kind: "pong", nonce: frame.nonce });
				return;
			}
			if (frame.kind !== "request") return;
			const { id, method, params } = frame;
			if (!client.localDesktop && options.desktopMethods.includes(method)) {
				sendFrame(transport, {
					kind: "response",
					id,
					ok: false,
					error: { code: "forbidden", message: "Local Desktop required." },
				});
				return;
			}
			options.handle(method, params ?? {}, client).then(
				(result) => {
					if (clients.has(transport)) sendFrame(transport, { kind: "response", id, ok: true, result });
				},
				(error: unknown) => {
					if (!clients.has(transport)) return;
					const known = error instanceof RequestError;
					if (!known) log(`request ${method} failed:`, error);
					sendFrame(transport, {
						kind: "response",
						id,
						ok: false,
						error: {
							code: known ? error.code : "internal",
							message:
								!known && !isAdmin(devices.users.get(client!.userId))
									? "Request failed"
									: error instanceof Error
										? error.message
										: String(error),
						},
					});
				},
			);
		});

		transport.onClose(() => {
			clearTimeout(helloTimer);
			clients.delete(transport);
			client?.close();
		});
	}

	devices.users.onChanged(() => {
		for (const [transport, client] of clients) {
			const user = devices.users.get(client.userId);
			if (versions.get(client) !== accessVersion(user)) {
				// Invalidate attachments, terminal sends and outstanding responses before reconnect.
				clients.delete(transport);
				client.close();
				transport.close(4001, "access changed");
			} else sendFrame(transport, { kind: "global_event", event: { type: "users_changed" } });
		}
	});

	devices.onRevoked((deviceId) => {
		for (const [transport, client] of clients) {
			if (client.deviceId !== deviceId) continue;
			clients.delete(transport);
			client.close();
			sendFrame(transport, { kind: "fatal", error: { code: "unauthorized", message: "This device was revoked." } });
			transport.close(4401, "revoked");
		}
	});

	return {
		http,
		accept,
		connections: () => [...clients.values()].filter((client) => !client.workerControl),
		workerChanged(worker) {
			if (!worker.ready) legacyId = randomUUID();
			for (const [transport, client] of clients) {
				if (client.workerControl) continue;
				if (!selective.has(client)) {
					if (worker.ready) continue;
					clients.delete(transport);
					client.close();
					transport.close(1012, "execution restarting");
					continue;
				}
				const developer = isAdmin(devices.users.get(client.userId));
				if (developer) client.send({ kind: "global_event", event: { type: "worker_changed", worker } });
				// Member clients only see the resulting authorized view, never the worker directory.
				if (client.sync) client.sync.workerChanged(worker);
				else client.send({ kind: "global_event", event: { type: developer ? "sessions_changed" : "shared_changed" } });
			}
		},
		reset() {
			instanceId = legacyId = randomUUID();
			for (const [transport, client] of clients) {
				if (client.workerControl) continue;
				clients.delete(transport);
				client.close();
				transport.close(1012, "execution restarting");
			}
		},
		broadcastSessionEvent(envelope, previous) {
			let full: string | undefined;
			let paged: string | undefined;
			for (const [transport, client] of clients) {
				if (!client.attached.has(envelope.sessionId) || !isAdmin(devices.users.get(client.userId))) continue;
				if (client.paged?.has(envelope.sessionId)) {
					paged ??= JSON.stringify({ kind: "session_event", envelope: pagedEnvelope(envelope, previous) });
					transport.send(paged);
				} else {
					full ??= JSON.stringify({ kind: "session_event", envelope });
					transport.send(full);
				}
			}
		},
		broadcastGlobalEvent(event) {
			for (const [transport, client] of clients) {
				if (client.workerControl || !isAdmin(devices.users.get(client.userId))) continue;
				if ((event.type === "auth_flow" || event.type === "plugins_status") && client.userId !== OWNER_ID) continue;
				if (client.sync && (event.type === "sessions_changed" || event.type === "session_unloaded")) {
					client.sync.refresh();
					if (event.type === "sessions_changed") continue;
				}
				sendFrame(transport, { kind: "global_event", event });
			}
		},
		listen: () =>
			new Promise((resolve, reject) => {
				http.once("error", reject);
				http.listen(config.port, config.host, () => {
					http.off("error", reject);
					resolve();
				});
			}),
		async close() {
			for (const [transport, client] of clients) {
				clients.delete(transport);
				client.close();
				transport.close(1001, "gateway shutting down");
			}
			wss.close();
			await new Promise<void>((resolve) => {
				http.close(() => resolve());
				// An unfinished HTTP request must not hold the writer lock during shutdown.
				http.closeAllConnections();
			});
		},
	};
}

function tokenMatches(candidate: string, token: string): boolean {
	const a = Buffer.from(candidate);
	const b = Buffer.from(token);
	return a.length === b.length && timingSafeEqual(a, b);
}

// Embedded desktop assets. Tauri uses a custom protocol on macOS/Linux and a virtual host on Windows.
const DESKTOP_ORIGINS = new Set([
	"argonium://app",
	"tauri://localhost",
	"http://tauri.localhost",
	"http://argonium.localhost",
]);

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]", "::1"]);

/** DNS-rebinding guard: a loopback-bound gateway only answers to loopback Host headers. */
function hostAllowed(request: IncomingMessage, config: GatewayConfig): boolean {
	if (!LOOPBACK.has(config.host)) return true;
	const host = (request.headers.host ?? "").replace(/:\d+$/, "").toLowerCase();
	return LOOPBACK.has(host);
}

/**
 * Browsers send Origin; it must be the gateway's own, allow-listed, or the desktop app's page.
 * Non-browser clients send none. The token is still required after this.
 */
function originAllowed(request: IncomingMessage, config: GatewayConfig): boolean {
	const origin = request.headers.origin;
	if (!origin || DESKTOP_ORIGINS.has(origin)) return true;
	if (config.allowedOrigins.includes(origin)) return true;
	try {
		return new URL(origin).host === request.headers.host;
	} catch {
		return false;
	}
}
