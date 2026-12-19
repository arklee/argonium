import { toast } from "sonner";
import { t } from "@/i18n";
import { copyClipboardText } from "./clipboard";

export function webDestination(url: string): URL | undefined {
	try {
		const destination = new URL(url);
		if (destination.protocol === "https:" || destination.protocol === "http:") return destination;
	} catch {
		// Relative paths and invalid URLs have no external destination.
	}
}

// Run after React, so a login handler or a Markdown confirmation gets first refusal.
// WebKit may drop a popup before the native new-window callback ever sees its URL.
export function handleDesktopLink(event: MouseEvent) {
	if (event.defaultPrevented || event.button !== 0 || event.altKey) return;
	const link = event.composedPath().find((node): node is HTMLAnchorElement => node instanceof HTMLAnchorElement);
	if (!link || link.hasAttribute("download") || !link.href) return;
	if (link.target !== "_blank" && !event.ctrlKey && !event.metaKey && !event.shiftKey) return;
	if (!webDestination(link.href)) return;
	event.preventDefault();
	void openWebLink(link.href);
}

// Use the final URL directly. A WebView can reject an empty popup before a caller sets its location.
export async function openWebLink(url: string, purpose?: "sign-in") {
	if (!webDestination(url)) return;
	try {
		const open = window.argonDesktop?.openExternal;
		if (open) await open(url);
		else window.open(url, "_blank", "noopener,noreferrer");
	} catch {
		// OS errors can contain the complete URL, including one-time credentials.
		toast.error(t("common.browserFailed"), {
			action: {
				label: purpose === "sign-in" ? t("common.copySignInLink") : t("markdown.copyLink"),
				onClick: () => void copyClipboardText(url),
			},
		});
	}
}
