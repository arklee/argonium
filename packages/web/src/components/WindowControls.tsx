import { Copy, Minus, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { desktopWindowBridge, useDesktopWindow } from "@/lib/desktop-window";
import { cn } from "@/lib/utils";

/**
 * Minimize / maximize / close for the frameless Linux window (decisions D40). Only shown when the
 * shell passed `windowChrome=linux`, i.e. the user turned the system title bar off.
 */
export function WindowControls() {
	const { t } = useTranslation();
	const state = useDesktopWindow();
	const bridge = desktopWindowBridge();
	if (!bridge || document.documentElement.dataset.windowChrome !== "linux") return null;
	const button =
		"flex h-8 w-10 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-4";
	return (
		<div className="window-controls window-no-drag fixed top-2 right-2 z-40 flex items-center gap-0.5">
			<button type="button" className={button} aria-label={t("window.minimize")} onClick={() => bridge.minimize()}>
				<Minus />
			</button>
			<button
				type="button"
				className={button}
				aria-label={state?.maximized ? t("window.restore") : t("window.maximize")}
				onClick={() => bridge.toggleMaximize()}
			>
				{state?.maximized ? <Copy className="-scale-x-100 !size-3.5" /> : <Square className="!size-3.5" />}
			</button>
			<button
				type="button"
				className={cn(button, "hover:bg-destructive hover:text-white")}
				aria-label={t("window.close")}
				onClick={() => bridge.close()}
			>
				<X />
			</button>
		</div>
	);
}
