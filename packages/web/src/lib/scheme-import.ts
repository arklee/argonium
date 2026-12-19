import {
	BUILTIN_SCHEMES,
	type ColorScheme,
	isBundledShikiTheme,
	isSafeCssColor,
	SCHEME_TOKEN_VARS,
	type SchemePolarity,
	type SchemeTerminal,
	type SchemeTokens,
} from "./color-schemes";
import { deriveSchemeTokens } from "./scheme-derive";

export type ImportSchemeError = "empty" | "format" | "json" | "polarity" | "tokens";
export type ImportSchemeResult = { ok: true; scheme: ColorScheme } | { ok: false; error: ImportSchemeError };

const BASE16_KEYS = [
	"base00",
	"base01",
	"base02",
	"base03",
	"base04",
	"base05",
	"base06",
	"base07",
	"base08",
	"base09",
	"base0A",
	"base0B",
	"base0C",
	"base0D",
	"base0E",
	"base0F",
] as const;

const BASE24_EXTRA_KEYS = ["base10", "base11", "base12", "base13", "base14", "base15", "base16", "base17"] as const;

type Base16Key = (typeof BASE16_KEYS)[number];
type Base24Key = Base16Key | (typeof BASE24_EXTRA_KEYS)[number];
type BasePalette = Record<Base16Key, string> & Partial<Record<(typeof BASE24_EXTRA_KEYS)[number], string>>;

interface Rgb {
	r: number;
	g: number;
	b: number;
}

