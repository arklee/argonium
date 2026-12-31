// Desktop-only entrypoint. No framework imports or privileged plugins in the shared Web app.
import type {
	DesktopNotificationsBridge,
	DesktopNotificationTarget,
	DesktopOverlaysBridge,
	DesktopWindowBridge,
	DesktopWindowState,
} from "@argonium/shared";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

import { startSmoke } from "./smoke-webview";

interface Bootstrap {
	edition: "desktop" | "client";
	managed?: boolean;
	chrome: "win32" | "darwin" | "linux";
	systemTitleBar?: boolean;
	smoke: boolean;
	local: string;
	fragment?: string;
	token?: string;
	error?: string;
}

const listeners = new Set<Parameters<DesktopNotificationsBridge["onClick"]>[0]>();
const notices = new Map<string, DesktopNotificationTarget | undefined>();
const remoteKey = "argon.desktop.remote";
const active = () => localStorage.getItem("argon.backendUrl");
const report = (error: unknown) => console.error("Desktop host", error);
const boot = await invoke<Bootstrap>("bootstrap", {
	remote: localStorage.getItem(remoteKey) === "true",
	active: active(),
});
document.documentElement.dataset.windowChrome = boot.chrome;
if (boot.error)
	window.alert(`Could not start the local gateway. You can still connect to another gateway.\n${boot.error}`);
if (boot.fragment) {
	localStorage.setItem(remoteKey, "true");
	location.hash = boot.fragment;
} else if (boot.token) {
	const params = new URLSearchParams({ token: boot.token, backend: boot.local });
	history.replaceState(null, "", `#${params}`);
}
const isLocalGateway = () =>
	!!boot.token && active() === boot.local && localStorage.getItem("argon.token") === boot.token;
const isManaged = () => boot.edition === "desktop" && !!boot.managed && isLocalGateway();
function files(action: "pick", path?: string): Promise<string | null>;
function files(action: "open" | "reveal" | "trash", path: string): Promise<void>;
function files(action: string, path?: string) {
	if (!isLocalGateway()) return Promise.reject(new Error("Local gateway required"));
	return invoke("files", { action, path });
}

function windowControls(): DesktopWindowBridge {
	const nativeWindow = getCurrentWindow();
	const subscribers = new Set<(state: DesktopWindowState) => void>();
	let systemTitleBar = boot.systemTitleBar ?? false;
	const get = async () => ({ maximized: await nativeWindow.isMaximized(), systemTitleBar });
	const publish = async () => {
		const state = await get();
		for (const listener of subscribers) listener(state);
		return state;
	};
	window.addEventListener("resize", () => publish().catch(report));
	return {
		minimize: () => nativeWindow.minimize().catch(report),
		toggleMaximize: () => nativeWindow.toggleMaximize().catch(report),
		close: () => nativeWindow.close().catch(report),
		showMenu() {
			const button = document.querySelector(".window-controls button")?.getBoundingClientRect();
			const anchor = button && boot.chrome === "linux" ? [button.left, button.bottom] : null;
			return invoke("show_window_menu", { anchor }).catch(report);
		},
		get,
		setPreferences:
			boot.chrome === "linux"
				? async ({ systemTitleBar: enabled }) => {
						if (enabled !== undefined) {
							await invoke("set_system_title_bar", { enabled });
							systemTitleBar = enabled;
						}
						return publish();
					}
				: undefined,
		onState(listener) {
			subscribers.add(listener);
			return () => subscribers.delete(listener);
		},
	};
}

let prompting: Promise<void> | undefined;
function requestMicrophone() {
	prompting ??= invoke<boolean>("request_microphone", { chinese: document.documentElement.lang.startsWith("zh") })
		.then((allowed) => {
			if (!allowed) throw new DOMException("Microphone access denied", "NotAllowedError");
		})
		.finally(() => {
			prompting = undefined;
		});
	return prompting;
}

