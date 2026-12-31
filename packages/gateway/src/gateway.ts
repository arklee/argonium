/** The gateway owns public transports, authenticated identities and access decisions. */
import type { MethodParams } from "@argonium/shared";
import type { GatewayConfig } from "./config.ts";
import { createDeviceHandler, isDeviceMethod, withAccess } from "./device-methods.ts";
import { DeviceStore } from "./devices.ts";
import { connectRelay } from "./relay.ts";
import type { ExecutionEndpoint } from "./runtime/execution.ts";
import { acquireStorageLock } from "./runtime/storage-lock.ts";
import type { Mode } from "./runtime/supervisor.ts";
import { workerCount } from "./runtime/topology.ts";
import { createGatewayServer, type GatewayServer, RequestError } from "./server.ts";
import type { SessionRegistry } from "./sessions.ts";

declare const ARGONIUM_WITH_WORKER: boolean;

function unavailable(): never {
	throw new Error("This gateway was built without worker support. Build with ARGONIUM_EXECUTION=worker.");
}

export interface RunningGateway {
	config: GatewayConfig;
	model: string;
	server: GatewayServer;
	devices: DeviceStore;
	close(): Promise<void>;
}

/** Embedded callers can still inspect the in-process registry. */
export interface Gateway extends RunningGateway {
	registry: SessionRegistry;
}

export function startGateway(config: GatewayConfig): Promise<Gateway>;
export function startGateway(
	config: GatewayConfig,
	mode: Mode | "inline",
	startup?: AbortSignal,
): Promise<RunningGateway>;
export async function startGateway(
	config: GatewayConfig,
	mode: Mode | "inline" = "inline",
	startup?: AbortSignal,
): Promise<RunningGateway> {
	// Load devices only after the previous gateway has flushed revocations and stopped serving.
	const release = await acquireStorageLock(config.home, "gateway");
	try {
		startup?.throwIfAborted();
		const count = workerCount(config, mode);
		return await listen(count > 1 ? { ...config, workers: count } : config, mode, release, startup);
	} catch (error) {
		await release();
		throw error;
	}
}

async function listen(
	config: GatewayConfig,
	mode: Mode | "inline",
	release: () => Promise<void>,
	startup?: AbortSignal,
): Promise<RunningGateway> {
	const devices = new DeviceStore(config.home);
	let server: GatewayServer | undefined;
	const endpoint: ExecutionEndpoint = {
		connections: () => server?.connections() ?? [],
		broadcastGlobalEvent: (event) => server?.broadcastGlobalEvent(event),
		broadcastSessionEvent: (envelope, previous) => server?.broadcastSessionEvent(envelope, previous),
	};
	const execution =
		mode === "inline"
			? await (await import("./runtime/execution.ts")).openExecution(config, devices.users, endpoint)
			: typeof ARGONIUM_WITH_WORKER === "undefined" || ARGONIUM_WITH_WORKER
				? await (await import("./runtime/supervisor.ts")).supervise(
						mode,
						config,
						devices.users,
						endpoint,
						(worker) => (worker ? server?.workerChanged(worker) : server?.reset()),
						startup,
					)
				: unavailable();
	const deviceHandler = createDeviceHandler(config, devices, endpoint.connections);
	const control = "control" in execution ? execution.control : undefined;
	const options: Parameters<typeof createGatewayServer>[0] = {
		config,
		devices,
		workerControl: !!control,
		get environment() {
			return execution.info.environment;
		},
		get capabilities() {
			return execution.info.capabilities;
		},
		get desktopMethods() {
			return execution.info.desktopMethods;
		},
		...("ready" in execution
			? {
					ready: execution.ready,
					workers: execution.workers,
					connected: execution.connected,
					connectSync: execution.connectSync,
				}
			: {}),
		handle: withAccess(devices, async (method, params, client) => {
			if (method === "workers.status" || method === "workers.retry") {
				if (!control) throw new RequestError("not_found", "Gateway is not running in worker mode.");
				if (!client.workerControl) throw new RequestError("forbidden", "Local worker management connection required.");
				if (method === "workers.status") return { workers: control.status() };
				if (!params || typeof params !== "object") throw new RequestError("bad_request", "Missing retry parameters.");
				const { slot, generation, attempt } = params as MethodParams<"workers.retry">;
				if (
					!Number.isSafeInteger(slot) ||
					slot < 0 ||
					slot >= control.status().length ||
					typeof generation !== "string" ||
					!Number.isSafeInteger(attempt) ||
					attempt < 1
				)
					throw new RequestError("bad_request", "Expected a slot, generation and retry attempt.");
				return { accepted: control.retry(slot, generation, attempt) };
			}
			if (client.workerControl) throw new RequestError("forbidden", "Worker management only.");
			return (isDeviceMethod(method) ? deviceHandler : execution.handle)(method, params, client);
		}),
	};
	try {
		server = createGatewayServer(options);
		const running = server;
		await running.listen();
		const relay = config.relay ? connectRelay(config, devices, running) : undefined;
		return {
			config,
			get model() {
				return execution.info.model;
			},
			server: running,
			devices,
			...("registry" in execution ? { registry: execution.registry } : {}),
			async close() {
				relay?.close();
				await running.close().finally(execution.close).finally(release);
			},
		};
	} catch (error) {
		if (server?.http.listening) await server.close();
		await execution.close();
		throw error;
	}
}
