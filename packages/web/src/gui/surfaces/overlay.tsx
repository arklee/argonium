import type { OverlayApi } from "@argonium/gui-sdk";
import type { DesktopOverlaysBridge, DesktopOverlayWindow, DesktopWorkArea } from "@argonium/shared";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { RenderBoundary } from "@/components/RenderBoundary";
import { useSlot } from "@/slots/hooks";
import type { SlotEntry, SlotLabel } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { GuiError } from "../runtime/lifecycle";
import { useHiddenOverlays, useOverlaysSuspended } from "./hidden";
import { type Anchor, drop, MARGIN, place, type Size } from "./placement";

/** Window overlays (D59): a layer above the chat and below dialogs; the host owns position and dragging. */

export const OverlayContext = createContext<OverlayApi | undefined>(undefined);
/** Host-only facts about the overlay a component renders in (for reminder channels). */
export interface OverlayEntryInfo {
	id: string;
	kind: "window" | "desktop";
	title: SlotLabel;
}
export const OverlayEntryContext = createContext<OverlayEntryInfo | undefined>(undefined);

export function useOverlay(): OverlayApi {
	const api = useContext(OverlayContext);
	if (!api) throw new GuiError("invalid", "useOverlay() is only available inside an overlay");
	return api;
}

export const MAX = { width: 480, height: 560 };
const MIN = 24;
/** Pointer travel before a press on a drag handle becomes a drag instead of a click. */
export const DRAG_SLOP = 4;
const storageKey = "argon.overlays";

export function readAnchors(): Record<string, Anchor> {
	try {
		const value = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
		if (!value || typeof value !== "object" || Array.isArray(value)) return {};
		const out: Record<string, Anchor> = {};
		for (const [id, a] of Object.entries(value as Record<string, unknown>)) {
			const anchor = a as Partial<Anchor> | null;
			if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y))
				out[id] = {
					x: anchor.x as number,
					y: anchor.y as number,
					dock: anchor.dock === "left" || anchor.dock === "right" ? anchor.dock : undefined,
					monitor: typeof anchor.monitor === "string" ? anchor.monitor : undefined,
				};
		}
		return out;
	} catch {
		return {};
	}
}

function saveAnchor(id: string, anchor: Anchor) {
	try {
		localStorage.setItem(storageKey, JSON.stringify({ ...readAnchors(), [id]: anchor }));
	} catch {
		/* Session only. */
	}
}

export const clampSize = (size: { width: number; height: number }) => ({
	width: Math.round(Math.min(MAX.width, Math.max(MIN, size.width))),
	height: Math.round(Math.min(MAX.height, Math.max(MIN, size.height))),
});

function useViewport() {
	const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
	useEffect(() => {
		const update = () => setSize({ width: window.innerWidth, height: window.innerHeight });
		window.addEventListener("resize", update);
		return () => window.removeEventListener("resize", update);
	}, []);
	return size;
}

/** A drag must not also count as a click on whatever was pressed. */
export function swallowClick(target: Window) {
	const swallow = (e: MouseEvent) => {
		e.stopPropagation();
		e.preventDefault();
	};
	target.addEventListener("click", swallow, { capture: true, once: true });
	setTimeout(() => target.removeEventListener("click", swallow, { capture: true }), 0);
}

/** Open the session in the main window, if it is still listed in the current environment. */
export function openListedSession(sessionId: string) {
	const app = useApp.getState();
	const summary = app.sessions.find((s) => s.sessionId === sessionId);
	if (summary) void app.openSession(summary);
}

export function OverlayHost() {
	const hidden = useHiddenOverlays();
	const suspended = useOverlaysSuspended();
	const entries = useSlot("overlay.window", "global").filter((entry) => !hidden.has(entry.id));
	if (suspended || !entries.length) return null;
	return (
		<div className="pointer-events-none fixed inset-0 z-40 overflow-hidden">
			{entries.map((entry) => (
				<RenderBoundary
					key={entry.id}
					fallback={() => null}
					onError={() => console.warn("[GUI] overlay failed", entry.id)}
				>
					<OverlayGate entry={entry} />
				</RenderBoundary>
			))}
		</div>
	);
}

function OverlayGate({ entry }: { entry: SlotEntry<"overlay.window"> }) {
	// The plugin's hook, called unconditionally in its own component.
	const enabled = entry.useEnabled?.() ?? true;
	return enabled ? <OverlayFrame entry={entry} /> : null;
}

interface DesktopTarget {
	bridge: DesktopOverlaysBridge;
	view: DesktopOverlayWindow;
	area: DesktopWorkArea;
	closed(): void;
}

