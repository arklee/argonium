/**
 * Font preferences: interface/conversation text and code each have a family and a size. Per-browser
 * like the UI language (decisions D12): saved in localStorage and applied as CSS variables
 * (--ui-font, --content-font, --code-font and their -size twins, see index.css).
 */

export type FontRole = "text" | "code";

export interface FontPref {
	/** CSS font-family list; empty means the default stack. */
	family: string;
	/** px, integer. */
	size: number;
}

export type FontPrefs = Record<FontRole, FontPref>;

export const FONT_ROLES: readonly FontRole[] = ["text", "code"];
export const MIN_FONT_SIZE = 10;
export const MAX_FONT_SIZE = 24;

const SANS =
	'-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Helvetica Neue", Helvetica, Arial, sans-serif';
const MONO =
	'ui-monospace, "SF Mono", "JetBrains Mono", "Fira Code", Menlo, Consolas, "Liberation Mono", "PingFang SC", "Microsoft YaHei", monospace';

export const DEFAULT_FAMILY: Record<FontRole, string> = { text: SANS, code: MONO };
export const DEFAULT_SIZE: Record<FontRole, number> = { text: 14, code: 13 };

/** Families offered in the settings list (any installed font can still be typed). */
export const FONT_SUGGESTIONS: Record<FontRole, string[]> = {
	text: ["Geist Variable", "Inter", "PingFang SC", "Source Han Serif SC", "Georgia", "Microsoft YaHei"],
	code: ["SF Mono", "JetBrains Mono", "Fira Code", "Cascadia Code", "Menlo", "Consolas"],
};

const storageKey = "argon.fonts";
const legacyKey = "argon.textSize";
/**
 * Default sizes of the earlier ui / content / code layout. That layout saved every role once any
 * one changed, so a stored size equal to its old default was never chosen: use the new default.
 */
const LEGACY_DEFAULT_SIZE = { ui: 13, content: 13, code: 12.5 } as const;

/** Round to integer px and clamp into the supported range. */
export function clampFontSize(value: number, fallback: number): number {
	if (!Number.isFinite(value)) return fallback;
	return Math.min(MAX_FONT_SIZE, Math.max(MIN_FONT_SIZE, Math.round(value)));
}

export function defaultFonts(): FontPrefs {
	return {
		text: { family: "", size: DEFAULT_SIZE.text },
		code: { family: "", size: DEFAULT_SIZE.code },
	};
}

export function getFonts(): FontPrefs {
	const prefs = defaultFonts();
	try {
		const raw = localStorage.getItem(storageKey);
		const stored = raw ? (JSON.parse(raw) as Partial<Record<FontRole | "ui" | "content", Partial<FontPref>>>) : {};
		const legacy = !stored.text && (stored.ui !== undefined || stored.content !== undefined);
		for (const role of FONT_ROLES) {
			const source = role === "code" ? "code" : legacy ? (stored.content ? "content" : "ui") : "text";
			const value = stored[source];
			if (typeof value?.family === "string") prefs[role].family = value.family.trim();
			const keepsOldDefault = legacy && value?.size === LEGACY_DEFAULT_SIZE[source as keyof typeof LEGACY_DEFAULT_SIZE];
			if (typeof value?.size === "number" && !keepsOldDefault)
				prefs[role].size = clampFontSize(value.size, DEFAULT_SIZE[role]);
		}
	} catch {
		// Unavailable storage or bad JSON: defaults.
	}
	return prefs;
}

/** A family as typed, quoted where needed, falling back to the default stack. */
export function familyStack(role: FontRole, family: string): string {
	const typed = family.trim();
	if (!typed) return DEFAULT_FAMILY[role];
	const names = typed
		.split(",")
		.map((name) => name.trim())
		.filter(Boolean)
		.map((name) => (/^["'].*["']$/.test(name) || /^[\w-]+$/.test(name) ? name : `"${name.replace(/"/g, "")}"`));
	return `${names.join(", ")}, ${DEFAULT_FAMILY[role]}`;
}

export function applyFonts(prefs: FontPrefs = getFonts()): void {
	const style = document.documentElement.style;
	const textFont = familyStack("text", prefs.text.family);
	style.setProperty("--ui-font", textFont);
	style.setProperty("--content-font", textFont);
	style.setProperty("--content-font-size", `${prefs.text.size}px`);
	style.setProperty("--ui-font-size", `${Math.max(MIN_FONT_SIZE, prefs.text.size - 1)}px`);
	style.setProperty("--code-font", familyStack("code", prefs.code.family));
	style.setProperty("--code-font-size", `${prefs.code.size}px`);
}

export function setFont(role: FontRole, pref: FontPref): FontPrefs {
	const prefs = getFonts();
	prefs[role] = { family: pref.family.trim(), size: clampFontSize(pref.size, DEFAULT_SIZE[role]) };
	try {
		const isDefault = FONT_ROLES.every((r) => !prefs[r].family && prefs[r].size === DEFAULT_SIZE[r]);
		if (isDefault) localStorage.removeItem(storageKey);
		else localStorage.setItem(storageKey, JSON.stringify(prefs));
		// The single text size it replaces no longer applies.
		localStorage.removeItem(legacyKey);
	} catch {
		// Not persisted; still applied for this page.
	}
	applyFonts(prefs);
	return prefs;
}
