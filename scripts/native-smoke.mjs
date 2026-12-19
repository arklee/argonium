// Exercise the installed layout and both process-ownership paths without touching a real profile.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const windows = process.platform === "win32";
const target = process.argv[2] ?? join(import.meta.dirname, "../packages/desktop-windows/dist", `win-${process.arch}`);
const desktop = windows ? target : join(target, "Contents");
const full = join(desktop, windows ? "Argonium.exe" : "MacOS/ArgoniumNative");
const runtime = join(desktop, windows ? "runtime" : "Resources/runtime");
const bun = join(runtime, windows ? "bun.exe" : "bin/bun");
const flags = ["--no-env-file", "--no-install", `--config=${join(runtime, "bunfig.toml")}`];
const cli = join(runtime, "gateway/gateway.mjs");
assert(existsSync(bun) && existsSync(full), "Build the native app for this machine first");
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
socket.close();
await once(socket, "close");
const home = mkdtempSync(join(tmpdir(), "argonium-smoke-"));
const env = {
	...(windows
		? {
				SystemRoot: process.env.SystemRoot,
				TEMP: home,
				TMP: home,
				USERPROFILE: home,
				LOCALAPPDATA: home,
				APPDATA: home,
				COMSPEC: process.env.COMSPEC,
			}
		: {}),
	HOME: home,
	PATH: process.env.PATH,
	ARGONIUM_PORT: String(port),
	ARGONIUM_HOME: home,
	ARGONIUM_HOST: "127.0.0.1",
};
const online = async () =>
	fetch(`http://127.0.0.1:${port}/healthz`, {
		headers: { connection: "close" },
		signal: AbortSignal.timeout(2000),
	}).then(
		(r) => r.ok,
		() => false,
	);
function windowsResult() {
	const file = join(home, "result.json");
	const { result, owned, dpi } = JSON.parse(readFileSync(file, "utf8"));
	rmSync(file);
	return { ...result, owned, dpi };
}
function check(owned, fragment) {
	const output = execFileSync(full, ["--smoke"], {
		env: fragment ? { ...env, ARGONIUM_OPEN_FRAGMENT: fragment, ARGONIUM_SOLID_SIDEBAR: "1" } : env,
		encoding: "utf8",
		timeout: 45000,
	});
	const result = windows ? windowsResult() : JSON.parse(output.match(/ARGONIUM_NATIVE (.+)/)[1]);
	console.log(result);
	assert(result.rendered && result.crypto && result.connected && result.sidebar > 0);
	assert(result.clicked);
	if (!windows) {
		assert(result.ownership && result.version);
		assert(Math.abs(result.buttonY - 24) < 2);
		if (fragment) assert.equal(result.material, "solid");
	}
	assert.equal(result.origin, windows ? "http://argonium.localhost" : "argonium://app");
	assert.equal(result.owned, owned);
	assert.equal(result.local, !fragment);
	assert.equal(result.bridge, !fragment);
	assert.equal(result.denied, !!fragment);
}
let gateway;
try {
	check(true);
	assert(!(await online()), "The desktop left its own gateway running");
	// Simulate the desktop disappearing without sending a shutdown signal.
	gateway = spawn(bun, [...flags, cli, "serve"], {
		env: { ...env, ARGONIUM_DESKTOP_STDIN: "1" },
		stdio: ["pipe", "ignore", "ignore"],
	});
	for (let i = 0; i < 100 && !(await online()); i++) await wait(100);
	assert(await online(), "Managed gateway never started");
	const exited = once(gateway, "exit", { signal: AbortSignal.timeout(6000) });
	gateway.stdin.end();
	assert.deepEqual(await exited, [0, null], "Managed gateway did not shut down gracefully");
	assert(!(await online()), "The desktop left its own gateway running");
	gateway = spawn(bun, [...flags, cli, "serve"], { env, stdio: "ignore" });
	for (let i = 0; i < 100 && !(await online()); i++) await wait(100);
	assert(await online());
	check(false);
	assert(await online(), "Exiting the desktop stopped a separately launched gateway");
	const pairing = execFileSync(bun, [...flags, cli, "pair", "smoke"], { env, encoding: "utf8" });
	const code = pairing.match(/Pairing code: (\S+)/)[1];
	check(false, new URLSearchParams({ pair: code, backend: `ws://127.0.0.1:${port}` }).toString());
	assert(await online());
} catch (error) {
	if (windows && existsSync(join(home, "failure.txt"))) console.error(readFileSync(join(home, "failure.txt"), "utf8"));
	throw error;
} finally {
	if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
		gateway.kill();
		await once(gateway, "exit");
	}
	rmSync(home, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
}
