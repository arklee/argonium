// Desktop-only entrypoint. No framework imports or privileged plugins in the shared Web app.
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";

const listeners = new Set();
const notices = new Map();
const remoteKey = "argon.desktop.remote";
const active = () => localStorage.getItem("argon.backendUrl");
const report = (error) => console.error("Desktop host", error);
const boot = await invoke("bootstrap", {
	remote: localStorage.getItem(remoteKey) === "true",
	active: active(),
});
if (boot.chrome) document.documentElement.dataset.windowChrome = boot.chrome;
const nativeWindow = getCurrentWindow();
if (boot.error)
	window.alert(`Could not start the local gateway. You can still connect to another gateway.\n${boot.error}`);
if (boot.fragment) {
	localStorage.setItem(remoteKey, "true");
	location.hash = boot.fragment;
} else if (boot.token) {
	const params = new URLSearchParams({ token: boot.token, backend: boot.local });
	history.replaceState(null, "", `#${params}`);
}
const isLocal = () => boot.token && active() === boot.local && localStorage.getItem("argon.token") === boot.token;
function files(action, path) {
	if (!isLocal()) return Promise.reject(new Error("Local gateway required"));
	return invoke("files", { action, path });
}
const controls = {
	minimize: () => nativeWindow.minimize().catch(report),
	toggleMaximize: () => nativeWindow.toggleMaximize().catch(report),
	close: () => nativeWindow.close().catch(report),
	showMenu() {
		const button = document.querySelector(".window-controls button")?.getBoundingClientRect();
		const anchor = button && boot.chrome === "linux" ? [button.left, button.bottom] : null;
		return invoke("show_window_menu", { anchor }).catch(report);
	},
};

function linuxWindow() {
	const subscribers = new Set();
	let systemTitleBar = boot.systemTitleBar;
	let maximized = false;
	const get = async () => {
		try {
			maximized = await nativeWindow.isMaximized();
		} catch (error) {
			report(error);
		}
		return { maximized, systemTitleBar };
	};
	const publish = async () => {
		const state = await get();
		for (const listener of subscribers) listener(state);
		return state;
	};
	window.addEventListener("resize", () => publish().catch(report));
	return {
		...controls,
		get,
		async setPreferences({ systemTitleBar: enabled }) {
			await invoke("set_system_title_bar", { enabled });
			systemTitleBar = enabled;
			return publish();
		},
		onState(listener) {
			subscribers.add(listener);
			return () => subscribers.delete(listener);
		},
	};
}

let prompting;
function requestMicrophone() {
	prompting ??= invoke("request_microphone", { chinese: document.documentElement.lang.startsWith("zh") })
		.then((allowed) => {
			if (!allowed) throw new DOMException("Microphone access denied", "NotAllowedError");
		})
		.finally(() => {
			prompting = undefined;
		});
	return prompting;
}

window.argonDesktop = {
	openExternal: (url) => invoke("plugin:opener|open_url", { url }),
	saveFile: (filename, data) => invoke("save_file", { filename, data }),
	caption: boot.chrome === "win32" ? { ...controls, isMaximized: () => nativeWindow.isMaximized() } : undefined,
	...(boot.chrome === "linux" ? { window: linuxWindow(), requestMicrophone } : {}),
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
		isSupported: async () => (boot.chrome === "linux" ? invoke("notifications_supported") : true),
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
window.addEventListener("argon-notification", ({ detail: { id, clicked } }) => {
	if (clicked && notices.has(id)) {
		invoke("focus_main").catch(report);
		for (const listener of listeners) listener(id, notices.get(id));
	}
	notices.delete(id);
});
window.addEventListener("argon-gateway", ({ detail }) => {
	if (detail !== "remote" && detail !== "local") return;
	localStorage.removeItem("argon.token");
	localStorage.removeItem("argon.backendUrl");
	localStorage.setItem(remoteKey, String(detail === "remote"));
	location.reload();
});
if (boot.smoke) {
	// The separate AppKit and WinForms shells own these effects. Check the actual WebView after startup.
	function hasNativeBackdrop() {
		if (document.querySelector('[data-material], link[href$="/native.css"]')) return true;
		return [...document.querySelectorAll("body, .window-sidebar, .window-workspace")].some((element) => {
			const style = getComputedStyle(element);
			return [style.backdropFilter, style.webkitBackdropFilter].some((filter) => filter && filter !== "none");
		});
	}
	// Invalid input checks the native permission gate without opening a dialog or touching a file.
	const denied = await invoke("files", { action: "probe" }).catch((error) => error === "Local gateway required");
	let connected = false;
	window.WebSocket = class extends WebSocket {
		constructor(...args) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				if (typeof data === "string" && data.includes('"kind":"welcome"')) connected = true;
			});
		}
	};
	setTimeout(
		async () => {
			const buttons = document.querySelectorAll(".window-controls button").length;
			const controls =
				boot.chrome === "darwin"
					? buttons === 0
					: buttons === (boot.systemTitleBar ? 1 : 4) &&
						(boot.chrome !== "linux" || typeof window.argonDesktop.requestMicrophone === "function") &&
						typeof (await nativeWindow.isMaximized().catch(report)) === "boolean";
			await invoke("smoke_result", {
				result: {
					connected,
					chrome: document.documentElement.dataset.windowChrome,
					denied,
					controls,
					saveDialog: typeof window.argonDesktop.saveFile === "function",
					rendered: !!document.querySelector("#root > *"),
					nativeBackdrop: hasNativeBackdrop(),
					local: !!isLocal(),
					crypto: !!crypto.subtle && typeof crypto.randomUUID === "function",
					origin: location.origin,
				},
			});
		},
		4500,
	);
}
await import(document.querySelector("script[data-entry]").dataset.entry);