function normalizeHex(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const cleaned = raw.trim().replace(/^#/, "");
	if (/^[\da-f]{6}$/i.test(cleaned)) return `#${cleaned.toLowerCase()}`;
	if (/^[\da-f]{3}$/i.test(cleaned)) {
		const [r, g, b] = cleaned.toLowerCase().split("");
		return `#${r}${r}${g}${g}${b}${b}`;
	}
	return undefined;
}

function parseHexRgb(hex: string): Rgb {
	const clean = hex.slice(1);
	return {
		r: Number.parseInt(clean.slice(0, 2), 16),
		g: Number.parseInt(clean.slice(2, 4), 16),
		b: Number.parseInt(clean.slice(4, 6), 16),
	};
}

function linearChannel(c: number): number {
	const srgb = c / 255;
	return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
	const { r, g, b } = parseHexRgb(hex);
	return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

function slugifyId(name: string, existing: Set<string>): string {
	const base =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-+|-+$/g, "") || "imported";
	let candidate = `custom:${base}`;
	let i = 2;
	while (existing.has(candidate)) {
		candidate = `custom:${base}-${i++}`;
	}
	return candidate;
}

function existingIdSet(extra?: Iterable<string>): Set<string> {
	const set = new Set(BUILTIN_SCHEMES.map((s) => s.id));
	if (extra) {
		for (const id of extra) set.add(id);
	}
	return set;
}

function parseYamlValue(raw: string): string {
	const trimmed = raw.trim();
	if (!trimmed) return "";
	const quote = trimmed[0];
	if (quote === '"' || quote === "'") {
		const end = trimmed.indexOf(quote, 1);
		return end >= 1 ? trimmed.slice(1, end) : trimmed.slice(1);
	}
	// Strip inline `# comment` preceded by whitespace while allowing `#rrggbb` literals.
	const withoutComment = trimmed.replace(/\s+#.*$/, "").trim();
	if (withoutComment.startsWith("#") && !/^#[\da-f]{3,8}$/i.test(withoutComment)) return "";
	return withoutComment;
}

/**
 * Minimal YAML reader covering classic flat Base16 (`scheme`, `base00`..`base0F`) and Tinted Theming
 * v0.11 (`name`, `variant`, `palette: { base00..base17 }`) without external YAML dependencies.
 */
function parseBaseYaml(input: string): Record<string, unknown> | undefined {
	const root: Record<string, unknown> = {};
	let currentSection: Record<string, unknown> | undefined;
	let sawKeyValue = false;

	for (const rawLine of input.split(/\r?\n/)) {
		if (!rawLine.trim() || /^\s*#/.test(rawLine)) continue;
		const indent = rawLine.length - rawLine.trimStart().length;
		const match = rawLine.match(/^\s*([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
		if (!match) continue;
		sawKeyValue = true;
		const key = match[1]!;
		const rest = match[2] ?? "";
		if (indent === 0) {
			const value = parseYamlValue(rest);
			if (!value && !rest.trim().replace(/\s+#.*$/, "")) {
				const child: Record<string, unknown> = {};
				root[key] = child;
				currentSection = child;
			} else {
				root[key] = value;
				currentSection = undefined;
			}
		} else if (currentSection) {
			currentSection[key] = parseYamlValue(rest);
		}
	}

	return sawKeyValue ? root : undefined;
}

function extractBasePalette(obj: Record<string, unknown>): BasePalette | undefined {
	const source =
		typeof obj.palette === "object" && obj.palette !== null ? (obj.palette as Record<string, unknown>) : obj;
	// Look up base keys case-insensitively (`base0a` or `base0A`).
	const lookup = new Map<string, string>();
	for (const [k, v] of Object.entries(source)) {
		const hex = normalizeHex(v);
		if (hex) lookup.set(k.toLowerCase(), hex);
	}
	const palette: Partial<Record<Base24Key, string>> = {};
	for (const key of BASE16_KEYS) {
		const hex = lookup.get(key.toLowerCase());
		if (!hex) return undefined;
		palette[key] = hex;
	}
	for (const key of BASE24_EXTRA_KEYS) {
		const hex = lookup.get(key.toLowerCase());
		if (hex) palette[key] = hex;
	}
	return palette as BasePalette;
}

function parsePolarity(value: unknown): SchemePolarity | undefined {
	if (typeof value !== "string") return undefined;
	const lower = value.trim().toLowerCase();
	if (lower === "light" || lower === "dark") return lower;
	return undefined;
}

function buildFromBasePalette(
	name: string,
	palette: BasePalette,
	explicitPolarity: SchemePolarity | undefined,
	ids: Set<string>,
): ColorScheme {
	const polarity: SchemePolarity = explicitPolarity ?? (relativeLuminance(palette.base00) > 0.45 ? "light" : "dark");
	const dark = polarity === "dark";

	const tokens = deriveSchemeTokens({
		polarity,
		background: palette.base00,
		foreground: palette.base05,
		accent: palette.base0D,
		destructive: palette.base08,
	});
	const { background, foreground } = tokens;

	const terminal: SchemeTerminal = {
		background,
		foreground,
		cursor: foreground,
		selectionBackground: `${palette.base02}99`,
		black: dark ? palette.base00 : palette.base05,
		red: palette.base08,
		green: palette.base0B,
		yellow: palette.base0A,
		blue: palette.base0D,
		magenta: palette.base0E,
		cyan: palette.base0C,
		white: dark ? palette.base05 : palette.base03,
		brightBlack: palette.base03,
		brightRed: palette.base12 ?? palette.base08,
		brightGreen: palette.base14 ?? palette.base0B,
		brightYellow: palette.base13 ?? palette.base0A,
		brightBlue: palette.base16 ?? palette.base0D,
		brightMagenta: palette.base17 ?? palette.base0E,
		brightCyan: palette.base15 ?? palette.base0C,
		brightWhite: dark ? palette.base07 : palette.base04,
	};

	return {
		id: slugifyId(name, ids),
		name,
		polarity,
		shikiTheme: dark ? "github-dark" : "github-light",
		preview: [background, tokens.sidebar, tokens.ring, foreground],
		tokens,
		terminal,
		custom: true,
	};
}

function buildFromSeed(
	name: string,
	polarity: SchemePolarity,
	surface: string,
	ink: string,
	accentColor: string,
	ids: Set<string>,
): ColorScheme {
	const dark = polarity === "dark";
	const tokens = deriveSchemeTokens({ polarity, background: surface, foreground: ink, accent: accentColor });

	return {
		id: slugifyId(name, ids),
		name,
		polarity,
		shikiTheme: dark ? "github-dark" : "github-light",
		preview: [tokens.background, tokens.sidebar, tokens.ring, tokens.foreground],
		tokens,
		custom: true,
	};
}

const REQUIRED_TOKEN_KEYS: readonly (keyof SchemeTokens)[] = [
	"background",
	"foreground",
	"primary",
	"primaryForeground",
];

function validateAndFillTokens(raw: Record<string, unknown>): SchemeTokens | undefined {
	const valid = new Map<keyof SchemeTokens, string>();
	for (const [key] of SCHEME_TOKEN_VARS) {
		const value = raw[key];
		if (typeof value === "string") {
			if (!isSafeCssColor(value)) return undefined;
			valid.set(key, value.trim());
		}
	}
	for (const required of REQUIRED_TOKEN_KEYS) {
		if (!valid.has(required)) return undefined;
	}
	const bg = valid.get("background")!;
	const fg = valid.get("foreground")!;
	const primary = valid.get("primary")!;
	const primaryFg = valid.get("primaryForeground")!;
	const card = valid.get("card") ?? bg;
	const cardFg = valid.get("cardForeground") ?? fg;
	const secondary = valid.get("secondary") ?? card;
	const secondaryFg = valid.get("secondaryForeground") ?? fg;
	const muted = valid.get("muted") ?? secondary;
	const mutedFg = valid.get("mutedForeground") ?? fg;
	const accent = valid.get("accent") ?? muted;
	const accentFg = valid.get("accentForeground") ?? fg;
	const border = valid.get("border") ?? muted;
	const sidebar = valid.get("sidebar") ?? muted;
	const sidebarFg = valid.get("sidebarForeground") ?? fg;
	const sidebarAccent = valid.get("sidebarAccent") ?? accent;

	return {
		background: bg,
		foreground: fg,
		card,
		cardForeground: cardFg,
		popover: valid.get("popover") ?? card,
		popoverForeground: valid.get("popoverForeground") ?? cardFg,
		primary,
		primaryForeground: primaryFg,
		fileLink: valid.get("fileLink") ?? valid.get("ring") ?? primary,
		secondary,
		secondaryForeground: secondaryFg,
		muted,
		mutedForeground: mutedFg,
		accent,
		accentForeground: accentFg,
		destructive: valid.get("destructive") ?? "#ef4444",
		border,
		input: valid.get("input") ?? border,
		ring: valid.get("ring") ?? primary,
		sidebar,
		sidebarForeground: sidebarFg,
		sidebarPrimary: valid.get("sidebarPrimary") ?? primary,
		sidebarPrimaryForeground: valid.get("sidebarPrimaryForeground") ?? primaryFg,
		sidebarAccent,
		sidebarAccentForeground: valid.get("sidebarAccentForeground") ?? sidebarFg,
		sidebarBorder: valid.get("sidebarBorder") ?? border,
		sidebarRing: valid.get("sidebarRing") ?? valid.get("ring") ?? primary,
	};
}

const TERMINAL_KEYS: readonly (keyof SchemeTerminal)[] = [
	"background",
	"foreground",
	"cursor",
	"selectionBackground",
	"black",
	"red",
	"green",
	"yellow",
	"blue",
	"magenta",
	"cyan",
	"white",
	"brightBlack",
	"brightRed",
	"brightGreen",
	"brightYellow",
	"brightBlue",
	"brightMagenta",
	"brightCyan",
	"brightWhite",
];

function validateTerminal(raw: unknown): SchemeTerminal | undefined {
	if (typeof raw !== "object" || raw === null) return undefined;
	const record = raw as Record<string, unknown>;
	const out: Partial<SchemeTerminal> = {};
	for (const key of TERMINAL_KEYS) {
		const value = record[key];
		if (typeof value !== "string" || !isSafeCssColor(value)) return undefined;
		out[key] = value.trim();
	}
	return out as SchemeTerminal;
}

function parseObject(obj: Record<string, unknown>, ids: Set<string>): ImportSchemeResult {
	const rawName = typeof obj.name === "string" ? obj.name : typeof obj.scheme === "string" ? obj.scheme : "";
	const name = rawName.trim().slice(0, 64) || "Imported Theme";
	const explicitPolarity = parsePolarity(obj.polarity ?? obj.variant);

	// 1. Base16 / Base24
	const basePalette = extractBasePalette(obj);
	if (basePalette) {
		return { ok: true, scheme: buildFromBasePalette(name, basePalette, explicitPolarity, ids) };
	}

	// 2. Argon full tokens JSON
	if (typeof obj.tokens === "object" && obj.tokens !== null) {
		if (!explicitPolarity) {
			return { ok: false, error: "polarity" };
		}
		const tokens = validateAndFillTokens(obj.tokens as Record<string, unknown>);
		if (!tokens) {
			return { ok: false, error: "tokens" };
		}
		const terminal = obj.terminal !== undefined ? validateTerminal(obj.terminal) : undefined;
		const shikiTheme = isBundledShikiTheme(obj.shikiTheme)
			? obj.shikiTheme
			: explicitPolarity === "dark"
				? "github-dark"
				: "github-light";
		return {
			ok: true,
			scheme: {
				id: slugifyId(name, ids),
				name,
				polarity: explicitPolarity,
				shikiTheme,
				preview: [tokens.background, tokens.sidebar, tokens.primary, tokens.foreground],
				tokens,
				...(terminal ? { terminal } : {}),
				custom: true,
			},
		};
	}

	// 3. Minimal 3-color seed JSON: { name, polarity?, surface, ink, accent }
	const surface = normalizeHex(obj.surface);
	const ink = normalizeHex(obj.ink);
	const accent = normalizeHex(obj.accent);
	if (surface && ink && accent) {
		const polarity = explicitPolarity ?? (relativeLuminance(surface) > 0.45 ? "light" : "dark");
		return { ok: true, scheme: buildFromSeed(name, polarity, surface, ink, accent, ids) };
	}

	return { ok: false, error: "format" };
}

/**
 * Parses a Base16/Base24 (JSON or YAML), Argon full-token JSON, or 3-color seed JSON scheme.
 */
export function parseImportedScheme(raw: string, existingIds?: Iterable<string>): ImportSchemeResult {
	const trimmed = raw.trim();
	if (!trimmed) return { ok: false, error: "empty" };
	const ids = existingIdSet(existingIds);

	if (trimmed.startsWith("{")) {
		try {
			const parsed = JSON.parse(trimmed);
			if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
				return parseObject(parsed as Record<string, unknown>, ids);
			}
		} catch {
			return { ok: false, error: "json" };
		}
		return { ok: false, error: "format" };
	}

	const yaml = parseBaseYaml(trimmed);
	if (yaml) return parseObject(yaml, ids);

	return { ok: false, error: "format" };
}

/** Sanitizes persisted custom schemes loaded from localStorage so corrupted or tampered entries are dropped. */
export function sanitizeStoredCustomSchemes(raw: unknown): ColorScheme[] {
	if (!Array.isArray(raw)) return [];
	const out: ColorScheme[] = [];
	const seen = new Set(BUILTIN_SCHEMES.map((s) => s.id));
	for (const entry of raw) {
		if (typeof entry !== "object" || entry === null) continue;
		const item = entry as Record<string, unknown>;
		if (typeof item.id !== "string" || !item.id.trim() || seen.has(item.id)) continue;
		if (typeof item.name !== "string" || !item.name.trim()) continue;
		const polarity = parsePolarity(item.polarity);
		if (!polarity) continue;
		if (typeof item.tokens !== "object" || item.tokens === null) continue;
		const tokens = validateAndFillTokens(item.tokens as Record<string, unknown>);
		if (!tokens) continue;
		const terminal = item.terminal !== undefined ? validateTerminal(item.terminal) : undefined;
		const shikiTheme = isBundledShikiTheme(item.shikiTheme)
			? item.shikiTheme
			: polarity === "dark"
				? "github-dark"
				: "github-light";
		const preview: [string, string, string, string] =
			Array.isArray(item.preview) &&
			item.preview.length === 4 &&
			item.preview.every((p) => typeof p === "string" && isSafeCssColor(p))
				? (item.preview as [string, string, string, string])
				: [tokens.background, tokens.sidebar, tokens.primary, tokens.foreground];
		seen.add(item.id);
		out.push({
			id: item.id,
			name: item.name.trim().slice(0, 64),
			polarity,
			shikiTheme,
			preview,
			tokens,
			...(terminal ? { terminal } : {}),
			custom: true,
		});
	}
	return out;
}
