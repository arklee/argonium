import type { Interaction, Notice } from "@argonium/shared";
import { t } from "@/i18n";
import type { Preferences } from "./preferences";

export type Category = "completed" | "input" | "error" | "extension";
export interface View {
	foreground: boolean;
	activeSessionId?: string;
}
export function shouldShow(prefs: Preferences, category: Category, sessionId: string | undefined, view: View) {
	if (!prefs.enabled || !prefs[category]) return false;
	if (!view.foreground || prefs.timing === "always") return true;
	return prefs.timing === "unviewed" && !!sessionId && sessionId !== view.activeSessionId;
}

function inputTitle(kind: Interaction["kind"]) {
	switch (kind) {
		case "ask":
			return t("systemNotifications.answer");
		case "tool_approval":
			return t("systemNotifications.tool");
		case "network_access":
			return t("systemNotifications.network");
		case "plan_approval":
			return t("systemNotifications.plan");
		case "oauth":
			return t("systemNotifications.login");
		default:
			return t("systemNotifications.input");
	}
}

export function presentation(notice: Notice, category: Category, prefs: Preferences, name?: string) {
	const content = notice.kind === "extension" && notice.op === "show" ? notice.content : undefined;
	const silent = !prefs.sound || content?.silent === true;
	if (prefs.preview === "hidden") return { title: t("systemNotifications.generic"), silent };
	const session = name?.replace(/\s+/g, " ").trim().slice(0, 120);
	if (prefs.preview === "full") {
		if (content) return { title: content.title, body: content.body, silent };
		if (notice.kind === "input_requested") return { title: inputTitle(notice.inputKind), body: session, silent };
	}
	return { title: t(`systemNotifications.${category}`), body: session, silent };
}
