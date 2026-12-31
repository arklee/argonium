import { createHost, defineFacet, type Link, type Reference, TellingLink } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { isAdmin } from "../access.ts";
import { type GatewayConfig, log } from "../config.ts";
import type { UserStore } from "../devices.ts";
import { type ClientConnection, type ClientIdentity, RequestError, type RequestHandler } from "../server.ts";
import type { TemporaryTrust } from "../settings.ts";
import { Delivery, Execution, GatewayHost, type Push, type Response, WorkerHost } from "./channel.ts";
import type { ExecutionEndpoint, ExecutionInfo, Refresh } from "./execution.ts";

/** One gateway host per execution generation. Never rebind an old call to a replacement writer. */
export function executionConnection(
	link: Link,
	users: UserStore,
	endpoint: ExecutionEndpoint,
	lost: () => void,
	generation?: string,
) {
	const host = createHost({ address: GatewayHost(), principal: { kind: "gateway" }, onError: log });
	const clients = new Map<string, ClientConnection>();
	const removeListeners = new Map<string, () => void>();
	const registered = new WeakMap<ClientConnection, Promise<unknown>>();
	let synchronized: Promise<unknown> | undefined;
	let remote: Reference<typeof Execution> | undefined;
	let active = true;
	function fail(error: unknown) {
		if (!active) return;
		active = false;
		route.suspend(WorkerHost());
		log("Execution channel closed", error);
		lost();
	}
	const facet = defineFacet((f) =>
		f.serve(Delivery, () => ({
			async deliver(json) {
				if (!active) return null;
				const message: Push = JSON.parse(json);
				if ("fallback" in message) {
					endpoint.fallbackChanged?.(message.fallback);
					return null;
				}
				if ("turnEnded" in message) {
					endpoint.turnEnded?.(message.turnEnded);
					return null;
				}
				if ("global" in message) {
					endpoint.broadcastGlobalEvent(message.global);
					return null;
				}
				if (generation && message.frame.kind === "session_event") message.frame.envelope.workerGeneration = generation;
				for (const id of message.recipients) {
					const client = clients.get(id);
					if (!client || (message.frame.kind === "session_event" && !isAdmin(users.get(client.userId)))) continue;
					client.send(message.frame);
				}
				return null;
			},
		})),
	);
	let routed = false;
	const route = host.route(
		WorkerHost,
		{
			authorize: (principal) => principal.kind === "gateway",
			resolve: async () => {
				if (routed || !active) throw new Error("Execution generation ended");
				routed = true;
				return {
					principal: { kind: "worker" },
					trusted: true,
					link: new TellingLink(link, {
						linkLost: () => fail("heartbeat or protocol failure"),
						linkClosed: () => fail("worker disconnected"),
					}),
				};
			},
		},
		context,
	);

	const handle: RequestHandler = async (name, params, client) => {
		// Wait only for identity changes. A pending prompt must never block its approval.
		await registered.get(client);
		await synchronized;
		const unavailable = () => new RequestError("unavailable", "Execution worker is restarting");
		if (!active || !clients.has(client.id)) throw unavailable();
		let result: Response;
		try {
			result = JSON.parse(
				await remote!.request({ connection: client.id, name, params: JSON.stringify(params) }, context),
			);
		} catch (error) {
			if (!active) throw unavailable();
			throw error;
		}
		if (!active) throw unavailable();
		if (result.ok) return result.value;
		// The public server redacts untyped errors for members.
		if (result.internal) throw new Error(result.error.message);
		throw new RequestError(result.error.code, result.error.message);
	};

	return {
		async start(config: GatewayConfig): Promise<ExecutionInfo> {
			await host.load([{ name: "@argonium/gateway", facet }], context);
			remote = await host.get(Execution, {}, context);
			const providerEnv = { ...config.providerEnv };
			delete providerEnv.ARGONIUM_TOKEN;
			const info = await remote.initialize(
				{
					config: JSON.stringify({ ...config, providerEnv, token: "", relay: undefined }),
					users: JSON.stringify(users.list()),
				},
				context,
			);
			return JSON.parse(info);
		},
		handle,
		projectTarget: (cwd: string, userId: string, fallback = "") =>
			remote!.projectTarget({ cwd, userId, fallback }, context),
		async temporaryTrust(): Promise<TemporaryTrust> {
			return JSON.parse(await remote!.temporaryTrust(context));
		},
		async refresh(change: Refresh) {
			if (!active) throw new Error("Execution unavailable");
			await remote!.refresh(JSON.stringify(change), context);
		},
		connected(client: ClientConnection) {
			if (!active || client.closed || clients.has(client.id)) return;
			const { id, name, userId, deviceId, via, loopback, localDesktop } = client;
			const identity: ClientIdentity = { id, name, userId, deviceId, via, loopback, localDesktop };
			clients.set(id, client);
			registered.set(client, remote!.connectClient(JSON.stringify(identity), context).catch(fail));
			const remove = client.onClose(() => {
				removeListeners.delete(id);
				if (clients.delete(id) && active) void remote!.disconnectClient(id, context).catch(fail);
			});
			removeListeners.set(id, remove);
		},
		updateUsers() {
			synchronized = remote!.updateUsers(JSON.stringify(users.list()), context).catch(fail);
		},

		async close() {
			const graceful = active && remote;
			active = false;
			clients.clear();
			for (const remove of removeListeners.values()) remove();
			removeListeners.clear();
			try {
				if (graceful) await graceful.shutdown(context);
			} finally {
				await host.close(context);
				link.close();
			}
		},
	};
}
