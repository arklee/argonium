import { fork } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { devEnv } from "./dev-env.mjs";

const root = resolve(import.meta.dirname, "..");
const mode = process.argv[2] ?? "both";
if (!["both", "web", "gateway"].includes(mode)) throw new Error("Expected web or gateway");
const env = devEnv();
const gatewayPort = Number(env.ARGONIUM_PORT);
const webPort = Number(env.ARGONIUM_WEB_PORT);

// Watch mode stays alive after a failed application start. Detect collisions before it opens the profile.
async function checkPort() {
	await new Promise((resolve, reject) => {
		const probe = createServer();
		probe.once("error", reject);
		probe.listen(gatewayPort, process.env.ARGONIUM_HOST ?? "127.0.0.1", () => probe.close(resolve));
	});
}

let web;
let gateway;
let timeout;
let stopping = false;
async function stop(code) {
	if (stopping) return;
	stopping = true;
	process.exitCode = code;
	clearTimeout(timeout);
	gateway?.kill("SIGTERM");
	await web?.close();
}

try {
	if (mode !== "web") await checkPort();
	if (mode !== "gateway") {
		process.env.VITE_ARGON_BACKEND_URL ??= `ws://127.0.0.1:${gatewayPort}`;
		const { createServer } = await import("vite");
		web = await createServer({ root: join(root, "packages/web"), server: { port: webPort, strictPort: true } });
		await web.listen();
		web.printUrls();
	}
	if (mode !== "web") {
		gateway = fork("src/main.ts", {
			cwd: join(root, "packages/gateway"),
			env: { ...process.env, ...env },
			execArgv: ["--no-env-file", "--no-install", "--watch", "--no-clear-screen"],
		});
		gateway.once("error", (error) => {
			console.error(error);
			void stop(1);
		});
		gateway.once("exit", (code) => void stop(code || 1));
		timeout = setTimeout(() => {
			console.error("Gateway did not start within 30 seconds");
			void stop(1);
		}, 30_000);
		gateway.on("message", (msg) => {
			if (msg?.type !== "gateway-ready" || msg.port !== gatewayPort) return;
			clearTimeout(timeout);
			if (!web) return;
			const token = process.env.ARGONIUM_TOKEN ?? readFileSync(join(env.ARGONIUM_HOME, "token"), "utf8").trim();
			console.log(
				`\n  Argonium: http://127.0.0.1:${webPort}/#token=${encodeURIComponent(token)}&backend=ws://127.0.0.1:${gatewayPort}\n`,
			);
		});
	}
	process.on("SIGINT", () => void stop(0));
	process.on("SIGTERM", () => void stop(0));
} catch (error) {
	console.error(error.message);
	await stop(1);
}
