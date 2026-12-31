import type { MethodName, SharedConversation } from "@argonium/shared";
import { createHost, defineFacet, type IpcPort, ipcLink, type Link, type Reference } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { isAdmin } from "../access.ts";
import { type GatewayConfig, log } from "../config.ts";
import type { User } from "../devices.ts";
import { pagedEnvelope } from "../history.ts";
import { type ClientIdentity, createConnection, RequestError } from "../server.ts";
import { Delivery, Execution, type Push, type Response, WorkerHost } from "./channel.ts";
import { openExecution } from "./execution.ts";

/** Only identities and project access cross the link. Pairing tokens stay on the gateway. */
class UserMirror {
	private users = new Map<string, User>();
	private listeners = new Set<() => void>();
	get(id: string) {
		return this.users.get(id);
	}
	onChanged(listener: () => void) {
		this.listeners.add(listener);
	}
	replace(json: string) {
		this.users = new Map((JSON.parse(json) as User[]).map((user) => [user.id, user]));
		for (const listener of this.listeners) listener();
	}
}

export async function serveExecution(link: Link) {
	const host = createHost({ address: WorkerHost(), principal: { kind: "worker" }, onError: log });
	const users = new UserMirror();
	const clients = new Map<string, ReturnType<typeof createConnection>>();
	let delivery: Reference<typeof Delivery> | undefined;
	let opening: ReturnType<typeof openExecution> | undefined;
	let closing: Promise<void> | undefined;
	let sharded = false;
	function push(message: Push) {
		if (closing || !delivery) return;
		void delivery.deliver(JSON.stringify(message), context).catch((error) => {
			if (closing) return;
			// A lost delta invalidates replay for this connection. Force a new generation.
			log("Execution delivery failed", error);
			link.close();
		});
	}
	function shutdown() {
		closing ??= (async () => {
			for (const client of clients.values()) client.close();
			clients.clear();
			const execution = await opening?.catch(() => undefined);
			await execution?.close();
		})();
		return closing;
	}

	const facet = defineFacet((f) =>
		f.serve(Execution, () => ({
			async initialize(input) {
				if (opening || closing) throw new Error("Execution already started");
				users.replace(input.users);
				const config: GatewayConfig = JSON.parse(input.config);
				sharded = !!config.shard;
				delivery = await host.get(Delivery, {}, context);
				if (closing) throw new Error("Execution shutting down");
				opening = openExecution(config, users, {
					connections: () => [...clients.values()],
					broadcastGlobalEvent: (global) => push({ global }),
					turnEnded: (turnEnded) => push({ turnEnded }),
					fallbackChanged: (fallback) => push({ fallback }),
					broadcastSessionEvent(envelope, previous) {
						// Send at most two frames. The old, potentially very large state stays in the worker.
						const full: string[] = [],
							paged: string[] = [];
						for (const client of clients.values()) {
							if (!client.attached.has(envelope.sessionId) || !isAdmin(users.get(client.userId))) continue;
							(client.paged?.has(envelope.sessionId) ? paged : full).push(client.id);
						}
						if (full.length) push({ recipients: full, frame: { kind: "session_event", envelope } });
						if (paged.length)
							push({
								recipients: paged,
								frame: { kind: "session_event", envelope: pagedEnvelope(envelope, previous) },
							});
					},
				});
				return JSON.stringify((await opening).info);
			},
			async connectClient(json) {
				const identity: ClientIdentity = JSON.parse(json);
				const client = createConnection(identity, (frame) => push({ recipients: [identity.id], frame }));
				clients.set(identity.id, client);
				return null;
			},
			async disconnectClient(id) {
				clients.get(id)?.close();
				clients.delete(id);
				return null;
			},
			async updateUsers(snapshot) {
				users.replace(snapshot);
				return null;
			},

			async projectTarget({ cwd, userId, fallback }) {
				return (await opening)!.projectTarget(cwd, userId, fallback);
			},
			async temporaryTrust() {
				return JSON.stringify((await opening)!.temporaryTrust());
			},
			async refresh(change) {
				await (await opening)!.refresh(JSON.parse(change));
				return null;
			},
			async request({ connection, name, params }) {
				const client = clients.get(connection);
				if (!client || closing) throw new Error("Connection closed");
				let result: Response;
				try {
					const execution = (await opening)!;
					const value = await execution.handle(name as MethodName, JSON.parse(params), client);
					if (name === "collaboration.list" && sharded) {
						// Internal sort key only. The router strips it before exposing the authorized view.
						for (const session of (value as { sessions: SharedConversation[] }).sessions)
							Object.assign(session, { modifiedAt: execution.modifiedAt(session.sessionId) });
					}
					result = { ok: true, value };
				} catch (error) {
					result =
						error instanceof RequestError
							? { ok: false, error: { code: error.code, message: error.message } }
							: {
									ok: false,
									internal: true,
									error: { code: "internal", message: error instanceof Error ? error.message : String(error) },
								};
				}
				return JSON.stringify(result);
			},
			async shutdown() {
				await shutdown();
				return null;
			},
		})),
	);
	await host.load([{ name: "@argonium/execution", facet }], context);
	host.connect(link, { principal: { kind: "gateway" }, trusted: true }, context);
	return () => shutdown().finally(() => host.close(context));
}

export async function runWorker() {
	if (!process.send || !process.connected) throw new Error("Execution requires a gateway IPC channel");
	const link = ipcLink(process as IpcPort);
	const serving = serveExecution(link);
	let stopping = false;
	async function stop() {
		if (stopping) return;
		stopping = true;
		const deadline = setTimeout(() => process.exit(1), 5000);
		try {
			await (await serving)();
			clearTimeout(deadline);
			process.exit(0);
		} catch (error) {
			log("Worker shutdown failed", error);
			process.exit(1);
		}
	}
	for (const event of ["disconnect", "SIGTERM", "SIGINT"] as const) process.once(event, stop);
	await serving;
}
