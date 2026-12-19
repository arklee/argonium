import { code, type HighlightResult } from "@streamdown/code";
import { type HighlightOutput, type HighlightRequest, MAX_HIGHLIGHT_TOKENS, type ThemedToken } from "./highlight-types";

export async function tokenize({ blocks, language, themes }: HighlightRequest): Promise<HighlightOutput | undefined> {
	if (!blocks.length) return;
	const lines: ThemedToken[][] = [];
	let count = 0;
	for (const { source, rows } of blocks) {
		const { tokens, bg, fg, rootStyle } = await new Promise<HighlightResult>((resolve) => {
			const cached = code.highlight({ code: source, language, themes }, resolve);
			if (cached) resolve(cached);
		});
		// Share one render budget across both sides. Stop before processing any remaining hunks.
		for (const [j, line] of tokens.entries()) {
			const row = rows ? rows[j] : j;
			if (row === undefined || row < 0) continue;
			count += line.length;
			if (count > MAX_HIGHLIGHT_TOKENS) return;
			lines[row] = line;
		}
		if (!rows) return { tokens: lines, bg, fg, rootStyle };
	}
	return { tokens: lines };
}
