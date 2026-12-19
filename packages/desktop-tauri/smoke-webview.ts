import type { ArgonDesktopBridge } from "@argonium/shared";
import { invoke } from "@tauri-apps/api/core";

function hasNativeBackdrop() {
	if (document.querySelector('[data-material], link[href$="/native.css"]')) return true;
	return [...document.querySelectorAll("body, .window-sidebar, .window-workspace")].some((element) => {
		const style = getComputedStyle(element);
		return [style.backdropFilter, style.getPropertyValue("-webkit-backdrop-filter")].some(
			(filter) => filter && filter !== "none",
		);
	});
}

// Exercise the packaged bridge and native handlers. Invalid inputs must fail before any OS side effect.
export async function startSmoke(host: ArgonDesktopBridge, expectConnection: boolean) {
	const files = await invoke("files", { action: "probe" }).catch((error) => error);
	const saveDialog = await host.saveFile?.("probe", "!").catch((error) => error === "Invalid download data");
	const browser = await host.openExternal?.("file:///probe").catch((error) => error === "Invalid external URL");
	let connected = false;
	window.WebSocket = class extends WebSocket {
		constructor(...args: ConstructorParameters<typeof WebSocket>) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				if (typeof data === "string" && data.includes('"kind":"welcome"')) connected = true;
			});
		}
	};
	// A cold WebView can still be loading the app when the first timer fires.
	// Wait for the actual handshake, leaving time for the native watchdog.
	const deadline = performance.now() + 16_000;
	async function report() {
		if (performance.now() < deadline && (!document.querySelector("#root > *") || (expectConnection && !connected))) {
			setTimeout(report, 250);
			return;
		}
		const chrome = document.documentElement.dataset.windowChrome;
		const local = host.isLocalGateway?.();
		const buttons = document.querySelectorAll(".window-controls button").length;
		const state = await host.window?.get().catch(() => undefined);
		const controls =
			chrome === "darwin"
				? buttons === 0 && !host.window
				: buttons === (state?.systemTitleBar ? 1 : 4) &&
					typeof state?.maximized === "boolean" &&
					!!host.window?.setPreferences === (chrome === "linux");
		await invoke("smoke_result", {
			result: {
				connected,
				chrome,
				controls,
				saveDialog,
				browser,
				microphone:
					!!host.requestMicrophone === (chrome === "linux") &&
					window.isSecureContext &&
					typeof navigator.mediaDevices?.getUserMedia === "function" &&
					typeof AudioContext === "function" &&
					typeof AudioWorkletNode === "function",
				denied: files === "Local gateway required",
				paths:
					[host.openPath, host.pickDirectory, host.showItemInFolder, host.trashItem].every(
						(method) => !!method === local,
					) && files === (local ? "Invalid local path" : "Local gateway required"),
				rendered: !!document.querySelector("#root > *"),
				nativeBackdrop: hasNativeBackdrop(),
				local,
				crypto: !!crypto.subtle && typeof crypto.randomUUID === "function",
				origin: location.origin,
			},
		});
	}
	setTimeout(report, 1000);
}
