/**
 * Minimal ANSI parser for lines rendered by pi extensions (decisions D27): SGR styles (16 / 256 /
 * truecolor, bold, dim, italic, underline, inverse, strikethrough) and OSC 8 hyperlinks. Every other
 * escape sequence is dropped. Pure; no DOM.
 */

export interface AnsiStyle {
	fg?: string;
	bg?: string;
	bold?: boolean;
	dim?: boolean;
	italic?: boolean;
	underline?: boolean;
	inverse?: boolean;
	strike?: boolean;
}

export interface AnsiSegment {
	text: string;
	style: AnsiStyle;
	href?: string;
}

/** xterm's default 16 colors, tuned for the dark block the lines are shown on. */
const BASE_COLORS = [
	"#1e1e1e",
	"#f14c4c",
	"#23d18b",
	"#f5f543",
	"#3b8eea",
	"#d670d6",
	"#29b8db",
	"#cccccc",
	"#666666",
	"#f14c4c",
	"#23d18b",
	"#f5f543",
	"#3b8eea",
	"#d670d6",
	"#29b8db",
	"#e5e5e5",
];

function color256(n: number, palette: readonly string[]): string | undefined {
	if (!Number.isInteger(n) || n < 0 || n > 255) return undefined;
	if (n < 16) return palette[n] ?? BASE_COLORS[n];
	if (n >= 232) {
		const v = 8 + (n - 232) * 10;
		return `rgb(${v}, ${v}, ${v})`;
	}
	const i = n - 16;
	const level = (x: number) => (x === 0 ? 0 : 55 + x * 40);
	return `rgb(${level(Math.floor(i / 36))}, ${level(Math.floor(i / 6) % 6)}, ${level(i % 6)})`;
}

/** Applies one SGR parameter list to `style`, returning the new style. */
function applySgr(style: AnsiStyle, params: number[], palette: readonly string[]): AnsiStyle {
	const next = { ...style };
	for (let i = 0; i < params.length; i++) {
		const code = params[i] ?? 0;
		if (code === 0) {
			for (const key of Object.keys(next)) delete next[key as keyof AnsiStyle];
		} else if (code === 1) next.bold = true;
		else if (code === 2) next.dim = true;
		else if (code === 3) next.italic = true;
		else if (code === 4) next.underline = true;
		else if (code === 7) next.inverse = true;
		else if (code === 9) next.strike = true;
		else if (code === 22) next.bold = next.dim = undefined;
		else if (code === 23) next.italic = undefined;
		else if (code === 24) next.underline = undefined;
		else if (code === 27) next.inverse = undefined;
		else if (code === 29) next.strike = undefined;
		else if (code >= 30 && code <= 37) next.fg = palette[code - 30] ?? BASE_COLORS[code - 30];
		else if (code >= 90 && code <= 97) next.fg = palette[code - 90 + 8] ?? BASE_COLORS[code - 90 + 8];
		else if (code === 39) next.fg = undefined;
		else if (code >= 40 && code <= 47) next.bg = palette[code - 40] ?? BASE_COLORS[code - 40];
		else if (code >= 100 && code <= 107) next.bg = palette[code - 100 + 8] ?? BASE_COLORS[code - 100 + 8];
		else if (code === 49) next.bg = undefined;
		else if (code === 38 || code === 48) {
			const target = code === 38 ? "fg" : "bg";
			if (params[i + 1] === 5) {
				next[target] = color256(params[i + 2] ?? -1, palette);
				i += 2;
			} else if (params[i + 1] === 2) {
				const [r, g, b] = [params[i + 2], params[i + 3], params[i + 4]];
				if ([r, g, b].every((v) => v !== undefined && v >= 0 && v <= 255)) next[target] = `rgb(${r}, ${g}, ${b})`;
				i += 4;
			}
		}
	}
	return next;
}

// CSI, OSC (BEL or ST terminated), APC / DCS / PM / SOS strings, other two-byte escapes, or plain text.
const TOKEN =
	// biome-ignore lint/suspicious/noControlCharactersInRegex: tokenizing terminal escape sequences
	/\x1b\[([0-9;:?]*)([ -/]*)([@-~])|\x1b\]([^\x07\x1b]*)(?:\x07|\x1b\\)|\x1b[_P^X][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]|[^\x1b]+|\x1b/g;

/** Splits one line into styled segments. Adjacent text with the same style and link is merged. */
export function parseAnsi(line: string, palette: readonly string[] = BASE_COLORS): AnsiSegment[] {
	const segments: AnsiSegment[] = [];
	let style: AnsiStyle = {};
	let href: string | undefined;
	for (const match of line.matchAll(TOKEN)) {
		const [token, csiParams, , csiFinal, osc] = match;
		if (csiFinal !== undefined) {
			if (csiFinal === "m") {
				const params = (csiParams ?? "").split(/[;:]/).map((p) => (p === "" ? 0 : Number(p)));
				style = applySgr(style, params, palette);
			}
			continue;
		}
		if (osc !== undefined) {
			// OSC 8 ; params ; uri — an empty uri ends the link.
			const parts = osc.split(";");
			if (parts[0] === "8") {
				const uri = parts.slice(2).join(";");
				href = /^https?:\/\//i.test(uri) ? uri : undefined;
			}
			continue;
		}
		if (token.startsWith("\x1b")) continue;
		const last = segments.at(-1);
		if (last && last.href === href && sameStyle(last.style, style)) last.text += token;
		else segments.push({ text: token, style, href });
	}
	return segments;
}

function sameStyle(a: AnsiStyle, b: AnsiStyle): boolean {
	return (
		a.fg === b.fg &&
		a.bg === b.bg &&
		!a.bold === !b.bold &&
		!a.dim === !b.dim &&
		!a.italic === !b.italic &&
		!a.underline === !b.underline &&
		!a.inverse === !b.inverse &&
		!a.strike === !b.strike
	);
}

/** Inline CSS for a segment, on a block whose default colors are `defaults`. */
export function ansiCss(style: AnsiStyle, defaults: { fg: string; bg: string }): Record<string, string> {
	let fg = style.fg ?? defaults.fg;
	let bg = style.bg;
	if (style.inverse) [fg, bg] = [bg ?? defaults.bg, fg];
	const css: Record<string, string> = { color: fg };
	if (bg) css.backgroundColor = bg;
	if (style.bold) css.fontWeight = "600";
	if (style.dim) css.opacity = "0.6";
	if (style.italic) css.fontStyle = "italic";
	const decorations = [style.underline && "underline", style.strike && "line-through"].filter(Boolean);
	if (decorations.length) css.textDecoration = decorations.join(" ");
	return css;
}
