import { parseMarkdownIntoBlocks } from "streamdown";

// A definition can refer back to any earlier paragraph. Keep it literal until the final full parse.
const mask = "\uE000";
const definition = /^( {0,3})\[(?=[^\]\n]+\]:)/gm;
function split(markdown: string) {
	if (markdown.includes(mask) || (!markdown.includes("[^") && !/^ {0,3}\[[^\]\n]+\]:/m.test(markdown)))
		return parseMarkdownIntoBlocks(markdown);
	const masked = markdown.replaceAll("[^", `${mask}^`).replace(definition, `$1${mask}`);
	return parseMarkdownIntoBlocks(masked).map((block) => block.replaceAll(mask, "["));
}

/** A splitter belongs to one visible message. Reparse the two open blocks (setext, tables, lists).
 * Only commit exact, blank-line-terminated prefixes. Edits and completed references use a fresh parse. */
export function streamingBlocks() {
	let prefix = "";
	let fixed: string[] = [];
	return (source: string) => {
		if (!source.startsWith(prefix)) {
			prefix = "";
			fixed = [];
		}
		const tail = source.slice(prefix.length);
		const parsed = split(tail);
		const blocks = fixed.concat(parsed);
		if (parsed.length > 2 && parsed.join("") === tail) {
			let count = parsed.length - 2;
			while (count > 0 && !/\n\s*\n$/.test(parsed[count - 1] ?? "")) count--;
			if (count) {
				const complete = parsed.slice(0, count);
				fixed = fixed.concat(complete);
				prefix += complete.join("");
			}
		}
		return blocks;
	};
}

/** Keep a partial last table row out of the column width calculation. Always flush on completion. */
export function stableTail(text: string): string {
	const line = text.lastIndexOf("\n") + 1;
	if (!line || text[line] !== "|" || text.length - line > 512) return text;
	const start = text.lastIndexOf("\n\n", line - 2) + 2;
	const paragraph = text.slice(start === 1 ? 0 : start, line);
	if (!/^\|[^\n]+\n\|[ \t:-]+\|[ \t:|-]*\n/.test(paragraph)) return text;
	return text.slice(0, line);
}
