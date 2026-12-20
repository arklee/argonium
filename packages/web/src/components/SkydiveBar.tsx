import type { DesktopOverlaysBridge, DesktopOverlayWindow } from "@argonium/shared";
import { AppWindow, Eraser, Mic, Square } from "lucide-react";
import { type CSSProperties, useEffect, useState } from "react";
import { createPortal } from "react-dom";

const button: CSSProperties = {
	display: "inline-flex",
	alignItems: "center",
	justifyContent: "center",
	gap: 6,
	height: 30,
	padding: "0 9px",
	border: 0,
	borderRadius: 8,
	background: "color-mix(in srgb, currentColor 8%, transparent)",
	color: "inherit",
	font: "inherit",
	cursor: "pointer",
};

export function SkydiveBar({
	bridge,
	stop,
	clear,
	canClear,
	extend,
	remaining,
	disableMic,
	micAction,
	captions,
}: {
	bridge: DesktopOverlaysBridge;
	stop: () => void;
	clear: () => void;
	canClear: boolean;
	extend?: () => void;
	remaining?: number;
	disableMic?: () => void;
	micAction: string;
	captions: { stop: string; clear: string; restore: string; sharing: string; extend: string };
}) {
	const [target, setTarget] = useState<HTMLElement>();
	const [since] = useState(Date.now);
	const [seconds, setSeconds] = useState(0);

	useEffect(() => {
		let disposed = false;
		let view: DesktopOverlayWindow | undefined;
		function release() {
			if (disposed) return;
			disposed = true;
			if (!view) return;
			view.popup.removeEventListener("pagehide", release);
			setTarget(undefined);
			void view.close().catch(() => {});
		}
		async function open() {
			// Await before allocating a scarce native window: StrictMode may already have cleaned up.
			const area = await bridge.workArea();
			if (disposed) return;
			view = bridge.open();
			if (!view) return;
			view.popup.addEventListener("pagehide", release);
			// Keep the blank document independent of the main modal's inert/pointer-event styles.
			const body = view.popup.document.body;
			body.style.cssText = "margin:0;overflow:hidden;color-scheme:light dark";
			const width = Math.min(466, area.width);
			await view.setBounds(area.monitor, { x: (area.width - width) / 2, y: 10, width, height: 46 });
			if (!disposed) setTarget(body);
		}
		void open().catch(release);
		return release;
	}, [bridge]);

	useEffect(() => {
		if (!target) return;
		const tick = () => setSeconds(Math.max(0, Math.floor((Date.now() - since) / 1000)));
		tick();
		const timer = setInterval(tick, 1000);
		return () => clearInterval(timer);
	}, [since, target]);

	if (!target) return null;
	return createPortal(
		<div
			role="toolbar"
			aria-label={captions.sharing}
			onMouseDown={(event) => event.preventDefault()}
			style={{
				display: "flex",
				alignItems: "center",
				gap: 6,
				height: "100vh",
				boxSizing: "border-box",
				padding: "0 7px 0 13px",
				borderRadius: 14,
				border: "1px solid color-mix(in srgb, CanvasText 18%, transparent)",
				background: "Canvas",
				color: "CanvasText",
				font: "600 12px system-ui, sans-serif",
				whiteSpace: "nowrap",
				userSelect: "none",
				pointerEvents: "auto",
			}}
		>
			<span style={{ flex: "0 0 8px", height: 8, borderRadius: "50%", background: "#f04455" }} />
			<span title={captions.sharing} style={{ overflow: "hidden", textOverflow: "ellipsis" }}>
				{captions.sharing}
			</span>
			<span style={{ marginRight: "auto", fontVariantNumeric: "tabular-nums", opacity: 0.75 }}>
				{String(Math.floor(seconds / 60)).padStart(2, "0")}:{String(seconds % 60).padStart(2, "0")}
			</span>
			{remaining !== undefined && remaining <= 60 && extend && (
				<button
					type="button"
					title={captions.extend}
					aria-label={captions.extend}
					style={{ ...button, color: "#d87e18" }}
					onClick={extend}
				>
					{remaining}s · +5 min
				</button>
			)}
			{disableMic && (
				<button
					type="button"
					aria-label={micAction}
					title={micAction}
					style={{ ...button, color: "#e53b51" }}
					onClick={disableMic}
				>
					<Mic size={16} />
				</button>
			)}
			<button
				type="button"
				title={captions.restore}
				aria-label={captions.restore}
				style={button}
				onClick={() => bridge.showMain()}
			>
				<AppWindow size={16} />
			</button>
			<button
				type="button"
				title={captions.clear}
				aria-label={captions.clear}
				disabled={!canClear}
				style={canClear ? button : { ...button, opacity: 0.35, cursor: "default" }}
				onClick={clear}
			>
				<Eraser size={16} />
			</button>
			<button type="button" style={{ ...button, background: "#c92238", color: "white" }} onClick={stop}>
				<Square size={10} fill="currentColor" />
				{captions.stop}
			</button>
		</div>,
		target,
	);
}
