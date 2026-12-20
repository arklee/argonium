/** One explicitly launched, visible Chrome per Desktop gateway. Never attach by port alone. */
import { spawn } from "node:child_process";
import { accessSync, constants, lstatSync, mkdirSync, realpathSync, statSync } from "node:fs";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import type { BrowserStatus } from "@argonium/shared";
import { WebSocket } from "ws";
import { commandEnvironment } from "./exec/windows.ts";
import type { Handlers } from "./methods.ts";
import { type ClientConnection, RequestError } from "./server.ts";

const HOST = "127.0.0.1";
const PORT = 9222;

function programs() {
	switch (process.platform) {
		case "darwin":
			return ["/Applications", join(homedir(), "Applications")].flatMap((dir) =>
				["Google Chrome", "Chromium"].map((name) => join(dir, `${name}.app`, "Contents", "MacOS", name)),
			);
		case "win32":
			return [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA].flatMap((dir) =>
				dir && isAbsolute(dir) ? [join(dir, "Google", "Chrome", "Application", "chrome.exe")] : [],
			);
		default:
			return [
				"/usr/bin/google-chrome-stable",
				"/usr/bin/google-chrome",
				"/usr/bin/chromium",
				"/usr/bin/chromium-browser",
			];
	}
}

function findChrome() {
	return programs().find((file) => {
		try {
			accessSync(file, constants.X_OK);
			return statSync(file).isFile();
		} catch {
			return false;
		}
	});
}

function prepareProfile(profile: string) {
	// Do not follow a link out of the gateway data directory into a personal Chrome profile.
	const root = realpathSync(dirname(dirname(profile)));
	for (const dir of [dirname(profile), profile]) {
		mkdirSync(dir, { recursive: true, mode: 0o700 });
		if (!lstatSync(dir).isDirectory()) throw new Error("Unsafe profile directory");
	}
	if (realpathSync(profile) !== join(root, "browser", "chrome")) throw new Error("Unsafe profile directory");
}

/** No HTTP request, version probe or WebSocket handshake to a process we don't own. */
function available(port: number) {
	return new Promise<boolean>((done) => {
		const socket = createConnection({ host: HOST, port });
		const finish = (free: boolean) => {
			socket.destroy();
			done(free);
		};
		socket.setTimeout(500, () => finish(false));
		socket.once("connect", () => finish(false));
		socket.once("error", (error: NodeJS.ErrnoException) => finish(error.code === "ECONNREFUSED"));
	});
}

function start(program: string, profile: string, port: number) {
	const env = commandEnvironment();
	for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS", "XAUTHORITY"]) {
		if (process.env[key]) env[key] = process.env[key];
	}
	return spawn(
		program,
		[
			`--user-data-dir=${profile}`,
			`--remote-debugging-address=${HOST}`,
			`--remote-debugging-port=${port}`,
			"--no-first-run",
			"--no-default-browser-check",
			"--disable-background-mode",
			"--disable-background-networking",
			"about:blank",
		],
		{ cwd: profile, stdio: ["ignore", "ignore", "pipe"], env },
	);
}

function chromeProcess(child: ReturnType<typeof start>, port: number, timeout: number) {
	let socket: WebSocket | undefined;
	let version: string | undefined;
	let ended = false;
	let stopping: Promise<void> | undefined;
	const exited = new Promise<void>((resolve) => {
		const exit = () => {
			ended = true;
			socket?.terminate();
			resolve();
		};
		child.once("exit", exit);
		child.on("error", () => {
			if (!child.pid) exit();
		});
	});
	let timer: ReturnType<typeof setTimeout>;
	const ready = new Promise<void>((resolve, reject) => {
		const fail = () => reject(new Error("Chrome did not confirm its debugging endpoint"));
		timer = setTimeout(fail, timeout);
		void exited.then(fail);
		child.stderr.on("error", fail);
		let tail = "";
		// Pin the random browser WebSocket path announced on our own child pipe. Never rediscover
		// it via /json/version: another process could win a race after the port check.
		child.stderr.on("data", (chunk: Buffer) => {
			if (ended || stopping || socket) return;
			const text = tail + chunk.toString();
			tail = text.slice(-256);
			const address = /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[\da-f-]{36})\r?\n/i.exec(
				text,
			)?.[1];
			if (!address) return;
			if (!address.startsWith(`ws://${HOST}:${port}/`)) return fail();
			const ws = new WebSocket(address, { followRedirects: false, maxPayload: 1024 * 1024 });
			socket = ws;
			ws.on("error", fail);
			ws.once("close", fail);
			ws.once("open", () => {
				ws.send(JSON.stringify({ id: 1, method: "Browser.getVersion" }));
				ws.send(JSON.stringify({ id: 2, method: "SystemInfo.getProcessInfo" }));
			});
			let product: string | undefined;
			let owned = false;
			ws.on("message", (data) => {
				if (version || ended) return;
				try {
					const { id, result } = JSON.parse(data.toString());
					if (id === 1) {
						product = result?.product;
						if (typeof product !== "string" || !/^(Chrome|Chromium)\/[\d.]{1,64}$/.test(product)) return fail();
					} else if (id === 2) {
						owned = result?.processInfo?.some(
							(p: { type: string; id: number }) => p.type === "browser" && p.id === child.pid,
						);
						if (!owned) return fail();
					}
					if (owned && product) {
						version = product;
						resolve();
					}
				} catch {
					fail();
				}
			});
		});
	}).finally(() => clearTimeout(timer));

	async function wait(ms: number) {
		let timer: ReturnType<typeof setTimeout> | undefined;
		await Promise.race([
			exited,
			new Promise<void>((resolve) => {
				timer = setTimeout(resolve, ms);
			}),
		]);
		clearTimeout(timer);
	}
	async function close() {
		if (ended) return;
		if (version && socket?.readyState === WebSocket.OPEN) {
			socket.send(JSON.stringify({ id: 3, method: "Browser.close" }));
			await wait(1200);
		}
		socket?.terminate();
		if (!ended) {
			child.kill("SIGTERM");
			await wait(600);
		}
		if (!ended) {
			child.kill("SIGKILL");
			await wait(300);
		}
	}
	return {
		exited,
		ready,
		version: () => (!ended && socket?.readyState === WebSocket.OPEN ? version : undefined),
		stop: () => (stopping ??= close()),
	};
}

