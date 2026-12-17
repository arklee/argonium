import type { FileDiff } from "@argonium/shared";
import { create } from "zustand";
import { createWorkspaceStore, under } from "./workspace";

/** A file shown in the files tab (decisions D22). `target` is passed to fs.readFile as is. */
export interface OpenFile {
	/** Identifies the tab: the same target opened again reuses it. */
	key: string;
	target: string;
	/** The directory `target` resolves against; may differ from the cwd the panel is keyed by. */
	cwd?: string;
	/** `target` is an exact absolute path (from the file tree): fs.readFile parses no anchors or quotes. */
	literal?: boolean;
	/**
	 * The absolute backend path `target` resolved to, as fs.readFile last reported it (tabs are read
	 * when shown, and opening a file shows it). Matches the file tree's paths on rename / delete
	 * whatever form `target` has (relative, `~/…`, with a line anchor).
	 */
	resolved?: string;
	/** Changes to this file known where it was opened from (a tool call or the turn's change list). */
	diffs?: FileDiff[];
	/** Tab to show when opened: "changes" (needs `diffs`) or the file itself (default). */
	view?: "file" | "changes";
	/** Keep Markdown source/preview choice when the workspace moves between panes. */
	preview?: boolean;
	/** Explicit review navigation targets a mapped comment instead of the original link's line. */
	commentId?: string;
	/** Bumped on every open, so opening the same file again scrolls back to its line. */
	nonce: number;
}

interface FileWorkspace {
	/** Open files, in tab order. */
	files: OpenFile[];
	/** Key of the file shown; undefined shows the file tree. */
	active?: string;
	/** Expanded directories of the file tree (backend paths). */
	expanded: string[];
}

const emptyCwd: FileWorkspace = { files: [], expanded: [] };

interface FileActions {
	/** Open or reuse a tab. Navigation between panes belongs to the GUI adapter. */
	openFile(cwd: string, file: Omit<OpenFile, "nonce" | "key">): void;
	closeFile(cwd: string, key: string): void;
	/** Record the absolute path a tab's target resolved to (see OpenFile.resolved). */
	setResolved(cwd: string, key: string, resolved: string): void;
	setFileView(cwd: string, key: string, patch: Pick<OpenFile, "view" | "preview">): void;
	/** Show an open file, or the file tree (undefined). */
	setActiveFile(cwd: string, key: string | undefined): void;
	/** Move an open file tab to another tab's position. */
	reorderFile(cwd: string, fromKey: string, toKey: string): void;
	setExpanded(cwd: string, path: string, expanded: boolean): void;
	collapseAll(cwd: string): void;
	/** A file or directory was renamed / moved from the file tree: follow it in open tabs and expanded dirs. */
	pathMoved(cwd: string, from: string, to: string): void;
	/** A file or directory was deleted from the file tree: close its tabs and forget it. */
	pathRemoved(cwd: string, path: string): void;
}

