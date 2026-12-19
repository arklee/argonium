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
window.argonDesktop = {
	caption:
		boot.chrome === "win32"
			? {
					isMaximized: () => nativeWindow.isMaximized(),
					minimize: () => nativeWindow.minimize().catch(report),
					toggleMaximize: () => nativeWindow.toggleMaximize().catch(report),
					close: () => nativeWindow.close().catch(report),
					showMenu: () => invoke("show_window_menu").catch(report),
				}
			: undefined,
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
		isSupported: async () => true,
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
		() =>
			invoke("smoke_result", {
				result: {
					connected,
					chrome: document.documentElement.dataset.windowChrome,
					denied,
					rendered: !!document.querySelector("#root > *"),
					nativeBackdrop: hasNativeBackdrop(),
					local: !!isLocal(),
					crypto: !!crypto.subtle && typeof crypto.randomUUID === "function",
					origin: location.origin,
				},
			}),
		4500,
	);
}
await import(document.querySelector("script[data-entry]").dataset.entry);