type State = NonNullable<BrowserStatus["managedState"]>;

export function createBrowser(
	home: string,
	// Test seams only; executable, arguments and port are never client supplied.
	{ port = PORT, discover = findChrome, launchProcess = start, timeout = 15_000 } = {},
) {
	const profileDir = resolve(home, "browser", "chrome");
	let active: ReturnType<typeof chromeProcess> | undefined;
	let starting: Promise<BrowserStatus> | undefined;
	let stopping: Promise<void> | undefined;
	let disposed = false;
	let executablePath: string | undefined;
	const snapshot = (managedState: State): BrowserStatus => ({
		mode: "chrome",
		managedState,
		connected: managedState === "running",
		canLaunch: managedState === "ready",
		canStop: !!active && !stopping,
		endpoint: `http://${HOST}:${port}`,
		profileDir,
		executablePath,
		browserVersion: active?.version(),
	});
	async function status(): Promise<BrowserStatus> {
		if (stopping) return snapshot("stopping");
		if (starting) return snapshot("starting");
		if (active) return snapshot(active.version() ? "running" : "failed");
		executablePath = discover();
		if (!executablePath) return snapshot("missing");
		const free = await available(port);
		if (starting || active || stopping) return status();
		return snapshot(free ? "ready" : "busy");
	}
	async function open() {
		executablePath = discover();
		if (!executablePath) throw new RequestError("not_found", "Chrome or Chromium was not found.");
		if (!(await available(port))) throw new RequestError("conflict", "The Chrome debugging port is already in use.");
		if (disposed || stopping) throw new RequestError("conflict", "Chrome launch cancelled.");
		try {
			prepareProfile(profileDir);
			const running = chromeProcess(launchProcess(executablePath, profileDir, port), port, timeout);
			active = running;
			void running.exited.then(() => {
				if (active === running) active = undefined;
			});
			await running.ready;
			if (!running.version() || disposed || stopping) throw new Error("Chrome unavailable");
			return snapshot("running");
		} catch {
			await active?.stop();
			throw new RequestError(
				"conflict",
				"Could not start a verified Chrome. Check the dedicated profile and debugging port.",
			);
		}
	}
	async function launch() {
		if (disposed || stopping) throw new RequestError("conflict", "Chrome is stopping.");
		if (starting) return starting;
		if (active) return status();
		starting = open().finally(() => {
			starting = undefined;
		});
		return starting;
	}
	async function shutdown() {
		if (stopping) return stopping;
		stopping = Promise.all([active?.stop(), starting?.catch(() => {})])
			.then(() => {})
			.finally(() => {
				stopping = undefined;
			});
		return stopping;
	}
	return {
		status,
		launch,
		async stop() {
			await shutdown();
			if (active) throw new RequestError("conflict", "Chrome did not exit.");
			return status();
		},
		async dispose() {
			disposed = true;
			await shutdown();
		},
	};
}

export function browserHandlers(browser: ReturnType<typeof createBrowser>): Handlers {
	const local = (action: () => Promise<BrowserStatus>) => (params: Record<string, never>, client: ClientConnection) => {
		if (!client.localDesktop || !client.loopback || client.via !== "direct" || client.deviceId)
			throw new RequestError("forbidden", "Local Desktop required.");
		if (!params || typeof params !== "object" || Array.isArray(params) || Object.keys(params).length)
			throw new RequestError("bad_request", "Browser methods take no arguments.");
		return action();
	};
	return {
		"browser.status": local(browser.status),
		"browser.launch": local(browser.launch),
		"browser.stop": local(browser.stop),
	};
}
