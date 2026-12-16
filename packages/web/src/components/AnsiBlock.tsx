import { useMemo } from "react";
import { type AnsiSegment, ansiCss, parseAnsi } from "@/lib/ansi";
import { DEFAULT_DARK_SCHEME_ID, terminalAnsiPalette } from "@/lib/color-schemes";
import { useActiveDarkScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";

/** pi's dark theme produced the colors, so the block stays dark in both app themes (decisions D27). */
const DEFAULTS = { fg: "#d4d4d4", bg: "#1e1e1e" };

interface Row {
	segments: AnsiSegment[];
	/** Background of the padding the line ended with: the whole row gets it. */
	fill?: string;
}

/** Lines an extension renderer drew, with their ANSI colors and links. */
export function AnsiBlock({ lines, className }: { lines: string[]; className?: string }) {
	const darkScheme = useActiveDarkScheme();
	const defaults = useMemo(
		() =>
			darkScheme.id !== DEFAULT_DARK_SCHEME_ID && darkScheme.terminal
				? { fg: darkScheme.terminal.foreground, bg: darkScheme.terminal.background }
				: DEFAULTS,
		[darkScheme],
	);
	const palette = useMemo(
		() =>
			darkScheme.id !== DEFAULT_DARK_SCHEME_ID && darkScheme.terminal
				? terminalAnsiPalette(darkScheme.terminal)
				: undefined,
		[darkScheme],
	);
	const rows = useMemo(() => lines.map((line) => trimEnd(parseAnsi(line, palette))), [lines, palette]);
	return (
		<pre
			className={cn("max-w-full min-w-0 overflow-x-auto rounded-md p-2 font-mono text-xs leading-[1.35]", className)}
			style={{ backgroundColor: defaults.bg, color: defaults.fg }}
		>
			{rows.map((row, index) => (
				<div
					// biome-ignore lint/suspicious/noArrayIndexKey: lines are positional and re-rendered as a whole
					key={index}
					className="h-[1.35em] whitespace-pre"
					style={row.fill ? { backgroundColor: row.fill } : undefined}
				>
					{row.segments.map((segment, i) => {
						// Inline blocks so a background covers the whole line height, not just the glyphs.
						const style = { ...ansiCss(segment.style, defaults), display: "inline-block", height: "100%" };
						return segment.href ? (
							<a
								// biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
								key={i}
								href={segment.href}
								target="_blank"
								rel="noreferrer"
								className="underline"
								style={style}
							>
								{segment.text}
							</a>
						) : (
							// biome-ignore lint/suspicious/noArrayIndexKey: segments are positional
							<span key={i} style={style}>
								{segment.text}
							</span>
						);
					})}
				</div>
			))}
		</pre>
	);
}

/**
 * pi components pad lines to the full render width (100 columns), which would make the block wider than
 * its text. Plain trailing blanks are dropped; blanks with a background (a Box filling its width) become
 * the row's background instead, so the box still spans the block.
 */
function trimEnd(segments: AnsiSegment[]): Row {
	const out = [...segments];
	let fill: string | undefined;
	while (out.length) {
		const last = out[out.length - 1]!;
		if (last.style.inverse) break;
		const text = last.text.trimEnd();
		if (last.style.bg) {
			// A highlighted word may end with one space of its own; padding is wider than that.
			if (last.text.length - text.length < 2) break;
			fill ??= last.style.bg;
			if (text) {
				out[out.length - 1] = { ...last, text };
				break;
			}
			out.pop();
			continue;
		}
		if (text) {
			out[out.length - 1] = { ...last, text };
			break;
		}
		out.pop();
	}
	return { segments: out, fill };
}
