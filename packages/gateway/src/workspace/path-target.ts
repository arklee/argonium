/**
 * Resolution of file targets as a model or a user writes them: relative, absolute, `~`, `file://` URLs,
 * percent-encoded, wrapped in backticks or brackets, and with a `:line:column` or `#L12-L20` anchor.
 */

import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RequestError } from "../server.ts";

/** Only matching pairs at both ends are stripped, so `My (notes)/a.md` keeps its parentheses. */
const WRAPPERS: Record<string, string> = { "`": "`", '"': '"', "'": "'", "<": ">", "(": ")", "[": "]" };

/** Trailing anchors only, so `C:\a\b.ts` is unaffected. */
const LINE_SUFFIXES = [/:\d+(?::\d+)?$/, /#L\d+(?:[-–]L?\d+)?(?:C\d+)?$/i];

function stripWrappers(raw: string): string {
	let text = raw.trim();
	while (text.length > 1 && WRAPPERS[text[0]!] === text.at(-1)) text = text.slice(1, -1).trim();
	return text;
}

/** An invalid escape (a file name containing `100%`) is left as it is. */
function decodePercent(text: string): string {
	if (!text.includes("%")) return text;
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

function fromFileUrl(text: string): string {
	try {
		return fileURLToPath(text);
	} catch {
		return decodePercent(text.replace(/^file:\/\//i, ""));
	}
}

/** The bare path text: no surrounding whitespace, wrappers or line anchor. May still be relative, `~` or empty. */
export function cleanPathText(raw: string): string {
	let text = stripWrappers(raw);
	for (const pattern of LINE_SUFFIXES) text = text.replace(pattern, "");
	return text.trim();
}

/** An absolute path, without checking that it exists. Relative paths are resolved against `cwd`. */
export function resolvePathTarget(raw: string, cwd: string | null): string {
	const cleaned = cleanPathText(raw);
	if (!cleaned) throw new Error(`Empty path: ${JSON.stringify(raw)}`);
	let text = /^file:\/\//i.test(cleaned) ? fromFileUrl(cleaned) : decodePercent(cleaned);
	if (text === "~") text = homedir();
	else if (text.startsWith("~/")) text = join(homedir(), text.slice(2));
	const base = cwd && isAbsolute(cwd) ? cwd : process.cwd();
	return isAbsolute(text) ? normalize(text) : resolve(base, text);
}

/** Splits the line anchor off a target, keeping it for display. */
export function parseDisplayTarget(target: string): { target: string; line?: number; endLine?: number } {
	const text = stripWrappers(target);
	const match = /(?::(\d+)(?::\d+)?|#L(\d+)(?:[-–]L?(\d+))?(?:C\d+)?)$/i.exec(text);
	if (!match) return { target: text };
	const line = Number(match[1] ?? match[2]);
	const endLine = Number(match[3]);
	return {
		target: text.slice(0, match.index).trim(),
		...(Number.isSafeInteger(line) && line > 0 ? { line } : {}),
		...(Number.isSafeInteger(line) && line > 0 && Number.isSafeInteger(endLine) && endLine > line ? { endLine } : {}),
	};
}

/** The file a display target names, relative to `cwd` (the home directory when there is none), and its anchor. */
export function resolveDisplayTarget(target: string, cwd: string | undefined) {
	const parsed = parseDisplayTarget(target);
	if (!cleanPathText(parsed.target)) throw new RequestError("bad_request", "File target is empty");
	return {
		path: resolvePathTarget(parsed.target, cwd && isAbsolute(cwd) ? cwd : homedir()),
		line: parsed.line,
		endLine: parsed.endLine,
	};
}
