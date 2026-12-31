import type { ArgonDesktopBridge, DesktopOverlayBounds } from "@argonium/shared";
import { invoke } from "@tauri-apps/api/core";
import { smokeMedia } from "./smoke-media";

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
	// Smoke windows are incognito. Exercise a real portal near the right edge, including
	// its stylesheet, click handling and position before and after opening the panel.
	let pet: Window | undefined;
	let bounds: DesktopOverlayBounds | undefined;
	if (host.overlays && expectConnection) {
		localStorage.setItem("argon.pet", JSON.stringify({ enabled: true, placement: "desktop" }));
		const { open } = host.overlays;
		host.overlays.open = () => {
			const view = open();
			if (!view) return;
			pet = view.popup;
			const { setBounds } = view;
			view.setBounds = async (monitor, next) => {
				await setBounds(monitor, next);
				bounds = next;
			};
			return view;
		};
	}
	let connected = false;
	let skydiveOffer = false;
	let managedBrowser = false;
	window.WebSocket = class extends WebSocket {
		constructor(...args: ConstructorParameters<typeof WebSocket>) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				if (typeof data === "string" && data.includes('"kind":"welcome"')) {
					const welcome = JSON.parse(data);
					if (welcome.kind !== "welcome") return;
					connected = true;
					skydiveOffer = welcome.capabilities.includes("skydive.offer");
					managedBrowser = welcome.capabilities.some((name: string) => name.startsWith("browser."));
				}
			});
		}
	};
	// A cold WebView can still be loading the app when the first timer fires.
	// Wait for the actual handshake, leaving time for the native watchdog.
	const deadline = performance.now() + 16_000;
	async function report() {
		const button = pet?.document.querySelector<HTMLElement>('[data-overlay="pet"] [data-overlay-drag]');
		// The portal can mount before its stylesheet and native frame are ready.
		const ready =
			pet &&
			button &&
			bounds &&
			pet.innerWidth === bounds.width &&
			pet.getComputedStyle(button).pointerEvents === "auto" &&
			button.getBoundingClientRect().width > 0;
		if (
			performance.now() < deadline &&
			(!document.querySelector("#root > *") || (expectConnection && (!connected || (host.overlays && !ready))))
		) {
			setTimeout(report, 250);
			return;
		}
		const chrome = document.documentElement.dataset.windowChrome;
		let overlay = !host.overlays && chrome === "linux";
		let overlayProbe: object = {
			popup: !!pet,
			root: !!pet?.document.getElementById("overlay-root"),
			button: !!button,
			fallback: !!document.querySelector('[data-overlay="pet"]'),
			bounds,
		};
		if (host.overlays && expectConnection && ready && button && bounds && pet) {
			const before = button.getBoundingClientRect();
			const x = bounds.x + before.left;
			const y = bounds.y + before.top;
			button.click();
			// Wait for both the native resize and the WebView layout, not a fixed delay.
			const resizeDeadline = performance.now() + 4000;
			while (
				(bounds.width !== 300 || pet.innerWidth !== 300 || button.getAttribute("aria-expanded") !== "true") &&
				performance.now() < resizeDeadline
			) {
				await new Promise((resolve) => setTimeout(resolve, 50));
			}
			const after = button.getBoundingClientRect();
			const expanded = button.getAttribute("aria-expanded");
			const width = pet.innerWidth;
			const pointerEvents = pet.getComputedStyle(button).pointerEvents;
			const dx = Math.abs(bounds.x + after.left - x);
			const dy = Math.abs(bounds.y + after.top - y);
			overlayProbe = { expanded, width, pointerEvents, dx, dy };
			overlay = expanded === "true" && width === 300 && pointerEvents === "auto" && dx < 1 && dy < 1;
		} else if (host.overlays && !expectConnection) {
			const view = host.overlays.open();
			if (view) {
				view.popup.document.body.textContent = "overlay";
				const area = await host.overlays.workArea();
				await view.setBounds(area.monitor, { x: 50, y: 50, width: 300, height: 200 });
				await new Promise((resolve) => setTimeout(resolve, 250));
				overlay =
					area.width > 0 &&
					area.height > 0 &&
					view.popup.document.body.textContent === "overlay" &&
					view.popup.innerWidth === 300 &&
					view.popup.innerHeight === 200;
				await view.close();
			}
		}
		const local = host.isLocalGateway?.();
		// Only open the account picker. Never start a session or ask for device permissions.
		const launcher = document.querySelector<HTMLButtonElement>("[data-skydive-launcher]");
		if (__ARGONIUM_EXPERIMENTAL__ && launcher && skydiveOffer) {
			launcher.click();
			while (!document.querySelector("[data-skydive-panel]") && performance.now() < deadline) {
				await new Promise((resolve) => setTimeout(resolve, 100));
			}
		}
		const buttons = document.querySelectorAll(".window-controls button").length;
		const state = await host.window?.get().catch(() => undefined);
		const controls =
			chrome === "darwin"
				? buttons === 0 && !host.window
				: buttons === (state?.systemTitleBar ? 1 : 4) &&
					typeof state?.maximized === "boolean" &&
					!!host.window?.setPreferences === (chrome === "linux");
		if (chrome === "darwin" && host.managed) {
			// Exercise the old URL too. The native smoke log records whether WebKit
			// forwarded its fragment. It must never create a second overlay.
			const id = `argon-overlay-${crypto.randomUUID()}`;
			const legacy = window.open(`about:blank#${id}`, id, "popup");
			if (legacy) {
				legacy.close();
				overlay = false;
				overlayProbe = { legacyPopupAccepted: true };
			}
		}
		await invoke("smoke_result", {
			result: {
				connected,
				edition: host.edition,
				managed: host.managed,
				managedBrowser,
				skydiveOffer,
				skydiveLauncher: !!launcher,
				skydivePanel: !!document.querySelector("[data-skydive-panel]"),
				skydivePointer: !!host.skydivePointer,
				screenCapture: typeof navigator.mediaDevices?.getDisplayMedia === "function",
				mediaLoopback:
					__ARGONIUM_EXPERIMENTAL__ && host.managed && chrome === "darwin"
						? await smokeMedia().catch((e) => String(e))
						: undefined,
				chrome,
				controls,
				saveDialog,
				browser,
				overlay,
				overlayProbe: overlay ? undefined : overlayProbe,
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
