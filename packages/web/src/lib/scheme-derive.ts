import type { SchemePolarity, SchemeTokens } from "./color-schemes";

/**
 * Derives the full UI token set from a handful of seed colors.
 *
 * Editor palettes are made for syntax highlighting, not app chrome. Used as-is they paint every
 * surface in a saturated hue and make buttons, selections and focus rings loud. The derivation
 * keeps a scheme's identity (its background hue, its accent hue) while tuning polarity
 * differently:
 *
 * - surfaces keep the background hue with chroma capped low, separated by lightness steps. Dark
 *   sidebars sit slightly darker than the main canvas, while light sidebars also step slightly
 *   darker than the page. Dark backgrounds are clamped to L = 0.14–0.26, so mid-gray palettes
 *   (Nord, Dracula, One Dark…) get deeper but stay distinguishable;
 * - dark schemes use translucent borders and a primary that keeps visible accent chroma, so
 *   buttons, selections and links carry the scheme's accent color;
 * - light schemes keep a crisp, near-neutral ink primary lightly tinted with the accent hue;
 * - the full-strength accent goes to focus rings and the sidebar's primary;
 * - text contrast is enforced: foreground >= 10:1, muted text >= 4.5:1 on every surface it sits on.
 */
export interface SchemeSeed {
	polarity: SchemePolarity;
	/** The scheme's page background. Its hue tints every surface; its lightness is clamped to a sane band. */
	background: string;
	/** Body text. Only its lightness is used as a starting point; contrast is enforced. */
	foreground: string;
	/** The scheme's signature color. */
	accent: string;
	/** Error color; defaults to a red that fits the polarity. */
	destructive?: string;
}

export interface Oklch {
	l: number;
	c: number;
	h: number;
}

// ---------------------------------------------------------------------------
// Color math (sRGB hex <-> OKLCH), enough for derivation; no dependency needed.
// ---------------------------------------------------------------------------

