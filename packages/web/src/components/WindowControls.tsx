import { Copy, Menu, Minus, Square, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { useDesktopWindow } from "@/lib/desktop-window";
import { cn } from "@/lib/utils";

export function WindowControls() {
	const { t } = useTranslation();
	const state = useDesktopWindow();
	const bridge = window.argonDesktop?.window;
	if (!bridge) return null;
	const windows = document.documentElement.dataset.windowChrome === "win32";
	const maximized = state?.maximized;
	const system = state?.systemTitleBar;
	const button = cn(
		"flex items-center justify-center text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
		"w-(--caption-width) [&_svg]:size-4",
		windows ? "h-12 [&_svg]:stroke-[1.5]" : "h-8 rounded-md",
	);
	return (
		<div
			data-system-title-bar={system || undefined}
			className={cn(
				"window-controls window-no-drag fixed z-40 flex items-center",
				windows ? "top-0 right-0" : "top-2 right-2 gap-0.5",
			)}
		>
			{bridge.showMenu && (
				<button type="button" className={cn(button, "w-9")} aria-label={t("window.menu")} onClick={bridge.showMenu}>
					<Menu />
				</button>
			)}
			{!system && (
				<>
					<button type="button" className={button} aria-label={t("window.minimize")} onClick={() => bridge.minimize()}>
						<Minus />
					</button>
					<button
						type="button"
						className={button}
						aria-label={maximized ? t("window.restore") : t("window.maximize")}
						onClick={() => bridge.toggleMaximize()}
					>
						{maximized ? <Copy className="-scale-x-100 !size-3.5" /> : <Square className="!size-3.5" />}
					</button>
					<button
						type="button"
						className={cn(button, "hover:bg-destructive hover:text-white")}
						aria-label={t("window.close")}
						onClick={() => bridge.close()}
					>
						<X />
					</button>
				</>
			)}
		</div>
	);
}
