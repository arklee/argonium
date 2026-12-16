import type { OverlayApi } from "@argonium/gui-sdk";
import type { DesktopOverlayCapabilities, DesktopOverlaysBridge } from "@argonium/shared";
import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { RenderBoundary } from "@/components/RenderBoundary";
import { useSlot } from "@/slots/hooks";
import type { SlotEntry } from "@/slots/registry";
import { GuiError } from "../runtime/lifecycle";
import { toggleOverlaysSuspended, useHiddenOverlays, useOverlaysSuspended } from "./hidden";
import {
	clampSize,
	DRAG_SLOP,
	OverlayContext,
	OverlayEntryContext,
	type OverlayEntryInfo,
	openListedSession,
	swallowClick,
} from "./overlay";

/**
 * Desktop floating windows (D59). Each overlay is a same-origin `about:blank` popup that main dresses as a
 * transparent, frameless, always-on-top window; React renders into it through a portal, so it shares this
 * renderer's client, stores and plugins. The popup has no script or bridge of its own.
 */

export const DESKTOP_MAX_OPEN = 3;

export function desktopOverlays(): DesktopOverlaysBridge | undefined {
	return typeof window === "undefined" ? undefined : window.argonDesktop?.overlays;
}

let capabilities: Promise<DesktopOverlayCapabilities> | undefined;

/** Elements a click-through window still reacts to. */
const HIT = "[data-overlay-hit],[data-overlay-drag]";

/**
 * Copy the page's stylesheets, theme class and color scheme into the popup and keep them in step (Vite HMR,
 * lazily loaded chunks, theme switches). Returns a function that stops mirroring.
 */
export function mirrorDocument(source: Document, target: Document, transparent: boolean): () => void {
	const copies: Node[] = [];
	const syncHead = () => {
		for (const node of copies.splice(0)) node.parentNode?.removeChild(node);
		for (const node of source.head.querySelectorAll('style, link[rel="stylesheet"]')) {
			const copy = target.importNode(node, true) as HTMLElement;
			// Resolve relative to the page, not to about:blank.
			if (copy instanceof target.defaultView!.HTMLLinkElement && node instanceof HTMLLinkElement) copy.href = node.href;
			target.head.append(copy);
			copies.push(copy);
		}
	};
	const syncRoot = () => {
		const from = source.documentElement;
		const to = target.documentElement;
		to.className = from.className;
		to.lang = from.lang;
		to.dir = from.dir;
		to.style.cssText = from.style.cssText;
		for (const [key, value] of Object.entries(from.dataset)) if (value !== undefined) to.dataset[key] = value;
	};
	target.title = source.title;
	const base = target.createElement("style");
	base.textContent = `html,body{margin:0;width:100%;height:100%;overflow:hidden;${transparent ? "background:transparent!important;" : ""}}
body{${transparent ? "" : "background:var(--background);"}user-select:none;-webkit-user-select:none}
#overlay-root{width:100%;height:100%}`;
	target.head.append(base);
	syncHead();
	syncRoot();
	let queued = false;
	const head = new MutationObserver(() => {
		if (queued) return;
		queued = true;
		queueMicrotask(() => {
			queued = false;
			syncHead();
		});
	});
	head.observe(source.head, { childList: true, subtree: true, characterData: true, attributes: true });
	const root = new MutationObserver(syncRoot);
	root.observe(source.documentElement, { attributes: true });
	return () => {
		head.disconnect();
		root.disconnect();
	};
}

export function DesktopOverlayHost() {
	const bridge = desktopOverlays();
	const hidden = useHiddenOverlays();
	const suspended = useOverlaysSuspended();
	const registered = useSlot("overlay.desktop", "global");
	const inWindow = useSlot("overlay.window", "global");
	const entries = suspended ? [] : registered.filter((entry) => !hidden.has(entry.id));
	// Tray entry "Show floating UI" (S3): present while anything is registered, checked while not suspended.
	const available = registered.length + inWindow.length > 0;
	useEffect(() => bridge?.setTrayState?.({ available, shown: !suspended }), [bridge, available, suspended]);
	useEffect(() => bridge?.onTrayToggle?.(toggleOverlaysSuspended), [bridge]);
	const [caps, setCaps] = useState<DesktopOverlayCapabilities>();
	useEffect(() => {
		if (!bridge || !entries.length || caps) return;
		capabilities ??= bridge.capabilities();
		let live = true;
		capabilities.then(
			(value) => live && setCaps(value),
			() => console.warn("[GUI] desktop overlays unavailable"),
		);
		return () => {
			live = false;
		};
	}, [bridge, entries.length, caps]);
	if (!bridge || !caps) return null;
	return entries.map((entry) => (
		<RenderBoundary key={entry.id} fallback={() => null} onError={() => console.warn("[GUI] overlay failed", entry.id)}>
			<DesktopGate entry={entry} bridge={bridge} caps={caps} />
		</RenderBoundary>
	));
}