const overlays: DesktopOverlaysBridge = {
	open() {
		const id = `argon-overlay-${crypto.randomUUID()}`;
		// WKWebView's new-window request may omit the fragment. The native handler uses
		// this path only to name the window and cancels navigation off its blank document.
		const target = boot.chrome === "darwin" ? `tauri://localhost/${id}` : `about:blank#${id}`;
		const popup = window.open(target, id, "popup");
		if (!popup) return;
		return {
			popup,
			showAnnotations: __ARGONIUM_EXPERIMENTAL__
				? async (aspect) => {
						if (!isManaged()) throw new Error("Desktop-managed gateway required");
						await invoke("overlay_bounds", { id, aspect });
					}
				: undefined,
			setBounds: (monitor, bounds) => invoke("overlay_bounds", { id, monitor, bounds }),
			passThrough: (hits) => invoke("overlay_pass_through", { id, hits }),
			close: () => invoke("overlay_close", { id }),
		};
	},
	workArea: (monitor, followCursor = false) => invoke("overlay_area", { monitor, followCursor }),
	showMain: () => void invoke("focus_main").catch(report),
};

window.argonDesktop = {
	edition: boot.edition,
	managed: !!boot.managed,
	skydivePointer:
		__ARGONIUM_EXPERIMENTAL__ && boot.chrome === "darwin" && boot.managed
			? {
					async approve(request) {
						if (!isManaged()) throw new Error("Desktop-managed gateway required");
						return invoke<string>("skydive_pointer", {
							...request,
							chinese: document.documentElement.lang.startsWith("zh"),
						});
					},
					async commit(token) {
						if (!isManaged()) throw new Error("Desktop-managed gateway required");
						await invoke("skydive_pointer_commit", { token });
					},
					cancel: () => invoke("skydive_pointer_cancel"),
				}
			: undefined,
	overlays: boot.chrome === "linux" ? undefined : overlays,
	isLocalGateway,
	openExternal: (url) => invoke("open_external", { url }),
	saveFile: (filename, data) => invoke("save_file", { filename, data }),
	window: boot.chrome === "darwin" ? undefined : windowControls(),
	requestMicrophone: boot.chrome === "linux" ? requestMicrophone : undefined,
	...(boot.token
		? {
				pickDirectory: (path) => files("pick", path),
				openPath: (path) => files("open", path),
				showItemInFolder: (path) => files("reveal", path),
				trashItem: (path) => files("trash", path),
			}
		: {}),
	setTheme: (theme) => invoke("theme", { theme }).catch(report),
	setGatewayMode(mode) {
		localStorage.setItem(remoteKey, String(mode === "remote" || active() !== boot.local));
		// The shared connection switcher already reloads remote selections.
		if (mode === "local") location.reload();
	},
	notifications: {
		isSupported: async () => (boot.chrome === "linux" ? invoke<boolean>("notifications_supported") : true),
		async show({ id, title, body, target, silent }) {
			notices.set(id, target);
			try {
				await invoke("notify", { id, title, body, silent: !!silent });
				return true;
			} catch (error) {
				notices.delete(id);
				report(error);
				return false;
			}
		},
		async close(id) {
			notices.delete(id);
		},
		onClick(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	},
};
window.addEventListener("argon-notification", (event) => {
	const { id, clicked } = (event as CustomEvent<{ id: string; clicked: boolean }>).detail;
	if (clicked && notices.has(id)) {
		invoke("focus_main").catch(report);
		for (const listener of listeners) listener(id, notices.get(id));
	}
	notices.delete(id);
});
window.addEventListener("argon-gateway", (event) => {
	const { detail } = event as CustomEvent<string>;
	if (detail !== "remote" && detail !== "local") return;
	localStorage.removeItem("argon.token");
	localStorage.removeItem("argon.backendUrl");
	localStorage.setItem(remoteKey, String(detail === "remote"));
	location.reload();
});
if (boot.smoke) await startSmoke(window.argonDesktop, !!(boot.token || boot.fragment));
const entry = document.querySelector<HTMLScriptElement>("script[data-entry]")?.dataset.entry;
if (!entry) throw new Error("Missing desktop entry module");
await import(entry);
