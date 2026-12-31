import { loadConfig, log, WORKER_FLAG } from "./config.ts";
import { startGateway } from "./gateway.ts";

declare const ARGONIUM_WITH_WORKER: boolean;

if (process.argv[2] === "serve" && process.argv[3] === WORKER_FLAG) {
	if (typeof ARGONIUM_WITH_WORKER === "undefined" || ARGONIUM_WITH_WORKER) {
		const { runWorker } = await import("./runtime/worker.ts");
		await runWorker();
	} else throw new Error("Worker support was not built.");
} else {
	await serve();
}

async function serve() {
	const mode = process.env.ARGONIUM_EXECUTION || "inline";
	delete process.env.ARGONIUM_EXECUTION;
	if (mode !== "inline" && mode !== "chord" && mode !== "worker")
		throw new Error("ARGONIUM_EXECUTION must be inline, chord or worker");

	// Consume this before loading the environment so tools never inherit ownership of the pipe.
	const desktopPipe = process.env.ARGONIUM_DESKTOP_STDIN === "1";
	delete process.env.ARGONIUM_DESKTOP_STDIN;
	const startup = new AbortController();
	let starting: ReturnType<typeof startGateway> | undefined;
	let closing = false;
	async function shutdown() {
		if (closing) return;
		closing = true;
		startup.abort();
		const deadline = setTimeout(() => process.exit(1), 10_000);
		try {
			const running = await starting?.catch(() => undefined);
			await running?.close();
			process.exit(0);
		} catch (error) {
			log("Gateway shutdown failed", error);
			process.exit(1);
		} finally {
			clearTimeout(deadline);
		}
	}
	for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, shutdown);

	// The owning desktop holds the write end until it quits, including an unexpected exit.
	if (desktopPipe) {
		process.stdin.once("error", shutdown);
		process.stdin.once("end", shutdown);
		process.stdin.resume();
	}

	starting = startGateway({ ...loadConfig(), desktopPipe }, mode, startup.signal);
	const gateway = await starting.catch((error) => {
		if (!closing) throw error;
	});
	if (!gateway || closing) return;
	const { config } = gateway;
	const address = gateway.server.http.address();
	const port = address && typeof address !== "string" ? address.port : config.port;
	process.send?.({ type: "gateway-ready", port });
	log(`argonium gateway listening on ws://${config.host}:${port}  model=${gateway.model}  home=${config.home}`);
	if (config.webRoot)
		log(`open http://${config.host === "0.0.0.0" ? "127.0.0.1" : config.host}:${port}/#token=${config.token}`);
}
