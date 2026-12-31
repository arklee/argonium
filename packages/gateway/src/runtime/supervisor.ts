import { spawn } from "node:child_process";
import type { MethodParams, WorkerState } from "@argonium/shared";
import { ipcLink, memoryLinkPair } from "@earendil-works/chord";
import { type GatewayConfig, log, nativeRoot, WORKER_FLAG } from "../config.ts";
import type { UserStore } from "../devices.ts";
import { type ClientConnection, RequestError, type RequestHandler } from "../server.ts";
import type { TemporaryTrust } from "../settings.ts";
import { executionConnection } from "./connection.ts";
import type { ExecutionEndpoint, ExecutionInfo } from "./execution.ts";
import { poolRouter, projectPlacement } from "./pool.ts";
import { workerRecovery } from "./recovery.ts";
import { connectSync } from "./sync.ts";
import { checkDatabase, prepareWorkers } from "./topology.ts";

export type Mode = "chord" | "worker";

async function deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
	let timer: ReturnType<typeof setTimeout>;
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timer = setTimeout(() => reject(new Error("Execution timed out")), ms);
			}),
		]);
	} finally {
		clearTimeout(timer!);
	}
}

async function transport(mode: Mode, lost: () => void) {
	if (mode === "chord") {
		const [link, peer] = memoryLinkPair();
		const { serveExecution } = await import("./worker.ts");
		const stop = await serveExecution(peer);
		return { link, pid: undefined, stop };
	}
	// Re-enter the same source, bundled CLI or standalone executable. No .env loads or shell expansion.
	const args = nativeRoot ? [] : ["--no-env-file", "--no-install", process.argv[1]!];
	const env = { ...process.env };
	delete env.ARGONIUM_TOKEN;
	delete env.ARGONIUM_WORKERS;
	const child = spawn(process.execPath, [...args, "serve", WORKER_FLAG], {
		env,
		stdio: ["ignore", "inherit", "inherit", "ipc"],
		serialization: "advanced",
	});
	const exited = new Promise<void>((resolve) => {
		child.once("exit", () => {
			resolve();
			lost();
		});
		child.on("error", (error) => {
			log("Could not run execution worker", error);
			if (!child.pid) resolve();
			lost();
		});
	});
	const link = ipcLink(child);
	return {
		link,
		pid: child.pid,
		async stop() {
			link.close();
			const kill = setTimeout(() => child.kill("SIGKILL"), 2500);
			try {
				await exited;
			} finally {
				clearTimeout(kill);
			}
		},
	};
}

/** Each generation owns a private Chord route and exactly one Durable storage lock. */
async function launch(
	mode: Mode,
	config: GatewayConfig,
	users: UserStore,
	endpoint: ExecutionEndpoint,
	signal: AbortSignal,
	generation?: string,
) {
	signal.throwIfAborted();
	let ended = false;
	let lost!: () => void;
	const failure = new Promise<void>((resolve) => {
		lost = () => {
			ended = true;
			resolve();
		};
	});
	const peer = await transport(mode, lost);
	const connection = executionConnection(peer.link, users, endpoint, lost, generation);
	function cancel() {
		lost();
		peer.link.close();
	}
	signal.addEventListener("abort", cancel, { once: true });
	async function close() {
		try {
			await deadline(connection.close(), 5000);
		} catch (error) {
			if (!ended) log("Execution shutdown failed", error);
		} finally {
			await peer.stop();
		}
	}
	try {
		signal.throwIfAborted();
		const info = await deadline(
			Promise.race([
				connection.start(config),
				failure.then(() => {
					throw new Error("Execution ended during startup");
				}),
			]),
			25_000,
		);
		return { connection, info, pid: peer.pid, failure, close };
	} catch (error) {
		await close();
		throw error;
	} finally {
		signal.removeEventListener("abort", cancel);
	}
}