function DesktopGate(props: {
	entry: SlotEntry<"overlay.desktop">;
	bridge: DesktopOverlaysBridge;
	caps: DesktopOverlayCapabilities;
}) {
	const enabled = props.entry.useEnabled?.() ?? true;
	return enabled ? <DesktopFrame {...props} /> : null;
}

/**
 * One popup per overlay id. Releasing only schedules the close, so a remount right after an unmount
 * (StrictMode, a quick toggle) gets the same window back instead of racing a same-named window.open
 * against a window that is still closing.
 */
interface Popup {
	popup: Window;
	root: HTMLElement;
	stop(): void;
	timer?: ReturnType<typeof setTimeout>;
}
const popups = new Map<string, Popup>();
const RELEASE_MS = 250;

function acquire(
	id: string,
	bridge: DesktopOverlaysBridge,
	caps: DesktopOverlayCapabilities,
	size: { width: number; height: number },
): Popup | undefined {
	const existing = popups.get(id);
	if (existing && !existing.popup.closed) {
		clearTimeout(existing.timer);
		existing.timer = undefined;
		return existing;
	}
	if (popups.size >= caps.maxOpen) return;
	const popup = window.open("about:blank", `argon-overlay:${id}`, "popup");
	if (!popup) {
		console.warn("[GUI] could not open overlay window", id);
		return undefined;
	}
	const doc = popup.document;
	const stopMirror = mirrorDocument(document, doc, caps.transparent);
	const root = doc.createElement("div");
	root.id = "overlay-root";
	doc.body.append(root);
	void bridge.place(id, clampSize(size)).catch(() => console.warn("[GUI] could not place overlay window", id));
	const entry: Popup = { popup, root, stop: stopMirror };
	popup.addEventListener("pagehide", () => {
		stopMirror();
		if (popups.get(id) === entry) popups.delete(id);
	});
	popups.set(id, entry);
	return entry;
}

function release(id: string, entry: Popup) {
	clearTimeout(entry.timer);
	entry.timer = setTimeout(() => {
		if (popups.get(id) !== entry) return;
		popups.delete(id);
		entry.stop();
		if (!entry.popup.closed) entry.popup.close();
	}, RELEASE_MS);
}

