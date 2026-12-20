/**
 * Font preferences: interface/conversation text and code each have a family and a size. Per-browser
 * like the UI language (decisions D12): saved in localStorage and applied as CSS variables
 * (--ui-font, --content-font, --code-font and their -size twins, see index.css).
 */

export type FontRole = "text" | "code";
export type TextDensity = "compact" | "standard" | "comfortable" | "spacious";

export const TEXT_DENSITIES: readonly TextDensity[] = ["compact", "standard", "comfortable", "spacious"];
/** All values in CSS pixels, including the actual conversation and composer size. */
export const TEXT_DENSITY_PRESETS = {
	compact: {
		ui: 12,
		text: 14,
		lineHeight: 21,
		paragraph: 8,
		code: 12,
		codeLineHeight: 17,
		processRowHeight: 24,
		gapProcess: 2,
		gapReply: 12,
		gapUser: 24,
		gapNotice: 16,
		gapMisc: 6,
		bubbleY: 7,
		bubbleX: 13,
	},
	standard: {
		ui: 13,
		text: 15,
		lineHeight: 25,
		paragraph: 12,
		code: 13,
		codeLineHeight: 20,
		processRowHeight: 28,
		gapProcess: 3,
		gapReply: 16,
		gapUser: 32,
		gapNotice: 20,
		gapMisc: 8,
		bubbleY: 10,
		bubbleX: 16,
	},
	comfortable: {
		ui: 13,
		text: 16,
		lineHeight: 27,
		paragraph: 13,
		code: 14,
		codeLineHeight: 22,
		processRowHeight: 30,
		gapProcess: 4,
		gapReply: 18,
		gapUser: 36,
		gapNotice: 24,
		gapMisc: 8,
		bubbleY: 10,
		bubbleX: 16,
	},
	spacious: {
		ui: 14,
		text: 17,
		lineHeight: 29,
		paragraph: 14,
		code: 15,
		codeLineHeight: 23,
		processRowHeight: 32,
		gapProcess: 5,
		gapReply: 22,
		gapUser: 40,
		gapNotice: 28,
		gapMisc: 10,
		bubbleY: 12,
		bubbleX: 18,
	},
} satisfies Record<TextDensity, Record<string, number>>;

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

export function systemFonts(platform: string): Record<FontRole, string> {
	const text = 'system-ui, "Geist Variable", sans-serif';
	if (/^mac/i.test(platform))
		return {
			text: `-apple-system, BlinkMacSystemFont, ${text}`,
			code: 'ui-monospace, "SF Mono", Menlo, monospace',
		};
	if (/^win/i.test(platform))
		return {
			text: `"Segoe UI Variable", "Segoe UI", ${text}`,
			code: '"Cascadia Mono", Consolas, ui-monospace, monospace',
		};
	// Let Linux desktops and fontconfig choose the user's preferred families.
	return { text, code: "ui-monospace, monospace" };
}