export async function supervise(
	mode: Mode,
	config: GatewayConfig,
	users: UserStore,
	endpoint: ExecutionEndpoint,
	invalidate: (worker?: WorkerState) => void,
	startup?: AbortSignal,
) {
	const shutdown = new AbortController();
	const signal = startup ? AbortSignal.any([shutdown.signal, startup]) : shutdown.signal;
	const topology = prepareWorkers(config.home, config.workers ?? 1);
	const multiple = topology.slots.length > 1;
	let trust: TemporaryTrust = [];
	let booting = true;
	let stopping = false;
	let info: ExecutionInfo;
	let placement: ReturnType<typeof projectPlacement> | undefined;

	// Each slot has its own sequence generation. Rotate it on loss so delayed feed frames
	// cannot match the replacement, even when the old and new session sequences overlap.
	function manage(shard: (typeof topology.slots)[number]) {
		const { slot } = shard;
		let current: Awaited<ReturnType<typeof launch>> | undefined;
		let pending: Promise<void> | undefined;
		const recovery = workerRecovery(slot, () => {
			pending = start().catch((error) => {
				if (stopping || signal.aborted) return;
				log(`Could not restart worker ${slot}`, error);
				recovery.schedule();
			});
		});
		const delivery: ExecutionEndpoint = {
			...endpoint,
			fallbackChanged(fallback) {
				if (!slot && current && !stopping) current.info.fallback = fallback;
			},
			turnEnded(cwd) {
				if (!current || stopping) return;
				void slots[0]?.current?.connection
					.refresh({ kind: "turnEnded", cwd })
					.catch((error) => log("Git watcher refresh failed", error));
			},
			broadcastGlobalEvent(event) {
				if (!current || stopping) return;
				// OAuth login can finish asynchronously, after the original RPC returned.
				if (multiple && slot === 0 && event.type === "providers_changed") {
					for (const other of slots.slice(1)) {
						void other.current?.connection
							.refresh({ kind: "providers" })
							.catch((error) => log("Provider refresh failed", error));
					}
				}
				endpoint.broadcastGlobalEvent(event);
			},
		};
		async function start() {
			signal.throwIfAborted();
			if (!booting) checkDatabase(shard.storage);
			let applied = trust;
			const options = multiple ? { ...config, shard: { ...shard, trust: applied } } : config;
			const generation = await launch(
				mode,
				options,
				users,
				delivery,
				signal,
				multiple ? recovery.state().generation : undefined,
			);
			try {
				while (!stopping && applied !== trust) {
					applied = trust;
					await deadline(generation.connection.refresh({ kind: "trust", entries: applied }), 5000);
				}
			} catch (error) {
				await generation.close();
				throw error;
			}
			if (stopping || signal.aborted) return generation.close();
			recovery.online(generation.pid);
			current = generation;
			current.connection.updateUsers();
			if (!slot) {
				info = generation.info;
				if (placement) for (const cwd of info.managed) placement.protect(cwd);
			}
			if (multiple && !booting) {
				for (const client of endpoint.connections()) current.connection.connected(client);
				invalidate(recovery.state());
			}
			if (current.pid) process.send?.({ type: "worker-ready", slot, pid: current.pid });
			void generation.failure.then(() => {
				if (stopping || signal.aborted || generation !== current) return;
				current = undefined;
				recovery.lost();
				if (booting) shutdown.abort(new Error(`Worker ${slot} exited during pool startup`));
				else if (multiple) invalidate(recovery.state());
				else invalidate();
				log(`Execution worker ${slot} interrupted, restarting`);
				pending = generation
					.close()
					.catch((error) => log(`Could not close worker ${slot}`, error))
					.then(() => {
						if (!signal.aborted) recovery.schedule();
					});
			});
		}
		return {
			recovery,
			get current() {
				return current;
			},
			start,
			async close() {
				await pending;
				await current?.close();
				current = undefined;
			},
		};
	}
	const slots = topology.slots.map(manage);
	const control: RequestHandler = async (method, params, client) => {
		if (!client.workerControl) throw new RequestError("forbidden", "Local worker management connection required.");
		if (method === "workers.status") return { workers: slots.map((slot) => slot.recovery.status()) };
		if (method !== "workers.retry") throw new RequestError("forbidden", "Worker management only.");
		if (!params || typeof params !== "object") throw new RequestError("bad_request", "Missing retry parameters.");
		const { slot, generation, attempt } = params as MethodParams<"workers.retry">;
		if (
			!Number.isSafeInteger(slot) ||
			slot < 0 ||
			slot >= slots.length ||
			typeof generation !== "string" ||
			!Number.isSafeInteger(attempt) ||
			attempt < 1
		)
			throw new RequestError("bad_request", "Expected a slot, generation and retry attempt.");
		return { accepted: slots[slot]!.recovery.retry(generation, attempt) };
	};
	const ready = () => !booting && !stopping && slots.every((slot) => slot.current);
	const snapshot = () => slots.map((slot) => slot.current?.connection);
	async function close() {
		stopping = true;
		for (const slot of slots) slot.recovery.stop();
		shutdown.abort();
		await Promise.all(slots.map((slot) => slot.close()));
	}
	let handle: RequestHandler;
	try {
		// Only slot zero imports provider configuration and initializes global preferences.
		await slots[0]!.start();
		signal.throwIfAborted();
		const starting = slots.slice(1).map((slot) => slot.start());
		try {
			await Promise.all(starting);
		} catch (error) {
			shutdown.abort();
			await Promise.allSettled(starting);
			throw error;
		}
		signal.throwIfAborted();
		if (multiple) {
			const primary = slots[0]!.current!.info;
			placement = projectPlacement(
				slots.map((slot) => slot.current!.info.projects),
				primary.managed,
			);
			handle = poolRouter(
				config,
				placement,
				snapshot,
				(entries) => {
					trust = entries;
				},
				() => info.fallback,
			);
		} else {
			handle = (...args) => {
				const peer = slots[0]!.current?.connection;
				if (!peer) throw new Error("Execution restarting");
				return peer.handle(...args);
			};
		}
		topology.commit(slots.map((slot) => slot.current!.info.databaseId));
		for (const shard of topology.slots) {
			shard.existing = true;
			shard.databaseId = slots[shard.slot]!.current!.info.databaseId;
		}
		booting = false;
	} catch (error) {
		await close();
		throw error;
	}
	users.onChanged(() => {
		for (const slot of slots) slot.current?.connection.updateUsers();
	});
	return {
		get info() {
			return info;
		},
		ready,
		workers: multiple ? () => slots.map((slot) => slot.recovery.state()) : undefined,
		control: mode === "worker" ? control : undefined,
		connected(client: ClientConnection) {
			for (const peer of snapshot()) peer?.connected(client);
		},
		connectSync,
		handle,
		close,
	};
}