function fileKey(file: Pick<OpenFile, "cwd" | "target" | "literal">): string {
	// Line anchors belong to the navigation request. Reuse simple tree/chat paths,
	// but never reinterpret a literal filename or rewrite a target sent to the gateway.
	const { target, cwd, literal } = file;
	const anchor = /(?::\d+(?::\d+)?|#L\d+(?:[-–]L?\d+)?(?:C\d+)?)$/i;
	const path = literal ? target : target.replace(anchor, "");
	if (literal && (anchor.test(path) || /%[\da-f]{2}|\s$/i.test(path))) return `literal\0${path}`;
	if (cwd?.startsWith("/") && !/^(?:~|file:)|[%\\]|\s$|(?:^|\/)\.\.(?:\/|$)/i.test(path)) {
		const absolute = path.startsWith("/") ? path : `${cwd}/${path.replace(/^\.\//, "")}`;
		return `path\0${absolute}`;
	}
	return `link\0${cwd ?? ""}\0${path}`;
}

export function fileWorkspace(state: { byCwd: Record<string, FileWorkspace> }, cwd: string): FileWorkspace {
	return state.byCwd[cwd] ?? emptyCwd;
}

let nonce = 0;

export const useFileWorkspace = createWorkspaceStore<FileWorkspace, FileActions>(emptyCwd, (patchCwd) => ({
	openFile(cwd, file) {
		const key = fileKey(file);
		patchCwd(cwd, (current) => {
			const index = current.files.findIndex((x) => x.key === key);
			const previous = current.files[index];
			const opened: OpenFile = {
				resolved: previous?.resolved,
				// Explicit navigation reapplies the backend line target; plain tab switches preserve preview.
				preview: previous?.preview === false ? false : undefined,
				...file,
				key,
				nonce: ++nonce,
			};
			const files = index < 0 ? [...current.files, opened] : current.files.map((x, i) => (i === index ? opened : x));
			return { files, active: key };
		});
	},
	setResolved(cwd, key, resolved) {
		patchCwd(cwd, (current) =>
			current.files.some((x) => x.key === key && x.resolved !== resolved)
				? { files: current.files.map((x) => (x.key === key ? { ...x, resolved } : x)) }
				: {},
		);
	},
	setFileView(cwd, key, patch) {
		patchCwd(cwd, (current) => ({
			files: current.files.map((file) => (file.key === key ? { ...file, ...patch } : file)),
		}));
	},
	closeFile(cwd, key) {
		patchCwd(cwd, (current) => {
			const index = current.files.findIndex((x) => x.key === key);
			if (index < 0) return {};
			const files = current.files.filter((x) => x.key !== key);
			const active = current.active === key ? (files[index] ?? files[index - 1])?.key : current.active;
			return { files, active };
		});
	},
	setActiveFile(cwd, key) {
		patchCwd(cwd, () => ({ active: key }));
	},
	reorderFile(cwd, fromKey, toKey) {
		patchCwd(cwd, (current) => {
			const from = current.files.findIndex((x) => x.key === fromKey);
			const to = current.files.findIndex((x) => x.key === toKey);
			if (from < 0 || to < 0 || from === to) return {};
			const files = [...current.files];
			const [moved] = files.splice(from, 1);
			if (!moved) return {};
			files.splice(to, 0, moved);
			return { files };
		});
	},
	setExpanded(cwd, path, expanded) {
		patchCwd(cwd, (current) => ({
			expanded: expanded
				? [...current.expanded.filter((x) => x !== path), path]
				: current.expanded.filter((x) => x !== path),
		}));
	},
	collapseAll(cwd) {
		patchCwd(cwd, () => ({ expanded: [] }));
	},
	pathMoved(cwd, from, to) {
		const move = (p: string) => (under(p, from) ? to + p.slice(from.length) : p);
		patchCwd(cwd, (current) => {
			let active = current.active;
			const files = new Map<string, OpenFile>();
			for (const file of current.files) {
				const path = file.resolved ?? file.target;
				let next = file;
				if (under(path, from)) {
					const moved = { ...file, target: move(path), resolved: move(path), literal: true };
					next = { ...moved, key: fileKey(moved) };
				}
				// Different line anchors collapse to the same exact path. Keep the active view.
				if (current.active === file.key) active = next.key;
				if (!files.has(next.key) || current.active === file.key) files.set(next.key, next);
			}
			return {
				files: [...files.values()],
				active,
				expanded: current.expanded.map(move),
			};
		});
	},
	pathRemoved(cwd, path) {
		patchCwd(cwd, (current) => {
			const files = current.files.filter((file) => !under(file.resolved ?? file.target, path));
			const active = files.some((file) => file.key === current.active) ? current.active : undefined;
			return {
				files,
				active,
				expanded: current.expanded.filter((p) => !under(p, path)),
			};
		});
	},
}));

// This is a browser preference, not per-directory workspace data. Migrate before the panel rewrites its old key.
const wrapKey = "argon.files.wordWrap";
function readWordWrap() {
	try {
		const saved = localStorage.getItem(wrapKey);
		if (saved !== null) return saved !== "false";
		if (JSON.parse(localStorage.getItem("argon.sidePanel") ?? "{}")?.wordWrap === false) {
			localStorage.setItem(wrapKey, "false");
			return false;
		}
	} catch {
		// Storage may be unavailable.
	}
	return true;
}

export const useFileWordWrap = create<boolean>(() => readWordWrap());

export function toggleWordWrap() {
	const next = !useFileWordWrap.getState();
	useFileWordWrap.setState(next);
	try {
		localStorage.setItem(wrapKey, String(next));
	} catch {
		// Keep the in-memory preference.
	}
}
