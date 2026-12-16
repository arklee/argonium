import type { GuiHost, SessionScope, Text } from "@argonium/gui-sdk";

export function reportError(
	host: Pick<GuiHost, "notify">,
	t: Text,
	scope: Pick<SessionScope, "signal">,
	error: unknown,
	offline: "gui.errors.offline" | "notifications.connectToSend" = "gui.errors.offline",
) {
	if (scope.signal.aborted) return;
	const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
	switch (code) {
		case "stale":
			return;
		case "unknown_outcome":
			return host.notify("warning", t("extensionFrame.resultUnknown"));
		case "offline":
			return host.notify("error", t(offline));
		case "syncing":
		case "forbidden":
		case "unavailable":
			return host.notify("error", t(`gui.errors.${code}`));
		case "failed":
			if (typeof message === "string" && message.trim() && message !== code) return host.notify("error", message);
	}
	host.notify("error", t("chat.requestFailed"));
}
