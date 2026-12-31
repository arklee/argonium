import { spawn } from "node:child_process";
import { ipcLink, memoryLinkPair } from "@earendil-works/chord";
import { type GatewayConfig, log, nativeRoot, WORKER_FLAG } from "../config.ts";
import type { UserStore } from "../devices.ts";
import type { ClientConnection, RequestHandler } from "../server.ts";
import { executionConnection } from "./connection.ts";
import type { ExecutionEndpoint, ExecutionInfo } from "./execution.ts";
import { connectSync } from "./sync.ts";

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

/** Start only one writer. On loss, invalidate every old connection before waiting for exit and restart. */
async function launch(
	mode: Mode,
	config: GatewayConfig,
	users: UserStore,
	endpoint: ExecutionEndpoint,
	signal: AbortSignal,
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
	const connection = executionConnection(peer.link, users, endpoint, lost);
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
	invalidate: () => void,
	startup?: AbortSignal,
) {
	const shutdown = new AbortController();
	const signal = startup ? AbortSignal.any([shutdown.signal, startup]) : shutdown.signal;
	let current: Awaited<ReturnType<typeof launch>> | undefined;
	let info: ExecutionInfo;
	let stopping = false;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let pending: Promise<void> | undefined;
	let failures = 0;
	function schedule() {
		if (stopping) return;
		const delay = Math.min(250 * 2 ** Math.min(failures++, 6), 10_000);
		retry = setTimeout(() => {
			pending = start().catch((error) => {
				if (stopping) return;
				log("Could not restart execution", error);
				schedule();
			});
		}, delay);
	}
	async function start() {
		const generation = await launch(mode, config, users, endpoint, signal);
		if (stopping) return generation.close();
		const started = Date.now();
		current = generation;
		// Pairings can change while the worker is recovering.
		current.connection.updateUsers();
		info = current.info;
		if (current.pid) process.send?.({ type: "worker-ready", pid: current.pid });
		void generation.failure.then(() => {
			if (stopping || generation !== current) return;
			current = undefined;
			invalidate();
			if (Date.now() - started > 30_000) failures = 0;
			log("Execution interrupted, restarting");
			pending = generation
				.close()
				.catch((error) => log("Could not close previous execution", error))
				.then(schedule);
		});
	}

	await start();
	users.onChanged(() => current?.connection.updateUsers());
	const handle: RequestHandler = async (...args) => {
		if (!current) throw new Error("Execution restarting");
		return current.connection.handle(...args);
	};
	return {
		get info() {
			return info;
		},
		ready: () => !!current && !stopping,
		connected: (client: ClientConnection) => current?.connection.connected(client),
		connectSync,
		handle,

		async close() {
			stopping = true;
			shutdown.abort();
			clearTimeout(retry);
			await pending;
			await current?.close();
			current = undefined;
		},
	};
}
