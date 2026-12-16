/**
 * A git worktree of its own for a subagent that changes files while others do: its edits cannot collide with theirs,
 * and come back as a branch.
 *
 * The worktree is made inside the project, under `.argonium/worktrees/`, so everything that may write in the project
 * may write there and nothing else widens; the folder is kept out of git's sight through the repository's own exclude
 * file, not the project's `.gitignore`. It starts from the commit that is checked out: what is not committed in the
 * project is not in it. When the subagent ends having changed nothing, worktree and branch are removed; otherwise both
 * stay for whoever asked to look at, merge or drop.
 */

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

export interface Worktree {
	/** The project's repository root. */
	root: string;
	/** Where the worktree is. */
	path: string;
	/** The folder in it that matches the session's folder: where the subagent works. */
	cwd: string;
	branch: string;
	/** The commit it started from. */
	base: string;
}

const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const EXCLUDE = ".argonium/worktrees/";

/** Make a worktree for `name` from what is checked out in `cwd`. Throws where that cannot be done, saying why. */
export function createWorktree(cwd: string, name: string): Worktree {
	let root: string;
	let base: string;
	try {
		root = git(cwd, "rev-parse", "--show-toplevel");
		base = git(cwd, "rev-parse", "HEAD");
	} catch {
		throw new Error("this folder is not in a git repository with a commit");
	}
	const path = join(root, ".argonium", "worktrees", name);
	const branch = `argonium/${name}`;
	const common = git(cwd, "rev-parse", "--git-common-dir");
	const info = join(isAbsolute(common) ? common : resolve(cwd, common), "info");
	const exclude = join(info, "exclude");
	const listed = existsSync(exclude) && readFileSync(exclude, "utf8").split(/\r?\n/).includes(EXCLUDE);
	if (!listed) {
		mkdirSync(info, { recursive: true });
		appendFileSync(exclude, `\n${EXCLUDE}\n`);
	}
	mkdirSync(join(root, ".argonium", "worktrees"), { recursive: true });
	try {
		git(root, "worktree", "add", "--quiet", "-b", branch, path, base);
	} catch (error) {
		throw new Error(
			`git could not make the worktree: ${String((error as { stderr?: unknown }).stderr ?? error).trim()}`,
		);
	}
	return { root, path, cwd: join(path, relative(root, resolve(cwd))), branch, base };
}

/** Put back a worktree that was removed when its subagent last ended, for one that is given more to do. */
export function ensureWorktree(worktree: Worktree): void {
	if (existsSync(worktree.path)) return;
	const exists = (() => {
		try {
			git(worktree.root, "rev-parse", "--verify", "--quiet", `refs/heads/${worktree.branch}`);
			return true;
		} catch {
			return false;
		}
	})();
	git(worktree.root, "worktree", "prune");
	if (exists) git(worktree.root, "worktree", "add", "--quiet", worktree.path, worktree.branch);
	else git(worktree.root, "worktree", "add", "--quiet", "-b", worktree.branch, worktree.path, "HEAD");
}

/** What the subagent left in its worktree; with nothing left, worktree and branch are removed. */
export function settleWorktree(worktree: Worktree): { kept: boolean; uncommitted: number; commits: number } {
	if (!existsSync(worktree.path)) return { kept: false, uncommitted: 0, commits: 0 };
	try {
		const status = git(worktree.path, "status", "--porcelain");
		const uncommitted = status ? status.split("\n").length : 0;
		const commits = Number(git(worktree.path, "rev-list", "--count", `${worktree.base}..HEAD`)) || 0;
		if (uncommitted > 0 || commits > 0) return { kept: true, uncommitted, commits };
		git(worktree.root, "worktree", "remove", "--force", worktree.path);
		git(worktree.root, "branch", "-D", "--quiet", worktree.branch);
		return { kept: false, uncommitted: 0, commits: 0 };
	} catch {
		// Left as it is: better a worktree too many than work lost.
		return { kept: true, uncommitted: 0, commits: 0 };
	}
}
