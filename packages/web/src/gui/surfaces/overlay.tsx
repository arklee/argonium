import type { OverlayApi } from "@argonium/gui-sdk";
import { createContext, useContext, useEffect, useMemo, useRef, useState } from "react";
import { RenderBoundary } from "@/components/RenderBoundary";
import { useSlot } from "@/slots/hooks";
import type { SlotEntry, SlotLabel } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { GuiError } from "../runtime/lifecycle";
import { useHiddenOverlays, useOverlaysSuspended } from "./hidden";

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
const MARGIN = 16;
/** Pointer travel before a press on a drag handle becomes a drag instead of a click. */
export const DRAG_SLOP = 4;
const storageKey = "argon.overlays";

/** Anchor: the frame's bottom centre, as fractions of the viewport, so it survives window resizes. */
type Anchor = { x: number; y: number };

function readAnchors(): Record<string, Anchor> {
	try {
		const value = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
		if (!value || typeof value !== "object" || Array.isArray(value)) return {};
		const out: Record<string, Anchor> = {};
		for (const [id, a] of Object.entries(value as Record<string, unknown>)) {
			const anchor = a as Partial<Anchor> | null;
			if (anchor && Number.isFinite(anchor.x) && Number.isFinite(anchor.y))
				out[id] = { x: anchor.x as number, y: anchor.y as number };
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

/** Keep the whole frame visible: the bottom centre is clamped by half the width and the full height. */
function place(anchor: Anchor, size: { width: number; height: number }, viewport: { width: number; height: number }) {
	const half = size.width / 2;
	const cx = Math.min(
		Math.max(anchor.x * viewport.width, half + MARGIN),
		Math.max(half + MARGIN, viewport.width - half - MARGIN),
	);
	const bottom = Math.min(
		Math.max(anchor.y * viewport.height, size.height + MARGIN),
		Math.max(size.height + MARGIN, viewport.height - MARGIN),
	);
	return { left: cx - half, top: bottom - size.height };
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

function OverlayFrame({ entry }: { entry: SlotEntry<"overlay.window"> }) {
	const viewport = useViewport();
	const [size, setSize] = useState(() => clampSize(entry.size));
	const [anchor, setAnchor] = useState<Anchor>(
		() =>
			readAnchors()[entry.id] ?? {
				x: (viewport.width - MARGIN * 2 - entry.size.width / 2) / viewport.width,
				y: (viewport.height - 120) / viewport.height,
			},
	);
	const frame = useRef<HTMLDivElement>(null);
	const drag = useRef<{ x: number; y: number; anchor: Anchor; moved: boolean; pointer: number } | undefined>(undefined);

	const api = useMemo<OverlayApi>(
		() =>
			Object.freeze({
				kind: "window" as const,
				window,
				document,
				resize: (next: { width: number; height: number }) => {
					if (!next || !Number.isFinite(next.width) || !Number.isFinite(next.height)) throw new GuiError("invalid");
					setSize((prev) => {
						const value = clampSize(next);
						return value.width === prev.width && value.height === prev.height ? prev : value;
					});
				},
				openSession: openListedSession,
			}),
		[],
	);

	const info = useMemo<OverlayEntryInfo>(
		() => ({ id: entry.id, kind: "window", title: entry.title }),
		[entry.id, entry.title],
	);
	const pos = place(anchor, size, viewport);

	const onPointerDown = (event: React.PointerEvent) => {
		if (event.button !== 0 || !(event.target as Element).closest?.("[data-overlay-drag]")) return;
		drag.current = { x: event.clientX, y: event.clientY, anchor, moved: false, pointer: event.pointerId };
	};
	const onPointerMove = (event: React.PointerEvent) => {
		const d = drag.current;
		if (!d || d.pointer !== event.pointerId) return;
		const dx = event.clientX - d.x;
		const dy = event.clientY - d.y;
		if (!d.moved) {
			if (Math.hypot(dx, dy) < DRAG_SLOP) return;
			d.moved = true;
			frame.current?.setPointerCapture(event.pointerId);
			frame.current?.setAttribute("data-dragging", "");
		}
		setAnchor({ x: d.anchor.x + dx / viewport.width, y: d.anchor.y + dy / viewport.height });
	};
	const endDrag = (event: React.PointerEvent) => {
		const d = drag.current;
		if (!d || d.pointer !== event.pointerId) return;
		drag.current = undefined;
		if (!d.moved) return;
		frame.current?.removeAttribute("data-dragging");
		// Store where it was actually placed, so a drag past the edge does not leave the anchor off-screen.
		const placed = place(
			{
				x: d.anchor.x + (event.clientX - d.x) / viewport.width,
				y: d.anchor.y + (event.clientY - d.y) / viewport.height,
			},
			size,
			viewport,
		);
		const next = {
			x: (placed.left + size.width / 2) / viewport.width,
			y: (placed.top + size.height) / viewport.height,
		};
		setAnchor(next);
		saveAnchor(entry.id, next);
		swallowClick(window);
	};

	const Component = entry.component;
	return (
		<div
			ref={frame}
			data-overlay={entry.id}
			className="pointer-events-auto absolute select-none"
			style={{ left: pos.left, top: pos.top, width: size.width, height: size.height }}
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
