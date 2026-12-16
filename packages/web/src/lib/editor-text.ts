/**
 * Line endings for the side panel's editor (decisions D42, docs/editor.md). CodeMirror always works on
 * `\n`; the file's dominant ending is remembered on load and put back on save. The UTF-8 BOM is the
 * backend's business (fs.readFile drops it, fs.writeFile restores it).
 */
export type Eol = "lf" | "crlf";

/** The dominant line ending: CRLF when it outnumbers lone LF, else LF (also for text without breaks). */
export function detectEol(text: string): Eol {
	let crlf = 0;
	let lf = 0;
	for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
		if (i > 0 && text.charCodeAt(i - 1) === 13) crlf++;
		else lf++;
	}
	return crlf > lf ? "crlf" : "lf";
}

/** Text as the editor holds it: every CRLF and lone CR becomes LF. */
export function normalizeEol(text: string): string {
	return text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text;
}

/** Editor text back in the file's line ending, for fs.writeFile. */
export function restoreEol(text: string, eol: Eol): string {
	return eol === "crlf" ? text.replace(/\n/g, "\r\n") : text;
}
