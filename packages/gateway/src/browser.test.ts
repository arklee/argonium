import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { browserHandlers, createBrowser } from "./browser.ts";
import type { ClientConnection } from "./server.ts";

const fixture = fileURLToPath(new URL("../scripts/browser-fixture.ts", import.meta.url));
const homes: string[] = [];
const browsers: ReturnType<typeof createBrowser>[] = [];
afterEach(async () => {
	for (const browser of browsers.splice(0)) await browser.dispose();
	for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

async function listen(server: Server) {
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Expected a test port");
	return address.port;
}

async function setup(mode = "normal", timeout = 3000, occupied?: number) {
	const home = mkdtempSync(join(tmpdir(), "argonium-browser-"));
	homes.push(home);
	const profile = join(home, "browser", "chrome");
	const server = createServer();
	const port = occupied ?? (await listen(server));
	if (!occupied) await new Promise<void>((resolve) => server.close(() => resolve()));
	const launchProcess = vi.fn((_program: string, cwd: string, actualPort: number) =>
		spawn(process.execPath, ["--no-env-file", fixture, mode, String(actualPort)], {
			cwd,
			stdio: ["ignore", "ignore", "pipe"],
		}),
	);
	const browser = createBrowser(home, { port, discover: () => "fixture", launchProcess, timeout });
	browsers.push(browser);
	return { browser, home, profile, port, launchProcess };
}

it("probes without creating a profile; concurrent launches share a verified child and shutdown keeps the profile", async () => {
	const { browser, profile, port, launchProcess } = await setup();
	expect(await browser.status()).toMatchObject({ managedState: "ready", canLaunch: true, connected: false });
	expect(existsSync(profile)).toBe(false);
	const first = browser.launch();
	expect(await browser.status()).toMatchObject({ managedState: "starting" });
	const results = await Promise.all([first, browser.launch()]);
	expect(results[0]).toEqual(results[1]);
	expect(await browser.launch()).toMatchObject({
		managedState: "running",
		browserVersion: "Chrome/150.0",
		connected: true,
		canStop: true,
		profileDir: profile,
	});
	expect(JSON.stringify(results)).not.toContain("devtools/browser");
	expect(launchProcess).toHaveBeenCalledTimes(1);
	expect(launchProcess).toHaveBeenCalledWith("fixture", profile, port);
	await Promise.all([browser.dispose(), browser.dispose()]);
	expect(existsSync(join(profile, "closed"))).toBe(true);
	await expect(browser.launch()).rejects.toMatchObject({ code: "conflict" });
});

it("allows restart after a manual stop or external exit without reusing the previous connection", async () => {
	const { browser, launchProcess } = await setup();
	await browser.launch();
	expect(await browser.stop()).toMatchObject({ managedState: "ready", canStop: false });
	await browser.launch();
	launchProcess.mock.results[1]!.value.kill();
	await vi.waitFor(async () => expect((await browser.status()).managedState).toBe("ready"));
	expect(launchProcess).toHaveBeenCalledTimes(2);
});

it("never sends a command to an unknown listener or tries to close it", async () => {
	const data = vi.fn();
	const server = createServer((socket) => socket.on("data", data));
	const port = await listen(server);
	try {
		const { browser, launchProcess } = await setup("normal", 1000, port);
		expect(await browser.status()).toMatchObject({ managedState: "busy", connected: false, canLaunch: false });
		await expect(browser.launch()).rejects.toMatchObject({ code: "conflict" });
		expect(await browser.stop()).toMatchObject({ managedState: "busy", canStop: false });
		expect(launchProcess).not.toHaveBeenCalled();
		expect(server.listening).toBe(true);
		expect(data).not.toHaveBeenCalled();
	} finally {
		server.close();
	}
});

it.each(["mismatch", "silent"])("cleans up a child that cannot prove ownership: %s", async (mode) => {
	const { browser, profile } = await setup(mode, mode === "silent" ? 200 : 3000);
	await expect(browser.launch()).rejects.toMatchObject({ code: "conflict" });
	expect(await browser.status()).toMatchObject({ managedState: "ready", connected: false, canStop: false });
	expect(existsSync(join(profile, "closed"))).toBe(false);
});

it("cancels pending startup on gateway shutdown", async () => {
	const { browser, launchProcess } = await setup("silent", 15000);
	const result = expect(browser.launch()).rejects.toMatchObject({ code: "conflict" });
	await vi.waitFor(() => expect(launchProcess).toHaveBeenCalledOnce());
	await browser.dispose();
	await result;
	expect((await browser.status()).canStop).toBe(false);
});

it("fails closed when Chrome is missing or the profile escapes through a directory link", async () => {
	const { browser, home, launchProcess } = await setup();
	const missing = createBrowser(home, { discover: () => undefined, launchProcess });
	expect(await missing.status()).toMatchObject({ managedState: "missing", canLaunch: false });
	await expect(missing.launch()).rejects.toMatchObject({ code: "not_found" });
	const other = join(home, "personal");
	mkdirSync(other);
	symlinkSync(other, join(home, "browser"), "junction");
	await expect(browser.launch()).rejects.toMatchObject({ code: "conflict" });
	expect(existsSync(join(other, "chrome"))).toBe(false);
	expect(launchProcess).not.toHaveBeenCalled();
});

it("requires the owning Desktop and rejects client-supplied launch options", async () => {
	const { browser, launchProcess } = await setup();
	const local = { localDesktop: true, loopback: true, via: "direct" } as ClientConnection;
	const handlers = browserHandlers(browser);
	for (const call of [handlers["browser.status"]!, handlers["browser.launch"]!, handlers["browser.stop"]!]) {
		for (const override of [{ via: "relay" }, { loopback: false }, { localDesktop: false }, { deviceId: "paired" }]) {
			expect(() => call({}, { ...local, ...override } as ClientConnection)).toThrow("Local Desktop");
		}
		expect(() => call({ executablePath: "/anything" } as never, local)).toThrow("no arguments");
	}
	expect(launchProcess).not.toHaveBeenCalled();
});
