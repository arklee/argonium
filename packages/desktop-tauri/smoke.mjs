// Exercise the installed layout and both process-ownership paths without touching a real profile.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

import { staging } from "../../scripts/build.mjs";
import { experimental } from "../../scripts/features.ts";

const mac = process.env.CARGO_TARGET_DIR
	? join(process.env.CARGO_TARGET_DIR, "release/bundle/macos")
	: join(staging, "tauri/release");
const aot = process.argv.includes("--aot");
const desktop = join(mac, aot && !process.env.CARGO_TARGET_DIR ? "aot" : "", "Argonium.app/Contents");
const client = join(mac, "Argonium Client.app/Contents");
const runtime = join(desktop, "Resources/runtime");
const executable = join(runtime, aot ? "bin/argonium" : "bin/bun");
assert(existsSync(executable));
if (aot) assert(!existsSync(join(runtime, "bin/bun")));
assert(!existsSync(join(runtime, "bin/node")));
assert(!existsSync(join(runtime, "gateway/node_modules/@lydell")));
const flags = aot
	? []
	: ["--no-env-file", "--no-install", `--config=${join(runtime, "bunfig.toml")}`, join(runtime, "gateway/gateway.mjs")];
for (const tool of ["rg", "fd"]) {
	const version = execFileSync(join(runtime, "tools", tool), ["--version"], { encoding: "utf8" });
	assert(version.startsWith(tool === "rg" ? "ripgrep " : "fd "));
}
assert(existsSync(join(client, "MacOS/argonium-client")), "Build both macOS app bundles first");
assert(!existsSync(join(client, "Resources/runtime")));
const socket = createServer().listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
socket.close();
await once(socket, "close");
const home = mkdtempSync(join(tmpdir(), "argonium-smoke-"));
const env = {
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
function check(binary, fragment, managed = false) {
	const output = execFileSync(binary, ["--smoke"], {
		env: fragment ? { ...env, ARGONIUM_OPEN_FRAGMENT: fragment } : env,
		encoding: "utf8",
		timeout: 45000,
	});
	const result = JSON.parse(output.match(/ARGONIUM_SMOKE (.+)/)[1]);
	assert(result.rendered && result.crypto && result.connected);
	assert.equal(result.chrome, "darwin");
	assert.equal(result.nativeBackdrop, false, "Unexpected native shell material or backdrop filter");
	assert.equal(result.local, !fragment);
	assert.equal(result.edition, binary.endsWith("argonium-client") ? "client" : "desktop");
	assert.equal(result.managed, managed);
	const automation = experimental && managed;
	assert.equal(result.managedBrowser, automation);
	assert.equal(result.skydiveOffer, automation);
	assert.equal(result.skydiveLauncher, automation);
	assert.equal(result.skydivePanel, automation);
	assert.equal(result.skydivePointer, automation);
	assert.equal(result.mediaLoopback, automation ? "ok" : undefined);
	console.log(binary.split("/").at(-1), result);
}
let gateway;
try {
	const full = join(desktop, "MacOS/argonium");
	check(full, undefined, true);
	assert(!(await online()), "The desktop left its own gateway running");
	gateway = spawn(executable, [...flags, "serve"], { env, stdio: "ignore" });
	for (let i = 0; i < 80 && !(await online()); i++) await wait(100);
	assert(await online());
	check(full);
	assert(await online(), "Exiting the desktop stopped a separately launched gateway");
	for (const binary of [full, join(client, "MacOS/argonium-client")]) {
		const pairing = execFileSync(executable, [...flags, "pair", "smoke"], { env, encoding: "utf8" });
		const code = pairing.match(/Pairing code: (\S+)/)[1];
		check(binary, new URLSearchParams({ pair: code, backend: `ws://127.0.0.1:${port}` }).toString());
		assert(await online());
	}
} finally {
	if (gateway && gateway.exitCode === null && gateway.signalCode === null) {
		gateway.kill();
		await once(gateway, "exit");
	}
	rmSync(home, { recursive: true, force: true });
}
