import { code, type HighlightOptions, type HighlightResult } from "@streamdown/code";
import { type CSSProperties, useEffect, useMemo, useState } from "react";
import { languageFor } from "@/lib/file-links";
import { useShikiThemes } from "@/lib/theme";

export type BundledLanguage = Parameters<typeof code.supportsLanguage>[0];
export type ThemedToken = HighlightResult["tokens"][number][number];

export const MAX_HIGHLIGHT_CHARS = 100_000;
export const MAX_HIGHLIGHT_LINES = 2_000;
export const MAX_HIGHLIGHT_LINE_LENGTH = 4_096;
export const MAX_HIGHLIGHT_TOKENS = 12_000;

export function resolveHighlightLanguage(language?: string, path?: string): BundledLanguage | undefined {
	const supports = (lang: string) => code.supportsLanguage(lang as BundledLanguage);
	if (language) {
		const trimmed = language.trim().toLowerCase();
		return trimmed && supports(trimmed) ? (trimmed as BundledLanguage) : undefined;
	}
	if (path) {
		const inferred = languageFor(path, supports);
		return inferred ? (inferred as BundledLanguage) : undefined;
	}
	return undefined;
}

export function isTooLargeToHighlight(source: string): boolean {
	if (source.length > MAX_HIGHLIGHT_CHARS) return true;
	let lines = 0;
	let lineStart = 0;
	for (let i = 0; i < source.length; i++) {
		if (source.charCodeAt(i) === 10) {
			if (i - lineStart > MAX_HIGHLIGHT_LINE_LENGTH) return true;
			lineStart = i + 1;
			lines++;
			if (lines >= MAX_HIGHLIGHT_LINES) return true;
		}
	}
	return source.length - lineStart > MAX_HIGHLIGHT_LINE_LENGTH;
}

export function tokenStyle(token: ThemedToken): CSSProperties {
	const style: Record<string, string> = {};
	if (token.color) style["--shiki-light"] = token.color;
	if (token.htmlStyle) {
		for (const [key, value] of Object.entries(token.htmlStyle)) {
			if (key === "background-color" || key === "--shiki-dark-bg") continue;
			if (key === "color") style["--shiki-light"] = value;
			else if (key === "font-style") style.fontStyle = value;
			else if (key === "font-weight") style.fontWeight = value;
			else if (key === "text-decoration") style.textDecoration = value;
			else style[key] = value;
		}
	}
	return style as CSSProperties;
}

type DiffRow = { kind: "add" | "del" | "ctx" | "gap"; text: string };
type Source = string | readonly DiffRow[];
interface Block {
	source: string;
	/** Destination rows in the diff. -1 is context needed only for tokenization. */
	rows?: number[];
}

function highlightBlocks(input: Source): Block[] {
	if (typeof input === "string") return input && !isTooLargeToHighlight(input) ? [{ source: input }] : [];
	if (input.length > MAX_HIGHLIGHT_LINES) return [];
	const blocks: Block[] = [];
	let chars = 0;
	let oldLines: string[] = [];
	let newLines: string[] = [];
	let oldRows: number[] = [];
	let newRows: number[] = [];
	function flush() {
		// Omitted lines may close a comment or string. Never carry grammar state across hunks.
		if (oldRows.some((row) => row >= 0)) blocks.push({ source: oldLines.join("\n"), rows: oldRows });
		if (newRows.length) blocks.push({ source: newLines.join("\n"), rows: newRows });
		oldLines = [];
		newLines = [];
		oldRows = [];
		newRows = [];
	}
	for (const [i, line] of input.entries()) {
		if (line.kind === "gap") {
			flush();
			continue;
		}
		chars += line.text.length + 1;
		if (chars > MAX_HIGHLIGHT_CHARS || line.text.length > MAX_HIGHLIGHT_LINE_LENGTH) return [];
		if (line.kind !== "add") {
			oldLines.push(line.text);
			oldRows.push(line.kind === "del" ? i : -1);
		}
		if (line.kind !== "del") {
			newLines.push(line.text);
			newRows.push(i);
		}
	}
	flush();
	return blocks;
}

export async function highlightLines(input: Source, language: BundledLanguage, themes: HighlightOptions["themes"]) {
	const blocks = highlightBlocks(input);
	if (!blocks.length) return undefined;
	const results = await Promise.all(
		blocks.map(
			({ source }) =>
				new Promise<HighlightResult>((resolve) => {
					const cached = code.highlight({ code: source, language, themes }, resolve);
					if (cached) resolve(cached);
				}),
		),
	);
	// Each displayed token creates a span. Share the budget across both sides and all hunks.
	const lines: ThemedToken[][] = [];
	let count = 0;
	for (const [i, { tokens }] of results.entries()) {
		const rows = blocks[i]!.rows;
		for (const [j, line] of tokens.entries()) {
			const row = rows ? rows[j] : j;
			if (row === undefined || row < 0) continue;
			count += line.length;
			if (count > MAX_HIGHLIGHT_TOKENS) return undefined;
			lines[row] = line;
		}
	}
	return lines;
}

export function useHighlightedLines(source: Source, language?: string, path?: string): ThemedToken[][] | undefined {
	const lang = resolveHighlightLanguage(language, path);
	const themes = useShikiThemes();
	const request = useMemo(() => ({ source, lang, themes }), [source, lang, themes]);
	const [result, setResult] = useState<{ request: typeof request; lines: ThemedToken[][] }>();
	useEffect(() => {
		if (!request.lang) return;
		let cancelled = false;
		void highlightLines(request.source, request.lang, request.themes).then((lines) => {
			if (!cancelled && lines) setResult({ request, lines });
		});
		return () => {
			cancelled = true;
		};
	}, [request]);
	return result?.request === request ? result.lines : undefined;
}