const platform =
	typeof navigator === "undefined"
		? ""
		: ((navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ??
			navigator.platform);
export const DEFAULT_FAMILY = systemFonts(platform);
const standard = TEXT_DENSITY_PRESETS.standard;
export const DEFAULT_SIZE: Record<FontRole, number> = { text: standard.text, code: standard.code };

/** Families offered in the settings list (any installed font can still be typed). */
export const FONT_SUGGESTIONS: Record<FontRole, string[]> = {
	text: [
		"Geist Variable",
		"Inter",
		"Noto Sans",
		"Noto Sans CJK SC",
		"PingFang SC",
		"Source Han Serif SC",
		"Georgia",
		"Microsoft YaHei",
	],
	code: [
		"SF Mono",
		"JetBrains Mono",
		"Fira Code",
		"Cascadia Mono",
		"Cascadia Code",
		"Noto Sans Mono",
		"Menlo",
		"Consolas",
	],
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
			if (typeof value?.size === "number" && !keepsOldDefault) {
				// Before v2 the conversation CSS added 1px to the stored text size.
				const offset = source === "text" && !("version" in stored) ? 1 : 0;
				prefs[role].size = clampFontSize(value.size + offset, DEFAULT_SIZE[role]);
			}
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

export function densityForFonts(prefs: FontPrefs): TextDensity | undefined {
	return TEXT_DENSITIES.find(
		(density) =>
			prefs.text.size === TEXT_DENSITY_PRESETS[density].text && prefs.code.size === TEXT_DENSITY_PRESETS[density].code,
	);
}

export function applyFonts(prefs: FontPrefs = getFonts()): void {
	if (typeof document === "undefined") return;
	const style = document.documentElement.style;
	const textFont = familyStack("text", prefs.text.family);
	const presets = Object.values(TEXT_DENSITY_PRESETS);
	const text = prefs.text.size;
	const code = prefs.code.size;
	const body = presets.find((p) => p.text === text);
	const layout =
		body ??
		(text <= 14
			? TEXT_DENSITY_PRESETS.compact
			: text === 15
				? TEXT_DENSITY_PRESETS.standard
				: text === 16
					? TEXT_DENSITY_PRESETS.comfortable
					: TEXT_DENSITY_PRESETS.spacious);
	const mono = presets.find((p) => p.code === code);
	style.setProperty("--ui-font", textFont);
	style.setProperty("--content-font", textFont);
	style.setProperty("--content-font-size", `${text}px`);
	style.setProperty("--ui-font-size", `${body?.ui ?? Math.max(MIN_FONT_SIZE, text - 3)}px`);
	// Unitless leading scales with smaller Markdown embedded in panels.
	style.setProperty(
		"--content-line-height",
		String(body ? body.lineHeight / text : standard.lineHeight / standard.text),
	);
	style.setProperty("--paragraph-gap", `${body?.paragraph ?? Math.round(text * 0.8)}px`);
	style.setProperty("--process-row-h", `${layout.processRowHeight}px`);
	style.setProperty("--row-gap-process", `${layout.gapProcess}px`);
	style.setProperty("--row-gap-reply", `${layout.gapReply}px`);
	style.setProperty("--row-gap-user", `${layout.gapUser}px`);
	style.setProperty("--row-gap-notice", `${layout.gapNotice}px`);
	style.setProperty("--row-gap-misc", `${layout.gapMisc}px`);
	style.setProperty("--bubble-py", `${layout.bubbleY}px`);
	style.setProperty("--bubble-px", `${layout.bubbleX}px`);
	style.setProperty("--code-font", familyStack("code", prefs.code.family));
	style.setProperty("--code-font-size", `${code}px`);
	style.setProperty("--code-line-height", `${mono?.codeLineHeight ?? Math.round(code * 1.55)}px`);
}

/** xterm draws its own cells rather than inheriting the surrounding CSS. */
export function readTerminalFont() {
	const style = getComputedStyle(document.documentElement);
	return {
		fontFamily: style.getPropertyValue("--code-font").trim() || "monospace",
		fontSize: Number.parseFloat(style.getPropertyValue("--code-font-size")) || DEFAULT_SIZE.code,
	};
}

function saveFonts(prefs: FontPrefs): FontPrefs {
	try {
		const isDefault = FONT_ROLES.every((r) => !prefs[r].family && prefs[r].size === DEFAULT_SIZE[r]);
		if (isDefault) localStorage.removeItem(storageKey);
		else localStorage.setItem(storageKey, JSON.stringify({ version: 2, ...prefs }));
		// The single text size it replaces no longer applies.
		localStorage.removeItem(legacyKey);
	} catch {
		// Not persisted; still applied for this page.
	}
	applyFonts(prefs);
	return prefs;
}

export function setFont(role: FontRole, pref: FontPref): FontPrefs {
	const prefs = getFonts();
	prefs[role] = { family: pref.family.trim(), size: clampFontSize(pref.size, DEFAULT_SIZE[role]) };
	return saveFonts(prefs);
}

export function setTextDensity(density: TextDensity): FontPrefs {
	const prefs = getFonts();
	const preset = TEXT_DENSITY_PRESETS[density];
	prefs.text = { ...prefs.text, size: preset.text };
	prefs.code = { ...prefs.code, size: preset.code };
	return saveFonts(prefs);
}
