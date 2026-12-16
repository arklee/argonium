import type { DirEntry } from "@argonium/shared";

export interface SplitFolderInput {
	/** Directory path to load via `fs.listDir` (undefined means backend home directory). */
	dir: string | undefined;
	/** Filter query applied to child folder names within `dir`. */
	filter: string;
}

/**
 * Split a VS Code Quick-Open style folder input into `(dir, filter)`:
 * - `""` -> `{ dir: undefined, filter: "" }`
 * - `"~"` -> `{ dir: "~", filter: "" }`
 * - `"~/Code/"` -> `{ dir: "~/Code", filter: "" }`
 * - `"~/Code/arg"` -> `{ dir: "~/Code", filter: "arg" }`
 * - `"/Users/ark/Code/arg"` -> `{ dir: "/Users/ark/Code", filter: "arg" }`
 * - `"/foo"` -> `{ dir: "/", filter: "foo" }`
 * - `"C:\\Users\\ark\\"` -> `{ dir: "C:\\Users\\ark\\", filter: "" }`
 * - `"C:\\Users\\ark\\arg"` -> `{ dir: "C:\\Users\\ark", filter: "arg" }`
 * - `"arg"` (no separator) -> `{ dir: currentDir, filter: "arg" }`
 */
export function splitFolderInput(raw: string, currentDir?: string): SplitFolderInput {
	const text = raw.trim();
	if (!text) return { dir: currentDir, filter: "" };
	if (text === "~") return { dir: "~", filter: "" };

	const slash = Math.max(text.lastIndexOf("/"), text.lastIndexOf("\\"));
	if (slash === -1) return { dir: currentDir, filter: text };

	const filter = text.slice(slash + 1);
	let dir = text.slice(0, slash);
	if (!dir) {
		dir = text[slash] === "\\" ? "\\" : "/";
	} else if (/^[A-Za-z]:$/.test(dir)) {
		dir = `${dir}${text[slash]}`;
	}
	return { dir, filter };
}

/** Format `dir` with a trailing separator so typing appends a child filter immediately. */
export function withTrailingSeparator(dir: string): string {
	if (!dir) return "";
	if (dir.endsWith("/") || dir.endsWith("\\")) return dir;
	const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
	return `${dir}${sep}`;
}

/**
 * Subsequence / substring ranker for folder names (case-insensitive):
 * 0 = exact match, 1 = prefix match, 2 = substring match, 3 = subsequence match, null = no match.
 */
export function scoreFolderMatch(name: string, query: string): { score: number; indices: number[] } | null {
	const q = query.trim().toLowerCase();
	if (!q) return { score: 0, indices: [] };
	const lower = name.toLowerCase();
	if (lower === q) return { score: 0, indices: Array.from({ length: name.length }, (_, i) => i) };
	if (lower.startsWith(q)) return { score: 1, indices: Array.from({ length: q.length }, (_, i) => i) };
	const sub = lower.indexOf(q);
	if (sub !== -1) return { score: 2, indices: Array.from({ length: q.length }, (_, i) => sub + i) };

	const indices: number[] = [];
	let qi = 0;
	for (let i = 0; i < lower.length && qi < q.length; i++) {
		if (lower[i] === q[qi]) {
			indices.push(i);
			qi++;
		}
	}
	if (qi < q.length) return null;
	return { score: 3, indices };
}

export interface RankedDirEntry {
	entry: DirEntry;
	indices: number[];
}

export function filterAndRankDirs(entries: readonly DirEntry[], query: string): RankedDirEntry[] {
	const trimmed = query.trim();
	if (!trimmed) return entries.map((entry) => ({ entry, indices: [] }));
	const matches: { entry: DirEntry; score: number; indices: number[] }[] = [];
	for (const entry of entries) {
		const m = scoreFolderMatch(entry.name, trimmed);
		if (m) matches.push({ entry, score: m.score, indices: m.indices });
	}
	matches.sort(
		(a, b) =>
			a.score - b.score || a.entry.name.length - b.entry.name.length || a.entry.name.localeCompare(b.entry.name),
	);
	return matches.map(({ entry, indices }) => ({ entry, indices }));
}
