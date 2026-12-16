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

export interface PathCrumb {
	/** What the crumb shows: a folder name, a drive ("C:"), "/" or "~" for the home folder. */
	label: string;
	/** The folder the crumb opens. */
	path: string;
}

/**
 * A folder's path as a trail of folders to jump to, starting at the home folder when the path is inside it and at
 * the disk's root otherwise. Understands POSIX and Windows paths, whichever the gateway machine uses.
 */
export function pathCrumbs(path: string, home?: string): PathCrumb[] {
	const windows = /^[A-Za-z]:[\\/]/.test(path) || path.startsWith("\\\\");
	const sep = windows ? "\\" : "/";
	const trim = (value: string) =>
		value.length > 1 && !/^[A-Za-z]:[\\/]$/.test(value) ? value.replace(/[\\/]+$/, "") : value;
	const full = trim(path);
	const same = (a: string, b: string) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
	const base = home ? trim(home) : undefined;
	let crumbs: PathCrumb[];
	let rest: string;
	if (
		base &&
		(same(full, base) ||
			(full.length > base.length && same(full.slice(0, base.length), base) && /[\\/]/.test(full[base.length] ?? "")))
	) {
		crumbs = [{ label: "~", path: base }];
		rest = full.slice(base.length);
	} else if (windows) {
		// A drive ("C:\") or a network share ("\\server\share").
		const root = /^[A-Za-z]:[\\/]/.exec(full)?.[0] ?? /^\\\\[^\\/]+[\\/][^\\/]+/.exec(full)?.[0] ?? full;
		crumbs = [{ label: /^[A-Za-z]:/.test(root) ? root.slice(0, 2) : root, path: root }];
		rest = full.slice(root.length);
	} else {
		crumbs = [{ label: "/", path: "/" }];
		rest = full.slice(1);
	}
	let current = crumbs[0]!.path;
	for (const name of rest.split(/[\\/]+/).filter(Boolean)) {
		current = current.endsWith(sep) ? `${current}${name}` : `${current}${sep}${name}`;
		crumbs.push({ label: name, path: current });
	}
	return crumbs;
}

/** The last part of a path, for naming the folder it points at. */
export function folderName(path: string): string {
	const parts = path.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? path;
}
