import { create } from "zustand";

export interface Preferences {
	enabled: boolean;
	channel: string | null;
	channelMode: "first" | "both";
	timing: "background" | "unviewed" | "always";
	preview: "hidden" | "name" | "full";
	completed: boolean;
	input: boolean;
	error: boolean;
	extension: boolean;
	sound: boolean;
}

const storageKey = "argon.systemNotifications";
export function parsePreferences(raw: string | null, desktop: boolean): Preferences {
	const prefs: Preferences = {
		enabled: desktop,
		channel: "pet",
		channelMode: "first",
		timing: "background",
		preview: "name",
		completed: true,
		input: true,
		error: true,
		extension: true,
		sound: true,
	};
	try {
		const v = JSON.parse(raw ?? "null");
		if (!v || typeof v !== "object") return prefs;
		for (const key of ["enabled", "completed", "input", "error", "extension", "sound"] as const) {
			if (typeof v[key] === "boolean") prefs[key] = v[key];
		}
		if (v.channel === null || (typeof v.channel === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/.test(v.channel)))
			prefs.channel = v.channel;
		if (v.channelMode === "both") prefs.channelMode = v.channelMode;
		if (v.timing === "always" || v.timing === "unviewed") prefs.timing = v.timing;
		if (v.preview === "full" || v.preview === "hidden") prefs.preview = v.preview;
	} catch {
		/* Invalid stored preferences. */
	}
	return prefs;
}
const desktop = typeof window !== "undefined" && !!window.argonDesktop?.notifications;
export const useNotificationPreferences = create<Preferences>(() => {
	try {
		return parsePreferences(localStorage.getItem(storageKey), desktop);
	} catch {
		return parsePreferences(null, desktop);
	}
});
export function updateNotifications(change: Partial<Preferences>) {
	useNotificationPreferences.setState(change);
	try {
		localStorage.setItem(storageKey, JSON.stringify(useNotificationPreferences.getState()));
	} catch {
		/* Session only. */
	}
}
if (typeof window !== "undefined")
	window.addEventListener("storage", (event) => {
		if (event.key === storageKey || event.key === null)
			useNotificationPreferences.setState(parsePreferences(event.newValue, desktop));
	});