function DesktopFrame({
	entry,
	bridge,
	caps,
}: {
	entry: SlotEntry<"overlay.desktop">;
	bridge: DesktopOverlaysBridge;
	caps: DesktopOverlayCapabilities;
}) {
	const [target, setTarget] = useState<{ popup: Window; root: HTMLElement }>();
	const id = entry.id;

	// The initial size only matters when the window opens; later sizes go through resize().
	// biome-ignore lint/correctness/useExhaustiveDependencies: reopening on a size change would flicker.
	useEffect(() => {
		// Only enabled entries reach this point. A released popup still occupies a native
		// slot during the StrictMode grace period; retry only once main confirms a close.
		let held: Popup | undefined;
		let unsubscribe: (() => void) | undefined;
		const closed = () => setTarget(undefined);
		const open = () => {
			held = acquire(id, bridge, caps, entry.size);
			if (!held) return;
			unsubscribe?.();
			held.popup.addEventListener("pagehide", closed);
			setTarget({ popup: held.popup, root: held.root });
		};
		open();
		if (!held) unsubscribe = bridge.onVacancy?.(open);
		return () => {
			unsubscribe?.();
			if (!held) return;
			held.popup.removeEventListener("pagehide", closed);
			setTarget(undefined);
			release(id, held);
		};
	}, [id, bridge, caps]);

	const api = useMemo<OverlayApi | undefined>(
		() =>
			target &&
			Object.freeze({
				kind: "desktop" as const,
				window: target.popup,
				document: target.popup.document,
				resize(size: { width: number; height: number }) {
					if (!size || !Number.isFinite(size.width) || !Number.isFinite(size.height)) throw new GuiError("invalid");
					void bridge.resize(id, clampSize(size)).catch(() => {});
				},
				openSession(sessionId: string) {
					bridge.showMain();
					openListedSession(sessionId);
				},
				showMain: () => bridge.showMain(),
			}),
		[target, bridge, id],
	);

	// Dragging and click-through, on the popup's own document.
	useEffect(() => {
		if (!target) return;
		const { popup } = target;
		const doc = popup.document;
		const clickThrough = caps.clickThrough && entry.clickThrough;
		let ignoring = false;
		const setIgnore = (ignore: boolean) => {
			if (ignore === ignoring) return;
			ignoring = ignore;
			bridge.setIgnoreMouse(id, ignore);
		};
		let drag: { x: number; y: number; from: { x: number; y: number }; moved: boolean; pointer: number } | undefined;

		const onDown = (event: PointerEvent) => {
			if (event.button !== 0 || !(event.target as Element).closest?.("[data-overlay-drag]")) return;
			// Sample the actual frameless window after any snap, clamp or display change.
			drag = {
				x: event.screenX,
				y: event.screenY,
				from: { x: popup.screenX, y: popup.screenY },
				moved: false,
				pointer: event.pointerId,
			};
		};
		const onMove = (event: PointerEvent) => {
			if (drag && drag.pointer === event.pointerId) {
				const dx = event.screenX - drag.x;
				const dy = event.screenY - drag.y;
				if (!drag.moved) {
					if (Math.hypot(dx, dy) < DRAG_SLOP) return;
					drag.moved = true;
					(event.target as Element).setPointerCapture?.(event.pointerId);
				}
				bridge.moveTo(id, { x: Math.round(drag.from.x + dx), y: Math.round(drag.from.y + dy) });
				return;
			}
			if (!clickThrough) return;
			// Without any marked element the whole window stays interactive.
			const marked = doc.querySelector(HIT);
			setIgnore(!!marked && !(event.target as Element).closest?.(HIT));
		};
		const onUp = (event: PointerEvent) => {
			if (!drag || drag.pointer !== event.pointerId) return;
			const { moved } = drag;
			drag = undefined;
			if (!moved) return;
			bridge.commit(id);
			swallowClick(popup);
		};
		// Forwarded moves arrive as mousemove while the window ignores the mouse.
		const onMouseMove = (event: MouseEvent) => {
			if (drag || !clickThrough) return;
			const marked = doc.querySelector(HIT);
			setIgnore(!!marked && !(event.target as Element).closest?.(HIT));
		};
		const onLeave = () => {
			if (!drag && clickThrough && doc.querySelector(HIT)) setIgnore(true);
		};
		doc.addEventListener("pointerdown", onDown, true);
		doc.addEventListener("pointermove", onMove, true);
		doc.addEventListener("pointerup", onUp, true);
		doc.addEventListener("pointercancel", onUp, true);
		doc.addEventListener("mousemove", onMouseMove, true);
		doc.documentElement.addEventListener("mouseleave", onLeave);
		return () => {
			doc.removeEventListener("pointerdown", onDown, true);
			doc.removeEventListener("pointermove", onMove, true);
			doc.removeEventListener("pointerup", onUp, true);
			doc.removeEventListener("pointercancel", onUp, true);
			doc.removeEventListener("mousemove", onMouseMove, true);
			doc.documentElement.removeEventListener("mouseleave", onLeave);
		};
	}, [target, bridge, id, caps.clickThrough, entry.clickThrough]);

	const info = useMemo<OverlayEntryInfo>(
		() => ({ id: entry.id, kind: "desktop", title: entry.title }),
		[entry.id, entry.title],
	);
	if (!target || !api) return null;
	const Component = entry.component;
	return createPortal(
		<OverlayEntryContext.Provider value={info}>
			<OverlayContext.Provider value={api}>
				<Component />
			</OverlayContext.Provider>
		</OverlayEntryContext.Provider>,
		target.root,
	);
}
