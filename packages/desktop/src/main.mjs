/**
 * The desktop app: the web client in a window.
 *
 * It talks to a gateway like any other client. Two ways to use it:
 *   - this computer: if no gateway answers on 127.0.0.1 the app starts one, and connects with that gateway's own
 *     token (read from its home directory; only this machine's user can).
 *   - another machine: the connect screen takes the gateway's address and a pairing code (`argonium pair`).
 * The choice is remembered. The page is served from `argonium://app`, which gateways accept as an origin.
 *
 * The gateway this app starts can also serve other devices ("Allow Other Devices to Connect"), keep running after
 * the window closes, or run with no window at all (`--gateway`), which is what a server or a login item wants.
 *
 * Deliberately plain JavaScript with no build step of its own: it only needs the built web client.
 */

import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { dirname, extname, isAbsolute, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, nativeTheme, net, protocol, shell } from "electron";

import { checkFeed } from "./updates.mjs";

const here = dirname(fileURLToPath(import.meta.url));
// A packaged app carries the web client and a bundled gateway next to this file (scripts/package.mjs).
const BUNDLED_GATEWAY = join(here, "../gateway/gateway.mjs");
const PACKAGED = existsSync(BUNDLED_GATEWAY);
if (!PACKAGED) {
	const { devEnv } = await import("../../../scripts/dev-env.mjs");
	Object.assign(process.env, devEnv());
	const data = join(process.env.ARGONIUM_HOME, "electron");
	mkdirSync(data, { recursive: true, mode: 0o700 });
	app.setPath("userData", data);
}
const WEB_ROOT = process.env.ARGONIUM_WEB_ROOT ?? join(here, PACKAGED ? "../web" : "../../web/dist");
const GATEWAY_CLI = join(here, "../../gateway/src/cli.ts");
const GATEWAY_HOME = process.env.ARGONIUM_HOME ?? join(homedir(), ".argonium");
const PORT = Number(process.env.ARGONIUM_PORT ?? 7979);
const LOCAL_URL = `ws://127.0.0.1:${PORT}`;
const SMOKE = process.argv.includes("--smoke");
// No window: only the gateway, until the app is opened again or quit.
const HEADLESS = process.argv.includes("--gateway");

