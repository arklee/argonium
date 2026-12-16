import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createWorktree, ensureWorktree, settleWorktree } from "./worktrees.ts";

const git = (cwd: string, ...args: string[]) => execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" }).trim();
const repo = () => {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), "argonium-worktree-")));
	git(dir, "init", "--quiet");
	git(dir, "config", "user.email", "test@example.com");
	git(dir, "config", "user.name", "test");
	mkdirSync(join(dir, "src"));
	writeFileSync(join(dir, "src", "a.txt"), "one\n");
	git(dir, "add", ".");
	git(dir, "commit", "--quiet", "-m", "first");
	return dir;
};

describe("subagent worktrees", () => {
	it("refuses a folder that is not a repository with a commit", () => {
		const dir = mkdtempSync(join(tmpdir(), "argonium-worktree-none-"));
		expect(() => createWorktree(dir, "x-1")).toThrow(/not in a git repository/);
	});

	it("makes one from the checked-out commit, out of git's sight, and removes it when nothing changed", () => {
		const dir = repo();
		writeFileSync(join(dir, "uncommitted.txt"), "not carried over\n");
		const made = createWorktree(join(dir, "src"), "fixer-abc123");
		expect(made).toMatchObject({ root: dir, branch: "argonium/fixer-abc123", base: git(dir, "rev-parse", "HEAD") });
		expect(made.cwd).toBe(join(made.path, "src"));
		expect(readFileSync(join(made.cwd, "a.txt"), "utf8")).toBe("one\n");
		expect(existsSync(join(made.path, "uncommitted.txt"))).toBe(false);
		// The project's own status does not show the worktrees.
		expect(git(dir, "status", "--porcelain")).toBe("?? uncommitted.txt");
		expect(settleWorktree(made)).toEqual({ kept: false, uncommitted: 0, commits: 0 });
		expect(existsSync(made.path)).toBe(false);
		expect(git(dir, "branch", "--list", "argonium/*")).toBe("");
	});

	it("keeps one that has changes or commits, and puts back one that was removed", () => {
		const dir = repo();
		const made = createWorktree(dir, "worker-1");
		writeFileSync(join(made.path, "src", "a.txt"), "two\n");
		expect(settleWorktree(made)).toEqual({ kept: true, uncommitted: 1, commits: 0 });
		git(made.path, "commit", "--quiet", "-am", "second");
		expect(settleWorktree(made)).toEqual({ kept: true, uncommitted: 0, commits: 1 });
		expect(readFileSync(join(dir, "src", "a.txt"), "utf8")).toBe("one\n");

		const other = createWorktree(dir, "worker-2");
		settleWorktree(other);
		ensureWorktree(other);
		expect(existsSync(join(other.path, "src", "a.txt"))).toBe(true);
		expect(() => createWorktree(dir, "worker-1")).toThrow(/git could not make the worktree/);
	});
});
