import type { DesktopWindowState } from "@argonium/shared";
import { useEffect, useState } from "react";

/** Only show title-bar preferences when the host can change them. */
export function desktopWindowBridge() {
	const controls = window.argonDesktop?.window;
	if (controls?.setPreferences) return { setPreferences: controls.setPreferences };
}

/** Live window state from the desktop shell, or undefined when the bridge is absent or still loading. */
export function useDesktopWindow(): DesktopWindowState | undefined {
	const [state, setState] = useState<DesktopWindowState>();
	useEffect(() => {
		const bridge = window.argonDesktop?.window;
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