protocol.registerSchemesAsPrivileged([
	// Microphone capture and the PCM AudioWorklet require a secure context.
	{ scheme: "argonium", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

// ---- remembered choice ------------------------------------------------------------------------------------------

const settingsFile = () => join(app.getPath("userData"), "desktop.json");
function readSettings() {
	try {
		return JSON.parse(readFileSync(settingsFile(), "utf8"));
	} catch {
		return {};
	}
}
function writeSettings(settings) {
	mkdirSync(dirname(settingsFile()), { recursive: true });
	writeFileSync(settingsFile(), JSON.stringify(settings, null, "\t"));
}

// ---- gateway on this computer -----------------------------------------------------------------------------------

/** @type {import("node:child_process").ChildProcess | undefined} */
let ownGateway;
// One owner transition at a time, including the gap between stopping and restarting for sharing.
let gatewayQueue = Promise.resolve();
function withGateway(operation) {
	const next = gatewayQueue.then(operation);
	gatewayQueue = next.catch(() => {});
	return next;
}

async function localGatewayUp() {
	try {
		const response = await fetch(`http://127.0.0.1:${PORT}/healthz`, {
			signal: AbortSignal.timeout(1500),
			redirect: "error",
		});
		return response.ok && (await response.json())?.ok === true;
	} catch {
		return false;
	}
}

/** Make sure a gateway answers on this computer; start one (it stops with the app) when none does. */
function ensureLocalGateway() {
	return withGateway(() => startLocalGateway(readSettings().shareOnNetwork === true));
}

async function startLocalGateway(share) {
	if (await localGatewayUp()) return;
	if (ownGateway) throw new Error("The managed gateway is not responding.");
	const env = {
		...process.env,
		ARGONIUM_HOME: GATEWAY_HOME,
		ARGONIUM_PORT: String(PORT),
		// The same web client this window shows, for a browser on another device.
		ARGONIUM_WEB_ROOT: WEB_ROOT,
		// Reachable from other devices only when asked for; pairing is still needed to use it.
		ARGONIUM_HOST: share ? "0.0.0.0" : "127.0.0.1",
		ARGONIUM_DESKTOP_STDIN: "1",
	};
	const child = spawn("bun", ["--no-env-file", "--no-install", PACKAGED ? BUNDLED_GATEWAY : GATEWAY_CLI, "serve"], {
		cwd: PACKAGED ? homedir() : dirname(GATEWAY_CLI),
		env,
		stdio: ["pipe", "ignore", "ignore"],
	});
	ownGateway = child;
	let failure;
	child.once("error", (error) => {
		failure = error;
		if (!child.pid && ownGateway === child) ownGateway = undefined;
	});
	child.once("exit", (code) => {
		failure ??= new Error(`The gateway exited with code ${code}.`);
		if (ownGateway === child) ownGateway = undefined;
	});
	const deadline = Date.now() + 20_000;
	while (Date.now() < deadline) {
		if (failure) throw failure;
		if ((await localGatewayUp()) && ownGateway === child) return;
		await new Promise((resolve) => setTimeout(resolve, 200));
	}
	await stopOwnGateway();
	throw new Error("The gateway did not start in time.");
}

/** Stop the gateway this app started and wait until it has let go of the port. */
async function stopOwnGateway() {
	const child = ownGateway;
	if (!child || child.exitCode !== null || child.signalCode !== null) return;
	await new Promise((resolve, reject) => {
		const force = setTimeout(() => child.kill("SIGKILL"), 3000);
		const timeout = setTimeout(() => reject(new Error("The gateway did not stop.")), 6000);
		child.once("exit", () => {
			clearTimeout(force);
			clearTimeout(timeout);
			resolve();
		});
		child.stdin.end();
	});
}

/** Addresses another device on the same network can reach this computer's gateway at. */
function networkAddresses() {
	return Object.values(networkInterfaces())
		.flat()
		.filter((address) => address && address.family === "IPv4" && !address.internal)
		.map((address) => `ws://${address.address}:${PORT}`);
}

async function setShareOnNetwork(share) {
	const managed = await withGateway(() => restartForSharing(share)).finally(buildMenu);
	if (!managed) {
		await dialog.showMessageBox({
			type: "info",
			message: "The gateway was not started by this app",
			detail: `Start it with ARGONIUM_HOST=${share ? "0.0.0.0" : "127.0.0.1"} to change who can reach it.`,
		});
		return;
	}
	if (share)
		await dialog.showMessageBox({
			message: "Other devices can now connect",
			detail: [
				"On the other device, enter one of these addresses and a pairing code from Settings → Devices:",
				"",
				...(networkAddresses().length > 0 ? networkAddresses() : ["(no network address found)"]),
			].join("\n"),
		});
}

async function restartForSharing(share) {
	if (!ownGateway && (await localGatewayUp())) return false;
	await stopOwnGateway();
	try {
		await startLocalGateway(share);
		if (!ownGateway) throw new Error("Gateway port is occupied by another process.");
		writeSettings({ ...readSettings(), shareOnNetwork: share });
	} catch (error) {
		await stopOwnGateway();
		await startLocalGateway(false).catch(() => {});
		writeSettings({ ...readSettings(), shareOnNetwork: false });
		throw error;
	}
	return true;
}

const localToken = () => (process.env.ARGONIUM_TOKEN || readFileSync(join(GATEWAY_HOME, "token"), "utf8")).trim();

// ---- window -----------------------------------------------------------------------------------------------------

const MIME = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
	".wasm": "application/wasm",
};

function serveWebClient() {
	protocol.handle("argonium", async (request) => {
		const path = decodeURIComponent(new URL(request.url).pathname);
		const requested = normalize(join(WEB_ROOT, path));
		const file =
			requested.startsWith(WEB_ROOT) && existsSync(requested) && extname(requested)
				? requested
				: join(WEB_ROOT, "index.html");
		const response = await net.fetch(`file://${file}`);
		return new Response(response.body, {
			headers: { "content-type": MIME[extname(file)] ?? "application/octet-stream" },
		});
	});
}

/** @type {BrowserWindow | undefined} */
let window;

// ---- what the page asks for (preload.cjs) -----------------------------------------------------------------------

/** Shown notifications by the page's id, so the page can close one and a click finds its target. */
const notificationOutcomes = new Map();
const notifications = new Map();

function servePage() {
	const fromWindow = (event) => event.sender === window?.webContents;
	ipcMain.on("theme:set", (event, theme) => {
		if (fromWindow(event) && ["system", "light", "dark"].includes(theme)) nativeTheme.themeSource = theme;
	});
	ipcMain.on("gateway:mode", (event, mode) => {
		if (!fromWindow(event)) return;
		// The local gateway may not be running when the app started on a remote one.
		if (mode === "local") void connectHere().catch(showError);
		else if (mode === "remote") writeSettings({ ...readSettings(), mode });
	});
	// This computer's files, for a page that is on this computer's gateway (preload.cjs offers them only then).
	const onLocalGateway = (event) => fromWindow(event) && readSettings().mode === "local";
	ipcMain.on("gateway:is-local", (event) => {
		event.returnValue = onLocalGateway(event);
	});
	ipcMain.handle("files:pick-directory", async (event, defaultPath) => {
		if (!onLocalGateway(event) || !window) return null;
		const { canceled, filePaths } = await dialog.showOpenDialog(window, {
			properties: ["openDirectory", "createDirectory"],
			...(typeof defaultPath === "string" && existsSync(defaultPath) ? { defaultPath } : {}),
		});
		return canceled || !filePaths[0] ? null : filePaths[0];
	});
	const localPath = (event, path) => {
		if (!onLocalGateway(event) || typeof path !== "string" || !isAbsolute(path) || !existsSync(path))
			throw new Error("That path is not on this computer.");
		return path;
	};
	ipcMain.handle("files:open", async (event, path) => {
		const error = await shell.openPath(localPath(event, path));
		if (error) throw new Error(error);
	});
	ipcMain.handle("files:reveal", (event, path) => shell.showItemInFolder(localPath(event, path)));
	ipcMain.handle("files:trash", (event, path) => shell.trashItem(localPath(event, path)));
	ipcMain.handle("notification:supported", () => Notification.isSupported());
	ipcMain.handle("notification:show", (event, input) => {
		if (!fromWindow(event) || !Notification.isSupported() || typeof input?.id !== "string") return false;
		notifications.get(input.id)?.close();
		const notification = new Notification({
			title: String(input.title ?? "Argonium"),
			body: input.body === undefined ? undefined : String(input.body),
			silent: input.silent === true,
		});
		notifications.set(input.id, notification);
		// What the system made of it, for the self-check.
		notification.on("show", () => notificationOutcomes.set(input.id, "shown"));
		notification.on("failed", (_event, error) => notificationOutcomes.set(input.id, `failed: ${error}`));
		notification.on("close", () => notifications.get(input.id) === notification && notifications.delete(input.id));
		notification.on("click", () => {
			notifications.delete(input.id);
			if (!window) return;
			if (window.isMinimized()) window.restore();
			window.show();
			window.focus();
			window.webContents.send("notification:click", input.id, input.target);
		});
		notification.show();
		return true;
	});
	ipcMain.handle("notification:close", (event, id) => {
		if (!fromWindow(event)) return;
		notifications.get(id)?.close();
		notifications.delete(id);
	});
}

async function connectHere() {
	await ensureLocalGateway();
	writeSettings({ ...readSettings(), mode: "local" });
	// The fragment never leaves this process; the page moves it into its storage and clears it.
	await window?.loadURL(`argonium://app/#token=${encodeURIComponent(localToken())}&backend=${LOCAL_URL}`);
}

async function connectElsewhere() {
	writeSettings({ ...readSettings(), mode: "remote" });
	await window?.loadURL("argonium://app/");
	// Forget the stored gateway so the connect screen shows.
	await window?.webContents.executeJavaScript(
		'localStorage.removeItem("argon.token"); localStorage.removeItem("argon.backendUrl"); location.reload();',
	);
}

// ---- updates ----------------------------------------------------------------------------------------------------

/** Where releases are announced: set `updateFeed` in desktop.json (or ARGONIUM_UPDATE_FEED). None by default. */
const updateFeed = () => process.env.ARGONIUM_UPDATE_FEED ?? readSettings().updateFeed;

/** `quiet`: at launch, say something only when there is an update. */
async function checkForUpdates(quiet) {
	const feed = updateFeed();
	if (!feed) {
		if (!quiet)
			await dialog.showMessageBox({
				message: "No update source is set",
				detail: `Add "updateFeed" (a URL) to ${settingsFile()} to check for new versions.`,
			});
		return undefined;
	}
	const result = await checkFeed(feed, app.getVersion());
	if (quiet && !result.available) return result;
	if (result.error)
		await dialog.showMessageBox({ type: "warning", message: "Could not check for updates", detail: result.error });
	else if (!result.available) await dialog.showMessageBox({ message: `Argonium ${result.current} is up to date` });
	else {
		const { response } = await dialog.showMessageBox({
			message: `Argonium ${result.latest} is available`,
			detail: [`You have ${result.current}.`, result.notes].filter(Boolean).join("\n\n"),
			buttons: result.url ? ["Download", "Later"] : ["OK"],
			defaultId: 0,
			cancelId: 1,
		});
		if (result.url && response === 0) void shell.openExternal(result.url);
	}
	return result;
}

function buildMenu() {
	const template = [
		...(process.platform === "darwin" ? [{ role: "appMenu" }] : []),
		{
			label: "Gateway",
			submenu: [
				{ label: "Use This Computer", click: () => void connectHere().catch(showError) },
				{ label: "Connect to Another Gateway…", click: () => void connectElsewhere().catch(showError) },
				{ type: "separator" },
				{
					label: "Allow Other Devices to Connect",
					type: "checkbox",
					checked: readSettings().shareOnNetwork === true,
					click: (item) => void setShareOnNetwork(item.checked).catch(showError),
				},
				{
					label: "Keep Gateway Running After Closing the Window",
					type: "checkbox",
					checked: readSettings().keepRunning === true,
					click: (item) => writeSettings({ ...readSettings(), keepRunning: item.checked }),
				},
			],
		},
		{
			label: "Help",
			submenu: [{ label: "Check for Updates…", click: () => void checkForUpdates(false).catch(showError) }],
		},
		{ role: "editMenu" },
		{ role: "viewMenu" },
		{ role: "windowMenu" },
	];
	Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function showError(error) {
	dialog.showErrorBox("Argonium", error instanceof Error ? error.message : String(error));
}

async function start() {
	if (!existsSync(join(WEB_ROOT, "index.html"))) {
		showError(`The web client is not built (${WEB_ROOT}). Run "bun run build" first.`);
		app.quit();
		return;
	}
	serveWebClient();
	servePage();
	buildMenu();
	if (HEADLESS) {
		app.dock?.hide();
		await ensureLocalGateway();
		console.log(
			`Argonium gateway running on ${LOCAL_URL}${readSettings().shareOnNetwork ? ` (${networkAddresses().join(", ")})` : ""}`,
		);
		return;
	}
	await openWindow();
}

async function openWindow() {
	if (window) {
		if (window.isMinimized()) window.restore();
		window.show();
		window.focus();
		return;
	}
	await app.dock?.show();
	window = new BrowserWindow({
		width: 1280,
		height: 820,
		minWidth: 380,
		minHeight: 480,
		show: !SMOKE,
		backgroundColor: "#171717",
		title: "Argonium",
		icon:
			process.platform === "darwin"
				? undefined
				: join(here, PACKAGED ? "../icon.png" : "../../desktop-tauri/src-tauri/icons/icon.png"),
		webPreferences: {
			contextIsolation: true,
			sandbox: true,
			nodeIntegration: false,
			preload: join(here, "preload.cjs"),
		},
	});
	window.webContents.session.setPermissionRequestHandler((contents, permission, respond, details) => {
		const ownPage =
			contents === window?.webContents && details.isMainFrame && details.requestingUrl.startsWith("argonium://app/");
		const audio = permission === "media" && details.mediaTypes?.length === 1 && details.mediaTypes[0] === "audio";
		const clientPermissions = [
			"notifications",
			"clipboard-read",
			"clipboard-sanitized-write",
			"local-network",
			"local-network-access",
			"loopback-network",
		];
		respond(ownPage && (audio || clientPermissions.includes(permission)));
	});
	// Links to the outside open in the browser, never in the app's window.
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (/^https?:/.test(url)) void shell.openExternal(url);
		return { action: "deny" };
	});
	window.webContents.on("will-navigate", (event, url) => {
		if (!url.startsWith("argonium://app/")) event.preventDefault();
	});
	window.on("closed", () => {
		window = undefined;
	});

	const { mode } = readSettings();
	// A pairing link's fragment (`pair=CODE&backend=ws://host:port`) can be handed over at launch.
	const fragment = process.env.ARGONIUM_OPEN_FRAGMENT;
	if (fragment) {
		writeSettings({ ...readSettings(), mode: "remote" });
		await window.loadURL(`argonium://app/#${fragment}`);
	} else if (mode === "remote") await window.loadURL("argonium://app/");
	else {
		try {
			await connectHere();
		} catch (error) {
			// No gateway can run here (no Node, say): the app is still a client for one elsewhere.
			console.error("local gateway unavailable:", error);
			await window.loadURL("argonium://app/");
		}
	}

	// A packaged app looks for a newer version once per launch.
	if (PACKAGED && !SMOKE) void checkForUpdates(true).catch(() => undefined);

	if (SMOKE) {
		// Self-check for scripts: give the page time to connect, save what it shows, report, quit.
		await new Promise((resolve) => setTimeout(resolve, Number(process.env.ARGONIUM_SMOKE_WAIT ?? 6000)));
		const text = await window.webContents.executeJavaScript(
			"(window.argonDesktop?.notifications ? '[bridge] ' : '[no bridge] ') + (window.argonDesktop?.pickDirectory ? '[local files] ' : '[no local files] ') + (navigator.mediaDevices?.getUserMedia && window.AudioWorkletNode ? '[voice] ' : '[no voice] ') + document.body.innerText.slice(0, 400)",
		);
		let notification;
		if (process.env.ARGONIUM_SMOKE_NOTIFY) {
			// Through the same bridge the page uses, then wait for the system's verdict.
			const accepted = await window.webContents.executeJavaScript(
				"window.argonDesktop.notifications.show({ id: 'smoke', title: 'Argonium', body: 'Notification self-check' })",
			);
			await new Promise((resolve) => setTimeout(resolve, 2500));
			notification = {
				supported: Notification.isSupported(),
				accepted,
				outcome: notificationOutcomes.get("smoke") ?? "no event",
			};
			notifications.get("smoke")?.close();
		}
		// Without dialogs: what the update check would find.
		const update = updateFeed() ? await checkFeed(updateFeed(), app.getVersion()) : undefined;
		let gateway;
		if (process.env.ARGONIUM_SMOKE_SWITCH) {
			// The page's gateway switcher tells the shell which side it chose; switching to this computer reloads onto it.
			const before = readSettings().mode;
			await window.webContents.executeJavaScript("window.argonDesktop.setGatewayMode('remote')");
			await new Promise((resolve) => setTimeout(resolve, 500));
			const remote = readSettings().mode;
			await window.webContents.executeJavaScript("window.argonDesktop.setGatewayMode('local')");
			await new Promise((resolve) => setTimeout(resolve, 4000));
			const stored = await window.webContents.executeJavaScript("localStorage.getItem('argon.backendUrl')");
			gateway = {
				before,
				afterRemote: remote,
				afterLocal: readSettings().mode,
				pageGateway: stored,
				localUp: await localGatewayUp(),
			};
		}
		if (process.env.ARGONIUM_SMOKE_SHOT)
			writeFileSync(process.env.ARGONIUM_SMOKE_SHOT, (await window.webContents.capturePage()).toPNG());
		console.log(
			`SMOKE ${JSON.stringify({ url: window.webContents.getURL(), text, ...(notification ? { notification } : {}), ...(update ? { update } : {}), ...(gateway ? { gateway } : {}) })}`,
		);
		app.quit();
	}
}

// One app per user: opening it again brings the window back (also when only the gateway was running).
if (!SMOKE && !app.requestSingleInstanceLock()) app.quit();
else {
	app.on("second-instance", () => void openWindow().catch(showError));
	app.on("activate", () => void openWindow().catch(showError));
	app
		.whenReady()
		.then(start)
		.catch((error) => {
			showError(error);
			app.quit();
		});
}
app.on("window-all-closed", () => {
	// The gateway this app started keeps serving other devices when asked to; opening the app again shows the window.
	if (ownGateway && (HEADLESS || readSettings().keepRunning)) return;
	app.quit();
});
app.on("quit", () => ownGateway?.stdin.end());
