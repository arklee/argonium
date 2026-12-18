// Only bundled in native apps. WebView2 replies carry the id of the request they settle.
const webview = window.chrome?.webview;
function windowsBridge() {
	const pending = new Map();
	let sequence = 0;
	webview.addEventListener("message", ({ data }) => {
		if (data.event) return window.argonNativeEvent?.(data.event, data.value);
		const reply = pending.get(data.seq);
		if (!reply) return;
		pending.delete(data.seq);
		if (data.error) reply.reject(new Error(data.error));
		else reply.resolve(data.result);
	});
	return (action, data = {}) =>
		new Promise((resolve, reject) => {
			const seq = ++sequence;
			pending.set(seq, { resolve, reject });
			webview.postMessage({ seq, action, ...data });
		});
}
const call = webview
	? windowsBridge()
	: (action, data = {}) => window.webkit.messageHandlers.argonium.postMessage({ action, ...data });
const report = (err) => console.error("Argonium Native", err);
const remoteKey = "argon.desktop.remote";
const active = () => localStorage.getItem("argon.backendUrl");
const root = document.documentElement;
root.dataset.windowChrome = webview ? "win32" : "darwin";
const boot = await call("bootstrap", { remote: localStorage.getItem(remoteKey) === "true", active: active() });
root.dataset.material = boot.material;

if (boot.preview && !localStorage.getItem("argon.language")) {
	localStorage.setItem("argon.language", "zh-CN");
	localStorage.setItem("argon.onboarding.appearance", "1");
	localStorage.setItem("argon.schemes", JSON.stringify({ light: "default-light", dark: "one-dark" }));
}
if (boot.fragment) {
	localStorage.setItem(remoteKey, "true");
	location.hash = boot.fragment;
} else if (boot.token) {
	const params = new URLSearchParams({ token: boot.token, backend: boot.local });
	history.replaceState(null, "", `#${params}`);
}
const isLocal = () => !!boot.token && active() === boot.local && localStorage.getItem("argon.token") === boot.token;
const file = (op, path) =>
	isLocal() ? call("files", { op, path }) : Promise.reject(new Error("Local gateway required"));
const notices = new Map();
const listeners = new Set();
window.argonDesktop = {
	...(boot.token
		? {
				pickDirectory: (path) => file("pick", path),
				openPath: (path) => file("open", path),
				showItemInFolder: (path) => file("reveal", path),
				trashItem: (path) => file("trash", path),
			}
		: {}),
	setTheme(theme) {
		// AppKit tracks system appearance itself. DWM needs an explicit polarity.
		if (webview && theme === "system") theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
		return call("theme", { theme }).catch(report);
	},
	setGatewayMode(mode) {
		localStorage.setItem(remoteKey, String(mode === "remote" || active() !== boot.local));
		if (mode === "local") location.reload();
	},
	notifications: {
		isSupported: async () => true,
		async show({ id, title, body, target, silent }) {
			notices.set(id, target);
			const ok = await call("notify", { id, title, body, silent: !!silent }).catch(() => false);
			if (!ok) notices.delete(id);
			return ok;
		},
		async close(id) {
			notices.delete(id);
			await call("dismiss", { id });
		},
		onClick(listener) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
	},
};

window.argonNativeEvent = (event, value) => {
	if (event === "material") root.dataset.material = value;
	if (event === "notification" && notices.has(value)) {
		for (const listener of listeners) listener(value, notices.get(value));
		notices.delete(value);
	}
	if (event === "gateway") {
		localStorage.removeItem("argon.token");
		localStorage.removeItem("argon.backendUrl");
		localStorage.setItem(remoteKey, String(value === "remote"));
		location.reload();
	}
	if (event === "shortcut") {
		const key = { new: "o", file: "p", sidebar: "b", settings: "," }[value];
		if (key)
			window.dispatchEvent(
				new KeyboardEvent("keydown", {
					metaKey: !webview,
					ctrlKey: !!webview,
					key,
					shiftKey: value === "new",
					cancelable: true,
				}),
			);
	}
};

if (webview)
	document.addEventListener("keydown", (event) => {
		if (event.altKey && !event.ctrlKey && !event.isComposing && event.code === "KeyM") {
			event.preventDefault();
			call("menu").catch(report);
		}
	});
else
	document.addEventListener("mousedown", (event) => {
		if (!event.isTrusted || event.button !== 0 || !(event.target instanceof Element)) return;
		const target = event.target;
		if (
			!target.closest(
				".window-drag-strip,.window-sidebar-header,.window-chat-header,.window-side-panel-header,.window-onboarding-drag",
			)
		)
			return;
		if (
			target.closest(
				"a,button,input,textarea,select,label,[draggable=true],[contenteditable],[role=button],[role=tab],[role=dialog],.window-no-drag",
			)
		)
			return;
		event.preventDefault();
		call("drag").catch(report);
	});

let connected = false;
if (boot.smoke) {
	window.WebSocket = class extends WebSocket {
		constructor(...args) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				if (typeof data === "string" && data.includes('"kind":"welcome"')) connected = true;
			});
		}
	};
}
try {
	await import(document.querySelector("script[data-entry]").dataset.entry);
	// A hidden WebKit window can defer animation frames until AppKit orders it onscreen.
	await call("ready");
	if (boot.error) await call("warning", { message: boot.error });
	if (boot.smoke) {
		setTimeout(async () => {
			const sidebar = document.querySelector(".window-sidebar");
			const denied = await call("files", { op: "probe" }).catch((e) => String(e).includes("Local gateway required"));
			let clicked = false;
			const off = window.argonDesktop.notifications.onClick((id, target) => {
				clicked = id === "smoke" && target.sessionId === "test";
			});
			notices.set("smoke", { sessionId: "test" });
			await call("smokeClick");
			off();
			const result = {
				clicked,
				connected,
				denied,
				local: isLocal(),
				crypto: !!crypto.subtle && typeof crypto.randomUUID === "function",
				rendered: !!document.querySelector("#root > *"),
				material: root.dataset.material,
				sidebar: sidebar?.clientWidth || 0,
				origin: location.origin,
				bridge: typeof window.argonDesktop.pickDirectory === "function",
			};
			await call("smoke", { result });
		}, 3500);
	}
} catch (error) {
	await call("failed", { message: String(error) });
}