export function OverlayFrame({ entry, desktop }: { entry: SlotEntry<"overlay.window">; desktop?: DesktopTarget }) {
	const windowSize = useViewport();
	const [area, setArea] = useState(desktop?.area);
	const viewport = area ?? windowSize;
	const win = desktop?.view.popup ?? window;
	const kind = desktop ? "desktop" : "window";
	const key = desktop ? `desktop:${entry.id}` : entry.id;
	const [{ size, handle }, setSize] = useState<{ size: Size; handle?: Size }>(() => ({ size: clampSize(entry.size) }));
	const [anchor, setAnchor] = useState<Anchor>(
		() =>
			readAnchors()[key] ?? {
				x: (viewport.width - MARGIN * 2 - entry.size.width / 2) / viewport.width,
				y: (viewport.height - 120) / viewport.height,
			},
	);
	const frame = useRef<HTMLDivElement>(null);
	const drag = useRef<
		| {
				x: number;
				y: number;
				offsetX: number;
				offsetY: number;
				base: Size;
				moved: boolean;
				pointer: number;
				pending?: boolean;
				dock?: Anchor["dock"];
		  }
		| undefined
	>(undefined);
	const pos = place(anchor, viewport, size, handle);
	const { left, top, width, height } = pos;
	const { center, below, space, dock } = pos.placement;
	const resize = useCallback((next: Size, base?: Size) => {
		if (
			!next ||
			!Number.isFinite(next.width) ||
			!Number.isFinite(next.height) ||
			(base && (!Number.isFinite(base.width) || !Number.isFinite(base.height)))
		)
			throw new GuiError("invalid");
		setSize((prev) => {
			const size = clampSize(next);
			const handle = base && clampSize(base);
			return size.width === prev.size.width &&
				size.height === prev.size.height &&
				handle?.width === prev.handle?.width &&
				handle?.height === prev.handle?.height
				? prev
				: { size, handle };
		});
	}, []);
	const bridge = desktop?.bridge;
	const view = desktop?.view;
	const closed = desktop?.closed;
	const monitor = area?.monitor;
	useLayoutEffect(() => {
		if (view && monitor) {
			void view.setBounds(monitor, { x: left, y: top, width, height }).catch(() => {
				console.warn("[GUI] could not position overlay");
				closed?.();
			});
		}
	}, [view, monitor, left, top, width, height, closed]);

	const api = useMemo<OverlayApi>(
		() =>
			Object.freeze({
				kind,
				window: win,
				document: win.document,
				resize,
				placement: { center, below, space, dock },
				showMain: bridge?.showMain,
				openSession(id: string) {
					bridge?.showMain();
					openListedSession(id);
				},
			}),
		[kind, win, resize, center, below, space, dock, bridge],
	);

	const info = useMemo<OverlayEntryInfo>(
		() => ({ id: entry.id, kind, title: entry.title }),
		[entry.id, entry.title, kind],
	);

	const sequence = useRef(0);
	const onPointerDown = (event: React.PointerEvent) => {
		const button = (event.target as Element).closest?.("[data-overlay-drag]");
		if (event.button !== 0 || !button) return;
		sequence.current++;
		drag.current = {
			x: event.clientX,
			y: event.clientY,
			moved: false,
			pointer: event.pointerId,
			base: handle ?? size,
			dock,
			offsetX: (desktop ? 0 : left) + center - event.clientX,
			offsetY: (desktop ? 0 : top) + (below && handle ? handle.height : height) - event.clientY,
		};
		button.setPointerCapture(event.pointerId);
	};
	const move = (event: React.PointerEvent, commit: boolean) => {
		const d = drag.current;
		if (!d || (d.pending && !commit)) return;
		const request = ++sequence.current;
		const apply = (x: number, y: number, screen?: DesktopWorkArea) => {
			if (sequence.current !== request) return;
			if (screen) setArea(screen);
			const region = screen ?? viewport;
			const cx = x + d.offsetX;
			const bottom = y + d.offsetY;
			// A tab can slide along the edge without repeatedly expanding and tucking.
			const next = drop(cx, bottom, region, d.base, !!handle);
			if (!commit && next.dock !== d.dock) next.dock = undefined;
			setAnchor(next);
			if (commit) saveAnchor(key, { ...next, monitor: screen?.monitor });
		};
		if (!bridge) apply(event.clientX, event.clientY);
		else {
			d.pending = true;
			void bridge
				.workArea(monitor, true)
				.then((screen) => apply(screen.cursorX, screen.cursorY, screen))
				.catch(() => console.warn("[GUI] could not locate overlay"))
				.finally(() => {
					d.pending = false;
				});
		}
	};
	const onPointerMove = (event: React.PointerEvent) => {
		const d = drag.current;
		if (!d || d.pointer !== event.pointerId) return;
		const dx = event.clientX - d.x;
		const dy = event.clientY - d.y;
		if (!d.moved) {
			if (Math.hypot(dx, dy) < DRAG_SLOP) return;
			d.moved = true;
			frame.current?.setAttribute("data-dragging", "");
		}
		move(event, false);
	};
	const endDrag = (event: React.PointerEvent) => {
		const d = drag.current;
		if (!d || d.pointer !== event.pointerId) return;
		if (d.moved) {
			frame.current?.removeAttribute("data-dragging");
			move(event, true);
			swallowClick(win);
		}
		drag.current = undefined;
	};

	const Component = entry.component;
	return (
		<div
			ref={frame}
			data-overlay={entry.id}
			className="absolute select-none"
			style={{
				left: desktop ? 0 : left,
				top: desktop ? 0 : top,
				width,
				height,
				pointerEvents: handle ? "none" : "auto",
			}}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={endDrag}
			onPointerCancel={endDrag}
		>
			<OverlayEntryContext.Provider value={info}>
				<OverlayContext.Provider value={api}>
					<Component />
				</OverlayContext.Provider>
			</OverlayEntryContext.Provider>
		</div>
	);
}
