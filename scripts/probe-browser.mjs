// Opt-in: briefly opens a real Chrome on loopback:9222 with a disposable profile.
// Run from the repo root with Bun. Pass a trusted directory containing playwright-core.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { WebSocketAgentClient } from "@argonium/shared";
import { commandEnvironment } from "../packages/gateway/src/exec/windows.ts";
import { bundleGateway } from "./bundle-gateway.mjs";

if (!process.argv[2]) throw new Error("Usage: bun --no-env-file scripts/probe-browser.mjs <playwright-core consumer>");
const { chromium } = createRequire(resolve(process.argv[2], "package.json"))("playwright-core");
const dir = mkdtempSync(join(tmpdir(), "argonium-browser-"));
const home = join(dir, "home");
const token = randomUUID();
bundleGateway(process.cwd(), dir);
const child = spawn(process.execPath, ["--no-env-file", "--no-install", join(dir, "gateway/gateway.mjs"), "serve"], {
	cwd: dir,
	env: {
		...commandEnvironment(),
		ARGONIUM_HOME: home,
		ARGONIUM_TOKEN: token,
		ARGONIUM_CWD: dir,
		ARGONIUM_PORT: "0",
		ARGONIUM_DESKTOP_STDIN: "1",
		ARGONIUM_EXTERNAL_AGENTS: "off",
		ARGONIUM_FAUX: "1",
	},
	stdio: ["pipe", "ignore", "inherit", "ipc"],
});
const exit = once(child, "exit");
const clients = [];
const site = "https://profile-test.invalid";
const cookie = randomUUID();
try {
	const [{ port }] = await once(child, "message", { signal: AbortSignal.timeout(20000) });
	const url = `ws://127.0.0.1:${port}`;
	const connect = (WebSocketImpl) => {
		const client = new WebSocketAgentClient({ url, token, clientName: "probe", WebSocketImpl });
		clients.push(client);
		return client;
	};
	const web = connect(WebSocket);
	for (const method of ["browser.status", "browser.launch", "browser.stop"]) {
		await assert.rejects(web.request(method, {}), { code: "forbidden" });
	}
	assert(!web.hasCapability("browser.launch"));
	const desktop = connect(
		class extends WebSocket {
			constructor(address) {
				super(address, { headers: { Origin: "tauri://localhost" } });
			}
		},
	);
	const status = await desktop.request("browser.status", {});
	assert(desktop.hasCapability("browser.launch"));
	assert.equal(status.managedState, "ready", "Install Chrome and ensure 127.0.0.1:9222 is free");
	assert.equal(status.profileDir, join(home, "browser/chrome"));
	const [a, b] = await Promise.all([desktop.request("browser.launch", {}), desktop.request("browser.launch", {})]);
	assert.deepEqual(a, b);
	assert.equal(a.managedState, "running");
	assert.equal(a.endpoint, "http://127.0.0.1:9222");
	const browser = await chromium.connectOverCDP(a.endpoint, { timeout: 5000, noDefaults: true });
	try {
		assert((await desktop.request("browser.status", {})).connected);
		const profile = browser.contexts()[0];
		await profile.addCookies([{ url: site, name: "probe", value: cookie, expires: Date.now() / 1000 + 600 }]);
		const isolated = await browser.newContext();
		assert.deepEqual(await isolated.cookies(site), []);
		await isolated.close();
		const page = await profile.newPage();
		page.setDefaultTimeout(5000);
		await page.setContent("<button onclick=\"this.textContent='Saved'\">Save</button>");
		assert.match(await page.ariaSnapshot({ mode: "ai" }), /button "Save"/);
		await page.getByRole("button", { name: "Save", exact: true }).click();
		assert.equal(await page.getByRole("button").innerText(), "Saved");
		const cdp = await page.context().newCDPSession(page);
		assert((await cdp.send("Page.getLayoutMetrics")).cssVisualViewport.clientWidth > 0);
		assert((await page.screenshot()).length > 0);
		await page.close();
	} finally {
		await browser.close();
	}
	assert.equal((await desktop.request("browser.stop", {})).managedState, "ready");
	const restarted = await desktop.request("browser.launch", {});
	assert.equal(restarted.managedState, "running");
	const next = await chromium.connectOverCDP(restarted.endpoint, { timeout: 5000, noDefaults: true });
	try {
		assert.equal((await next.contexts()[0].cookies(site))[0]?.value, cookie);
	} finally {
		await next.close();
	}
	// Let the owning Desktop pipe close while Chrome is still running.
	assert.equal((await desktop.request("browser.status", {})).managedState, "running");
	console.log("PASS: Desktop-only RPC, same-page Playwright and CDP, profile persistence", a.browserVersion);
} finally {
	for (const client of clients) client.close();
	child.stdin.end();
	const [code] = await exit;
	assert.equal(code, 0);
	rmSync(dir, { recursive: true, force: true });
}
const probe = createConnection({ host: "127.0.0.1", port: 9222 });
try {
	await assert.rejects(once(probe, "connect"), { code: "ECONNREFUSED" });
	console.log("PASS: bundled gateway released 9222 on Desktop pipe close");
} finally {
	probe.destroy();
}
