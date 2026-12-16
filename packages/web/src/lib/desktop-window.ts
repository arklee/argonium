import type { DesktopWindowBridge, DesktopWindowState } from "@argonium/shared";
import { useEffect, useState } from "react";

/** Linux window chrome bridge (decisions D40); absent elsewhere and in plain browsers. */
export function desktopWindowBridge(): DesktopWindowBridge | undefined {
	return window.argonDesktop?.window;
}

/** Live window state from the desktop shell, or undefined when the bridge is absent or still loading. */
export function useDesktopWindow(): DesktopWindowState | undefined {
	const [state, setState] = useState<DesktopWindowState>();
	useEffect(() => {
		const bridge = desktopWindowBridge();
		if (!bridge) return;
		let live = true;
		void bridge.get().then(
			(next) => live && setState(next),
			() => {},
		);
		const off = bridge.onState((next) => live && setState(next));
		return () => {
			live = false;
			off();
		};
	}, []);
	return state;
}
