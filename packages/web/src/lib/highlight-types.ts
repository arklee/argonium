import type { HighlightOptions, HighlightResult } from "@streamdown/code";
export type BundledLanguage = HighlightOptions["language"];
export type ThemedToken = HighlightResult["tokens"][number][number];

export const MAX_HIGHLIGHT_CHARS = 100_000;
export const MAX_HIGHLIGHT_LINES = 2_000;
export const MAX_HIGHLIGHT_LINE_LENGTH = 4_096;
export const MAX_HIGHLIGHT_TOKENS = 12_000;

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

type DiffRow = { kind: "add" | "del" | "ctx" | "gap"; text: string };
export type Source = string | readonly DiffRow[];
interface Block {
	source: string;
	/** Destination rows in the diff. -1 is context needed only for tokenization. */
	rows?: number[];
}

export function highlightBlocks(input: Source): Block[] {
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

export interface HighlightRequest {
	blocks: Block[];
	language: BundledLanguage;
	themes: HighlightOptions["themes"];
}

// Grammar state belongs to the worker and cannot be structured-cloned.
export type HighlightOutput = Pick<HighlightResult, "tokens" | "bg" | "fg" | "rootStyle">;
