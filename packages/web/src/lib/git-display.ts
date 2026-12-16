import type { FileDiff, GitChangeKind, GitFileStatus, GitStatus } from "@argonium/shared";
import { shallow } from "zustand/vanilla/shallow";
import { unifiedToDisplay } from "./unified-diff";

export interface WorkTarget {
	source: "work";
	key: string;
	repoRoot: string;
	file: GitFileStatus;
	staged: boolean;
	kind: GitChangeKind | "untracked" | undefined;
	group: "conflicted" | "staged" | "unstaged" | "untracked";
}

/** One navigation order for the entire repository, including rows outside the virtual viewport. */
export function workTargets({ root, files }: GitStatus) {
	const targets: WorkTarget[] = [];
	const groups: { id: WorkTarget["group"]; start: number; count: number }[] = [];
	for (const group of ["conflicted", "staged", "unstaged", "untracked"] as const) {
		const start = targets.length;
		for (const file of files) {
			if (!file[group] || (file.conflicted && group !== "conflicted")) continue;
			const staged = group === "staged";
			targets.push({
				source: "work",
				key: JSON.stringify([root, group, file.path]),
				repoRoot: root,
				file,
				staged,
				group,
				kind: group === "untracked" ? "untracked" : staged ? file.staged : file.unstaged,
			});
		}
		if (targets.length > start) groups.push({ id: group, start, count: targets.length - start });
	}
	return { targets, groups };
}

/** Review line numbers must match whether a patch came from a listing, a path read or file history. */
export function displayCommitDiff(raw: FileDiff): FileDiff {
	return { ...raw, diff: unifiedToDisplay(raw.diff) || raw.diff };
}

/** Polls return fresh objects even when the working-tree rows and their diff targets are unchanged. */
export function sameChanges(a: GitStatus, b: GitStatus): boolean {
	return (
		a === b ||
		(a.root === b.root &&
			a.truncated === b.truncated &&
			a.files.length === b.files.length &&
			a.files.every((file, i) => shallow(file, b.files[i])))
	);
}

export type RefBadge =
	| { kind: "branch"; name: string; head: boolean; synced?: string }
	| { kind: "remote"; name: string }
	| { kind: "tag"; name: string }
	| { kind: "head" };

/**
 * Remote names among `git log --decorate` refs: "origin" and "upstream", the prefix of any "<remote>/HEAD"
 * and of the current upstream. A branch called "codex/x" stays local unless "codex" shows up as a remote.
 */
export function remoteNames(refLists: readonly (readonly string[] | undefined)[], upstream?: string): Set<string> {
	const out = new Set(["origin", "upstream"]);
	for (const refs of refLists)
		for (const ref of refs ?? []) {
			const match = /^([^\s/]+)\/HEAD$/.exec(ref);
			if (match?.[1]) out.add(match[1]);
		}
	const slash = upstream?.indexOf("/") ?? -1;
	if (upstream && slash > 0) out.add(upstream.slice(0, slash));
	return out;
}

/**
 * Turn decorate strings ("HEAD -> main", "origin/main", "origin/HEAD", "tag: v1") into badges, VS Code style:
 * "<remote>/HEAD" is dropped and a remote branch with the same name as a local one on the same commit
 * folds into it (`synced`). Order: branches (HEAD's first), remotes, tags.
 */
export function refBadges(refs: readonly string[] | undefined, remotes: ReadonlySet<string>): RefBadge[] {
	if (!refs?.length) return [];
	const branches: Extract<RefBadge, { kind: "branch" }>[] = [];
	const remoteRefs: string[] = [];
	const tags: RefBadge[] = [];
	let detached = false;
	for (const ref of refs) {
		if (ref === "HEAD") detached = true;
		else if (ref.startsWith("HEAD -> ")) branches.unshift({ kind: "branch", name: ref.slice(8), head: true });
		else if (ref.startsWith("tag: ")) tags.push({ kind: "tag", name: ref.slice(5) });
		else {
			const slash = ref.indexOf("/");
			if (slash > 0 && remotes.has(ref.slice(0, slash))) {
				if (ref.slice(slash + 1) !== "HEAD") remoteRefs.push(ref);
			} else branches.push({ kind: "branch", name: ref, head: false });
		}
	}
	const remotesLeft: RefBadge[] = [];
	for (const ref of remoteRefs) {
		const local = branches.find((b) => !b.synced && b.name === ref.slice(ref.indexOf("/") + 1));
		if (local) local.synced = ref;
		else remotesLeft.push({ kind: "remote", name: ref });
	}
	return [...(detached ? [{ kind: "head" } as const] : []), ...branches, ...remotesLeft, ...tags];
}

export interface CommitFileInfo {
	kind: GitChangeKind;
	origPath?: string;
}

/** Change kind of one file in a `git diff`/`git show` patch, from its extended header lines. */
export function commitFileInfo(diff: string): CommitFileInfo {
	const end = diff.search(/^(@@|Binary files|GIT binary patch)/m);
	const header = end < 0 ? diff : diff.slice(0, end);
	if (/^new file mode /m.test(header)) return { kind: "added" };
	if (/^deleted file mode /m.test(header)) return { kind: "deleted" };
	const rename = /^rename from (.*)$/m.exec(header);
	if (rename) return { kind: "renamed", origPath: rename[1] };
	const copy = /^copy from (.*)$/m.exec(header);
	if (copy) return { kind: "copied", origPath: copy[1] };
	return { kind: "modified" };
}

/** "dir/sub/name.ts" → ["name.ts", "dir/sub"]. */
export function splitPath(path: string): [name: string, dir: string] {
	const slash = path.lastIndexOf("/");
	return slash < 0 ? [path, ""] : [path.slice(slash + 1), path.slice(0, slash)];
}
