import "./i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { watchWorkspaces } from "./gui/adapters/workspaces";
import { handleDesktopLink } from "./lib/external-links";
import { applyFonts } from "./lib/fonts";
import { initTheme } from "./lib/theme";
import { registerBuiltinSlots } from "./slots/builtin";
import "./index.css";

// Presentation-only hint from the desktop shell; grants no native capabilities.
const windowChrome = new URLSearchParams(window.location.search).get("windowChrome");
if (!window.argonDesktop && (windowChrome === "darwin" || windowChrome === "win32" || windowChrome === "linux"))
	document.documentElement.dataset.windowChrome = windowChrome;
if (window.argonDesktop?.openExternal) window.addEventListener("click", handleDesktopLink);
// macOS keeps its native overlay scrollbars; other platforms get the slim styled ones from index.css.
const platform =
	(navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform;
if (/mac/i.test(platform)) document.documentElement.dataset.platform = "mac";

const syncMotion = () => document.documentElement.toggleAttribute("data-motion-paused", document.hidden);
syncMotion();
document.addEventListener("visibilitychange", syncMotion);
import.meta.hot?.dispose(() => document.removeEventListener("visibilitychange", syncMotion));

applyFonts();
initTheme();
const stopWorkspaces = watchWorkspaces();
import.meta.hot?.dispose(stopWorkspaces);
registerBuiltinSlots();

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<App />
	</StrictMode>,
);