function parseHex(hex: string): [number, number, number] {
	let clean = hex.trim().replace(/^#/, "");
	if (clean.length === 3 || clean.length === 4) {
		clean = clean
			.slice(0, 3)
			.split("")
			.map((ch) => ch + ch)
			.join("");
	}
	clean = clean.slice(0, 6);
	return [0, 2, 4].map((i) => Number.parseInt(clean.slice(i, i + 2), 16) / 255) as [number, number, number];
}

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const toGamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

export function hexToOklch(hex: string): Oklch {
	const [r, g, b] = parseHex(hex).map(toLinear) as [number, number, number];
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
	const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
	const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
	const c = Math.hypot(A, B);
	const h = c < 1e-4 ? 0 : ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360;
	return { l: L, c, h };
}

function oklchToLinear({ l: L, c, h }: Oklch): [number, number, number] {
	const rad = (h * Math.PI) / 180;
	const A = c * Math.cos(rad);
	const B = c * Math.sin(rad);
	const l = (L + 0.3963377774 * A + 0.2158037573 * B) ** 3;
	const m = (L - 0.1055613458 * A - 0.0638541728 * B) ** 3;
	const s = (L - 0.0894841775 * A - 1.291485548 * B) ** 3;
	return [
		4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
		-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
		-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
	];
}

const inGamut = (rgb: number[]) => rgb.every((v) => v >= -1e-4 && v <= 1 + 1e-4);

/** OKLCH -> hex, reducing chroma until the color fits in sRGB (keeps lightness and hue). */
export function oklchToHex(color: Oklch): string {
	const l = Math.min(1, Math.max(0, color.l));
	let lo = 0;
	let hi = Math.max(0, color.c);
	let rgb = oklchToLinear({ l, c: hi, h: color.h });
	if (!inGamut(rgb)) {
		for (let i = 0; i < 20; i++) {
			const mid = (lo + hi) / 2;
			if (inGamut(oklchToLinear({ l, c: mid, h: color.h }))) lo = mid;
			else hi = mid;
		}
		rgb = oklchToLinear({ l, c: lo, h: color.h });
	}
	return `#${rgb
		.map((v) =>
			Math.round(Math.min(1, Math.max(0, toGamma(Math.min(1, Math.max(0, v))))) * 255)
				.toString(16)
				.padStart(2, "0"),
		)
		.join("")}`;
}

export function contrastRatio(aHex: string, bHex: string): number {
	const lum = (hex: string) => {
		const [r, g, b] = parseHex(hex).map(toLinear) as [number, number, number];
		return 0.2126 * r + 0.7152 * g + 0.0722 * b;
	};
	const a = lum(aHex);
	const b = lum(bHex);
	return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

// ---------------------------------------------------------------------------
// Derivation
// ---------------------------------------------------------------------------

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Moves `l` toward `direction` (+1 lighter, -1 darker) until `make(l)` reaches `ratio` against
 * every background. Returns the closest result if the target cannot be met.
 */
function enforceContrast(
	start: number,
	direction: 1 | -1,
	make: (l: number) => string,
	backgrounds: readonly string[],
	ratio: number,
): string {
	let l = start;
	for (let i = 0; i < 100; i++) {
		const hex = make(l);
		if (backgrounds.every((bg) => contrastRatio(hex, bg) >= ratio)) return hex;
		const next = l + direction * 0.01;
		if (next < 0 || next > 1) return hex;
		l = next;
	}
	return make(l);
}

/** Lightness steps relative to the background. */
const LADDER = {
	dark: { card: 0.036, muted: 0.068, sidebar: -0.025, sidebarAccent: 0.05, border: 0.08, input: 0.105 },
	light: { card: 0.022, muted: -0.03, sidebar: -0.03, sidebarAccent: -0.08, border: -0.062, input: -0.062 },
} as const;

export function deriveSchemeTokens(seed: SchemeSeed): SchemeTokens {
	const dark = seed.polarity === "dark";
	const bgSeed = hexToOklch(seed.background);
	const fgSeed = hexToOklch(seed.foreground);
	const accentSeed = hexToOklch(seed.accent);
	const hue = bgSeed.h;
	// Surfaces keep their hue; dark mode allows slightly richer surface warmth/coolness while staying calm.
	const surfaceC = Math.min(bgSeed.c, dark ? 0.028 : 0.016);
	const bgL = dark ? clamp(bgSeed.l, 0.14, 0.26) : clamp(bgSeed.l, 0.965, 0.995);
	const surface = (dl: number, cScale = 1) => oklchToHex({ l: bgL + dl, c: surfaceC * cScale, h: hue });

	const steps = dark ? LADDER.dark : LADDER.light;
	const background = surface(0);
	const card = dark ? surface(steps.card) : surface(steps.card, 0.5);
	const muted = surface(steps.muted);
	const sidebar = surface(steps.sidebar);
	const sidebarAccent = surface(steps.sidebarAccent);
	const border = dark ? `oklch(0.95 0.01 ${hue.toFixed(1)} / 9%)` : surface(steps.border, 0.8);
	const input = dark ? `oklch(0.95 0.012 ${hue.toFixed(1)} / 13%)` : surface(steps.input, 0.8);

	const inkC = Math.min(fgSeed.c, 0.02);
	const inkHue = fgSeed.c > 0.01 ? fgSeed.h : hue;
	const ink = (l: number) => oklchToHex({ l, c: inkC, h: inkHue });
	const textSurfaces = [background, card, sidebar];
	const fgStart = dark ? clamp(fgSeed.l, 0.91, 0.96) : clamp(fgSeed.l, 0.16, 0.26);
	const foreground = enforceContrast(fgStart, dark ? 1 : -1, ink, textSurfaces, 10);

	const fgL = hexToOklch(foreground).l;
	const mutedStart = dark ? bgL + (fgL - bgL) * 0.68 : bgL - (bgL - fgL) * 0.52;
	const mutedForeground = enforceContrast(mutedStart, dark ? 1 : -1, ink, [...textSurfaces, muted], 4.5);

	// Primary: retains accent identity without overpowering text contrast on buttons or links.
	const primaryC = Math.min(accentSeed.c, dark ? 0.12 : 0.09);
	const primaryL = dark ? 0.76 : 0.38;
	const primaryAt = (l: number) => oklchToHex({ l, c: primaryC, h: accentSeed.h });
	const primary = enforceContrast(primaryL, dark ? 1 : -1, primaryAt, [background, card], 7);
	const primaryForeground = enforceContrast(
		dark ? 0.14 : 0.99,
		dark ? -1 : 1,
		(l) => oklchToHex({ l, c: surfaceC * 0.5, h: hue }),
		[primary],
		7,
	);

	// The accent at full strength, but visible against the background as a focus ring.
	const accentAt = (l: number) => oklchToHex({ l, c: accentSeed.c, h: accentSeed.h });
	const ring = enforceContrast(accentSeed.l, dark ? 1 : -1, accentAt, [background], 3);
	const sidebarPrimaryForeground = enforceContrast(
		dark ? 0.14 : 0.99,
		dark ? -1 : 1,
		(l) => oklchToHex({ l, c: surfaceC * 0.5, h: hue }),
		[ring],
		4.5,
	);

	const red = hexToOklch(seed.destructive ?? (dark ? "#f87171" : "#dc2626"));
	const destructive = enforceContrast(
		red.l,
		dark ? 1 : -1,
		(l) => oklchToHex({ l, c: red.c, h: red.h }),
		[background, card],
		4.5,
	);

	const fileLink = enforceContrast(
		dark ? Math.max(accentSeed.l, 0.72) : Math.min(accentSeed.l, 0.48),
		dark ? 1 : -1,
		(l) => oklchToHex({ l, c: Math.min(accentSeed.c, dark ? 0.14 : 0.16), h: accentSeed.h }),
		[background, card],
		4.5,
	);

	return {
		background,
		foreground,
		card,
		cardForeground: foreground,
		popover: card,
		popoverForeground: foreground,
		primary,
		primaryForeground,
		fileLink,
		secondary: muted,
		secondaryForeground: foreground,
		muted,
		mutedForeground,
		accent: muted,
		accentForeground: foreground,
		destructive,
		border,
		input,
		ring,
		sidebar,
		sidebarForeground: foreground,
		sidebarPrimary: ring,
		sidebarPrimaryForeground,
		sidebarAccent,
		sidebarAccentForeground: foreground,
		sidebarBorder: border,
		sidebarRing: ring,
	};
}
