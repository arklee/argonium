// Run with bun --no-env-file, or bundle this probe with esbuild and run it with the archive's Bun.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { WebSocketAgentClient } from "@argonium/shared";

const root = resolve(process.argv[2] ?? ".");
const aot = process.argv.includes("--aot");
const offline = aot || process.argv.includes("--offline");
const windows = process.platform === "win32";
const dir = mkdtempSync(join(tmpdir(), "argonium package "));
const cwd = join(dir, "project");
mkdirSync(cwd);
writeFileSync(join(cwd, "needle-test.txt"), "text-to-find");
const token = randomUUID();
const child = spawn(
	windows ? (aot ? join(root, "bin/argonium.exe") : "cmd.exe") : join(root, "bin/argonium"),
	windows && !aot ? ["/d", "/c", "bin\\argonium.cmd"] : [],
	{
		cwd: root,
		env: {
			PATH: offline && !windows ? "/bin:/usr/bin" : process.env.PATH,
			HOME: dir,
			SystemRoot: process.env.SystemRoot,
			TEMP: process.env.TEMP,
			TMP: process.env.TMP,
			USERPROFILE: windows ? dir : undefined,
			ARGONIUM_HOME: join(dir, "home"),
			ARGONIUM_CWD: cwd,
			ARGONIUM_TOKEN: token,
			ARGONIUM_PORT: "0",
			ARGONIUM_DESKTOP_STDIN: "1",
			ARGONIUM_EXTERNAL_AGENTS: "off",
			ARGONIUM_FAUX: "1",
		},
	},
);
// Allow the launcher's inherited stdio handles to close before the archive is removed.
const closed = once(child, "close");
let client: WebSocketAgentClient | undefined;
try {
	const port = await new Promise<string>((ok, fail) => {
		const timer = setTimeout(() => fail(new Error("Gateway startup timed out")), 20000);
		child.once("error", fail);
		child.once("exit", () => {
			clearTimeout(timer);
			fail(new Error("Gateway exited before ready"));
		});
		let log = "";
		child.stderr.on("data", (data) => {
			log += String(data);
			const match = /gateway listening on ws:\/\/127\.0\.0\.1:(\d+)\s/.exec(log);
			if (match) {
				clearTimeout(timer);
				ok(match[1]!);
			}
		});
	});
	const host = `127.0.0.1:${port}`;
	const page = await (await fetch(`http://${host}/`)).text();
	assert.match(page, /id="root"/);
	const entry = page.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
	assert(entry, "Missing Web entry");
	const original = readFileSync(join(root, "web/dist", entry));
	for (const encoding of ["br", "gzip", "identity"]) {
		const result = await fetch(`http://${host}${entry}`, { headers: { "Accept-Encoding": encoding } });
		assert.equal(result.headers.get("content-encoding"), encoding === "identity" ? null : encoding);
		assert.equal(result.headers.get("vary"), "Accept-Encoding");
		assert(original.equals(Buffer.from(await result.arrayBuffer())), encoding);
	}
	client = new WebSocketAgentClient({ url: `ws://${host}`, token, clientName: "package-test" });
	const { state } = await client.request("sessions.create", { cwd });
	assert(client.hasCapability("terminal"));
	assert.equal(client.hasCapability("plugins"), !aot);
	if (!aot) {
		// No network or Bun on PATH required in offline archives. Exercise the packaged host, not a source file.
		const plugins = join(dir, "home/magpie");
		const target = join(plugins, "fixture.mjs");
		mkdirSync(plugins, { recursive: true });
		writeFileSync(target, `export default async () => ({ auth: { provider: "probe", methods: [] } });`);
		writeFileSync(join(plugins, "config.json"), JSON.stringify({ plugins: [{ target, spec: "probe" }] }));
		await client.request("plugins.enable", { confirmed: true });
		assert.deepEqual((await client.request("plugins.list", {})).errors, []);
		assert((await client.request("providers.list", {})).providers.some((p) => p.id === "magpie-probe"));
		await client.request("plugins.disable", {});
	}
	if (offline) {
		const { status } = await client.request("tools.status", {});
		assert.deepEqual(
			status.tools.map((t) => t.state),
			["ready", "ready"],
		);
		assert(status.tools.every((t) => t.path && realpathSync(dirname(t.path)) === realpathSync(join(root, "tools"))));
		const search = await client.request("fs.search", { root: cwd, query: "text-to-find" });
		assert.equal(search.matches.length, 1);
		const completion = await client.request("sessions.completeFile", {
			sessionId: state.sessionId,
			textBeforeCursor: "@needle",
		});
		assert(completion?.items.some((item) => item.value.includes("needle-test.txt")));
	}
	console.log(
		"PASS",
		process.platform,
		aot ? "AOT" : "Bun",
		offline ? "offline gateway, Web, PTY, rg, fd" : "gateway, Web, PTY",
	);
} finally {
	client?.close();
	child.stdin.end();
	const timer = setTimeout(() => child.kill(), 6000);
	try {
		await closed;
	} finally {
		clearTimeout(timer);
		rmSync(dir, { recursive: true, force: true, maxRetries: 4 });
	}
}
