import type { DesktopOverlaysBridge, DesktopOverlayWindow, DesktopWorkArea } from "@argonium/shared";
import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { RenderBoundary } from "@/components/RenderBoundary";
import { hostFeatures } from "@/lib/host-features";
import { useSlot } from "@/slots/hooks";
import type { SlotEntry } from "@/slots/registry";
import { toggleOverlaysSuspended, useHiddenOverlays, useOverlaysSuspended } from "./hidden";
import { OverlayFrame, readAnchors } from "./overlay";

/**
 * Desktop floating windows (D59). Each overlay is a same-origin `about:blank` popup that main dresses as a
 * transparent, frameless, always-on-top window; React renders into it through a portal, so it shares this
 * renderer's client, stores and plugins. The popup has no script or bridge of its own.
 */

export const DESKTOP_MAX_OPEN = 3;

export function desktopOverlays(): DesktopOverlaysBridge | undefined {
	return hostFeatures().overlays;
}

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
	if (!bridge) return null;
	return entries.map((entry) => (
		<RenderBoundary key={entry.id} fallback={() => null} onError={() => console.warn("[GUI] overlay failed", entry.id)}>
			<DesktopGate entry={entry} bridge={bridge} />
		</RenderBoundary>
	));
}

function DesktopGate(props: { entry: SlotEntry<"overlay.desktop">; bridge: DesktopOverlaysBridge }) {
	const enabled = props.entry.useEnabled?.() ?? true;
	return enabled ? <DesktopFrame {...props} /> : null;
}

/**
 * One popup per overlay id. Releasing only schedules the close, so a remount right after an unmount
 * (StrictMode, a quick toggle) gets the same window back instead of racing a same-named window.open
 * against a window that is still closing.
 */
interface Popup {
	view: DesktopOverlayWindow;
	root: HTMLElement;
	stop(): void;
	timer?: ReturnType<typeof setTimeout>;
}
const popups = new Map<string, Popup>();
const waiting = new Set<() => void>();
const RELEASE_MS = 250;

function acquire(id: string, bridge: DesktopOverlaysBridge): Popup | undefined {
	const existing = popups.get(id);
	if (existing) {
		if (!existing.view.popup.closed) {
			clearTimeout(existing.timer);
			existing.timer = undefined;
			return existing;
		}
		clearTimeout(existing.timer);
		existing.stop();
		popups.delete(id);
	}
	if (popups.size >= DESKTOP_MAX_OPEN) return;
	let view: DesktopOverlayWindow | undefined;
	let stop: (() => void) | undefined;
	try {
		view = bridge.open();
		if (!view) return;
		const doc = view.popup.document;
		const root = doc.createElement("div");
		root.id = "overlay-root";
		doc.body.append(root);
		stop = mirrorDocument(document, doc, true);
		const entry: Popup = { view, root, stop };
		view.popup.addEventListener("pagehide", () => {
			entry.stop();
			if (popups.get(id) === entry) popups.delete(id);
		});
		popups.set(id, entry);
		return entry;
	} catch {
		stop?.();
		void view?.close().catch(() => {});
		console.warn("[GUI] could not open overlay", id);
	}
}

function release(id: string, entry: Popup) {
	clearTimeout(entry.timer);
	entry.timer = setTimeout(() => {
		if (popups.get(id) !== entry) return;
		popups.delete(id);
		entry.stop();
		void entry.view
			.close()
			.catch(() => {})
			.finally(() => {
				for (const retry of waiting) retry();
			});
	}, RELEASE_MS);
}

function DesktopFrame({ entry, bridge }: { entry: SlotEntry<"overlay.desktop">; bridge: DesktopOverlaysBridge }) {
	const [target, setTarget] = useState<{ popup: Popup; area: DesktopWorkArea } | null>();
	const id = entry.id;
	const failed = target === null;
	const closed = useCallback(() => setTarget(null), []);

	useEffect(() => {
		if (failed) return;
		let held: Popup | undefined;
		let live = true;
		const open = () => {
			const popup = acquire(id, bridge);
			if (!popup) {
				if (popups.size >= DESKTOP_MAX_OPEN) waiting.add(open);
				else closed();
				return;
			}
			waiting.delete(open);
			held = popup;
			popup.view.popup.addEventListener("pagehide", closed);
			void bridge.workArea(readAnchors()[`desktop:${id}`]?.monitor).then(
				(area) => live && setTarget({ popup, area }),
				() => live && closed(),
			);
		};
		open();
		return () => {
			live = false;
			waiting.delete(open);
			if (!held) return;
			held.view.popup.removeEventListener("pagehide", closed);
			release(id, held);
		};
	}, [id, bridge, closed, failed]);

	useEffect(() => {
		if (!target || !entry.clickThrough) return;
		const { view } = target.popup;
		const doc = view.popup.document;
		let ignoring = false;
		const onMove = (event: PointerEvent) => {
			if (ignoring || event.buttons || (event.target as Element).closest?.(HIT)) return;
			const hits = [...doc.querySelectorAll(HIT)].map((element) => element.getBoundingClientRect().toJSON());
			if (!hits.length) return;
			ignoring = true;
			void view
				.passThrough(hits)
				.catch(() => {})
				.finally(() => {
					ignoring = false;
				});
		};
		doc.addEventListener("pointermove", onMove, true);
		return () => doc.removeEventListener("pointermove", onMove, true);
	}, [target, entry.clickThrough]);

	if (failed && entry.windowFallback)
		return (
			<div className="pointer-events-none fixed inset-0 z-40 overflow-hidden">
				<OverlayFrame entry={entry} />
			</div>
		);
	if (!target) return null;
	return createPortal(
		<OverlayFrame entry={entry} desktop={{ bridge, view: target.popup.view, area: target.area, closed }} />,
		target.popup.root,
	);
}
