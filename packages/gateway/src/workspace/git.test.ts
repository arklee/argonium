import { execFile } from "node:child_process";
import { watch } from "node:fs";
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { GlobalEvent } from "@argonium/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { listDir } from "./fs-api.ts";
import {
	GitWatcher,
	gitCommitDiff,
	gitCommitFiles,
	gitDiff,
	gitEnvironment,
	gitInstalled,
	gitLog,
	gitRepositories,
	gitStatus,
	parseCommitFiles,
	parseGitStatus,
} from "./git.ts";

const exec = promisify(execFile);
const installed = gitInstalled();
// Some sandboxed macOS runners reject native watches asynchronously with EMFILE.
const nativeWatchAvailable = await new Promise<boolean>((accept) => {
	try {
		const watcher = watch(tmpdir());
		const timer = setTimeout(() => {
			watcher.close();
			accept(true);
		}, 50);
		watcher.on("error", () => {
			clearTimeout(timer);
			watcher.close();
			accept(false);
		});
	} catch {
		accept(false);
	}
});
let base: string;
let root: string;
const watchers: GitWatcher[] = [];
async function git(cwd: string, ...args: string[]) {
	return (
		await exec(
			"git",
			[
				"-C",
				cwd,
				"-c",
				"user.name=Argonium Test",
				"-c",
				"user.email=test@example.invalid",
				"-c",
				"commit.gpgsign=false",
				...args,
			],
			{ env: gitEnvironment() },
		)
	).stdout.trim();
}
async function init(path: string) {
	await mkdir(path, { recursive: true });
	await git(path, "init", "-b", "main");
}
async function commit(message = "initial") {
	await git(root, "add", "--all");
	await git(root, "commit", "-m", message);
}
beforeEach(async () => {
	base = await realpath(await mkdtemp(join(tmpdir(), "argonium-git-")));
	root = join(base, "repo");
});
afterEach(async () => {
	for (const watcher of watchers.splice(0)) watcher.dispose();
	vi.unstubAllEnvs();
	vi.useRealTimers();
	await rm(base, { recursive: true, force: true });
});

describe.skipIf(!installed)("Git read APIs", () => {
	beforeEach(async () => init(root));
	it("filters tree entries and keeps legacy folder-picker behavior", async () => {
		await writeFile(join(root, ".gitignore"), "ignored/\n*.tmp\n");
		for (const name of ["ignored", "node_modules", "visible", ".config"]) await mkdir(join(root, name));
		for (const name of [".env", "a.txt", "a.tmp"]) await writeFile(join(root, name), "text");
		const tree = await listDir(root, false, true);
		expect(tree.entries.map((e) => e.name)).toEqual([".config", "visible", ".env", ".gitignore", "a.txt"]);
		expect((await listDir(root, true)).entries.map((e) => e.name)).toEqual(["ignored", "node_modules", "visible"]);
		expect(await listDir(root, false, true, 2)).toMatchObject({ entries: tree.entries.slice(0, 2), truncated: true });
	});
	it("includes and marks ignored files and directories when requested", async () => {
		await writeFile(join(root, ".gitignore"), ".env\nignored/\nnode_modules/\n*.tmp\n");
		for (const name of ["ignored", "node_modules", "visible"]) await mkdir(join(root, name));
		for (const name of [".env", "a.tmp", "a.txt"]) await writeFile(join(root, name), "text");
		await writeFile(join(root, "ignored", "child.txt"), "text");
		const tree = await listDir(root, false, true, undefined, false, true);
		expect(tree.entries.map((e) => e.name)).toEqual([
			"ignored",
			"node_modules",
			"visible",
			".env",
			".gitignore",
			"a.tmp",
			"a.txt",
		]);
		expect(tree.entries.filter((e) => e.ignored).map((e) => e.name)).toEqual([
			"ignored",
			"node_modules",
			".env",
			"a.tmp",
		]);
		expect((await listDir(join(root, "ignored"), false, true, undefined, false, true)).entries).toEqual([
			{ name: "child.txt", path: join(root, "ignored", "child.txt"), isDir: false, ignored: true },
		]);
		expect(await listDir(root, false, true, 2, false, true)).toMatchObject({
			entries: tree.entries.slice(0, 2),
			truncated: true,
		});
		expect((await listDir(root, false, false, undefined, false, true)).entries.some((e) => e.ignored)).toBe(false);
	});
	it("finds containing and nested repositories within two levels, including inside found repos", async () => {
		await init(join(root, "one"));
		await init(join(root, "one", "two"));
		await init(join(root, "one", "two", "three"));
		await init(join(root, ".hidden"));
		await init(join(root, "node_modules", "pkg"));
		await init(join(root, "ignored"));
		await writeFile(join(root, ".gitignore"), "ignored/\n");
		expect((await gitRepositories({ cwd: root })).repositories).toEqual([{ root, label: "", containsCwd: true }]);
		expect(
			(await gitRepositories({ cwd: root, scanSubdirs: true })).repositories.map((r) => [r.label, r.containsCwd]),
		).toEqual([
			["", true],
			["one", false],
			["one/two", false],
		]);
		await mkdir(join(root, "src"));
		expect((await gitRepositories({ cwd: join(root, "src") })).repositories).toEqual([
			{ root, label: "", containsCwd: true },
		]);
	});
	it("caps repository scans", async () => {
		for (let i = 0; i < 21; i++) await init(join(base, `nested${i}`));
		expect((await gitRepositories({ cwd: base })).repositories).toEqual([]);
		const result = await gitRepositories({ cwd: base, scanSubdirs: true });
		expect(result.repositories).toHaveLength(20);
		expect(result.truncated).toBe(true);
	});
	it("handles unborn, staged, unstaged, untracked, renames, and detached HEAD", async () => {
		expect(await gitStatus({ repoRoot: root })).toMatchObject({ root, branch: "main", files: [] });
		expect((await gitStatus({ repoRoot: root })).head).toBeUndefined();
		await writeFile(join(root, "old.txt"), "original\n");
		await writeFile(join(root, "edit.txt"), "base\n");
		await commit();
		await rename(join(root, "old.txt"), join(root, "new name.txt"));
		await git(root, "add", "--all");
		await writeFile(join(root, "edit.txt"), "staged\n");
		await git(root, "add", "edit.txt");
		await writeFile(join(root, "edit.txt"), "working\n");
		await writeFile(join(root, "untracked"), "new\n");
		await init(join(root, "nested"));
		const status = await gitStatus({ repoRoot: root });
		expect(status.head).toHaveLength(7);
		expect(status.files).toEqual([
			{ path: "edit.txt", staged: "modified", unstaged: "modified" },
			{ path: "new name.txt", origPath: "old.txt", staged: "renamed" },
			{ path: "untracked", untracked: true },
		]);
		await git(root, "checkout", "--detach");
		expect((await gitStatus({ repoRoot: root })).branch).toBeUndefined();
	});
	it("reports merge conflict and linked worktree metadata", async () => {
		await writeFile(join(root, "a"), "base\n");
		await commit();
		await git(root, "checkout", "-b", "other");
		await writeFile(join(root, "a"), "other\n");
		await commit("other");
		await git(root, "checkout", "main");
		await writeFile(join(root, "a"), "main\n");
		await commit("main");
		await git(root, "merge", "other").catch(() => {});
		expect(await gitStatus({ repoRoot: root })).toMatchObject({
			operation: "merge",
			files: [{ path: "a", conflicted: true }],
		});
		const linked = join(base, "linked");
		await git(root, "worktree", "add", "-b", "linked", linked);
		expect((await gitStatus({ repoRoot: linked })).worktreeOf).toBe(root);
	});
	it("caps status after sorting", async () => {
		await Promise.all(
			Array.from({ length: 2001 }, (_, i) => writeFile(join(root, `file-${String(i).padStart(4, "0")}`), "")),
		);
		const result = await gitStatus({ repoRoot: root });
		expect(result.files).toHaveLength(2000);
		expect(result.truncated).toBe(true);
		expect(result.files[0]?.path).toBe("file-0000");
	});
	it("returns tracked, staged and untracked full patches with literal path filtering", async () => {
		await writeFile(join(root, "a"), "base\n");
		await writeFile(join(root, "[a]"), "literal\n");
		await commit();
		await writeFile(join(root, "a"), "staged\n");
		await git(root, "add", "a");
		await writeFile(join(root, "a"), "working\n");
		await writeFile(join(root, "[a]"), "changed\n");
		await writeFile(join(root, "new 空 格.txt"), "new\n");
		const work = await gitDiff({ repoRoot: root });
		expect(work.diffs.map((d) => d.path)).toEqual(["[a]", "a", "new 空 格.txt"]);
		expect(work.diffs[1]?.diff).toContain("+working");
		const staged = await gitDiff({ repoRoot: root, staged: true });
		expect(staged.diffs).toHaveLength(1);
		expect(staged.diffs[0]?.diff).toContain("+staged");
		const filtered = await gitDiff({ repoRoot: root, path: "[a]" });
		expect(filtered.diffs.map((d) => d.path)).toEqual(["[a]"]);
		expect((await gitDiff({ repoRoot: root, path: "new 空 格.txt" })).diffs[0]?.diff).toContain("--- /dev/null");
	});
	it.skipIf(process.platform === "win32")(
		"decodes quoted filenames and handles deletions, renames and binary patches",
		async () => {
			for (const name of ["delete", "old", 'quote"\t中']) await writeFile(join(root, name), "old\n");
			await commit();
			await rm(join(root, "delete"));
			await git(root, "mv", "old", "new");
			await writeFile(join(root, 'quote"\t中'), "new\n");
			await writeFile(join(root, "binary"), Buffer.from([0, 1, 2]));
			expect((await gitDiff({ repoRoot: root })).diffs.map((d) => d.path)).toEqual(["delete", 'quote"\t中', "binary"]);
			expect((await gitDiff({ repoRoot: root, staged: true })).diffs[0]?.path).toBe("new");
		},
	);
	it("bounds per-file and whole-response diff output", async () => {
		await writeFile(join(root, "large"), "x\n".repeat(600_000));
		const large = await gitDiff({ repoRoot: root });
		expect(large.truncated).toBe(true);
		expect(large.diffs[0]?.diff).toBe("Diff exceeds 1 MiB and was omitted.\n");
		await writeFile(join(root, "large"), "x\n".repeat(3_000_000));
		const huge = await gitDiff({ repoRoot: root });
		expect(huge.truncated).toBe(true);
		expect(huge.diffs[0]?.diff).toBe("Diff exceeds 1 MiB and was omitted.\n");
	});
	it("keeps binary paths containing diff header separators intact", async () => {
		await mkdir(join(root, "space b"));
		await writeFile(join(root, "space b", "file"), Buffer.from([0, 1]));
		await commit();
		await writeFile(join(root, "space b", "file"), Buffer.from([0, 2]));
		expect((await gitDiff({ repoRoot: root })).diffs[0]?.path).toBe("space b/file");
	});
	it("keeps tree browsing available without git", async () => {
		await writeFile(join(root, ".env"), "");
		vi.stubEnv("PATH", "");
		expect((await listDir(root, false, true)).entries.map((entry) => entry.name)).toEqual([".env"]);
	});
	it("rejects path escapes, invalid roots and log cursors", async () => {
		for (const path of ["../escape", "a/../b", "/absolute", "C:\\escape", ":(glob)**/../x"])
			await expect(gitDiff({ repoRoot: root, path })).rejects.toMatchObject({ code: "bad_request" });
		await mkdir(join(root, "sub"));
		await expect(gitStatus({ repoRoot: join(root, "sub") })).rejects.toMatchObject({ code: "not_found" });
		await expect(gitLog({ repoRoot: root, before: "--all" })).rejects.toMatchObject({ code: "bad_request" });
	});
	it("paginates commits and returns an empty log on unborn HEAD", async () => {
		expect(await gitLog({ repoRoot: root })).toEqual({ commits: [], hasMore: false });
		for (const message of ["first", "second", "third"]) {
			await writeFile(join(root, "a"), message);
			await commit(message);
		}
		const first = await gitLog({ repoRoot: root, limit: 2 });
		expect(first.commits.map((c) => c.subject)).toEqual(["third", "second"]);
		expect(first.hasMore).toBe(true);
		expect(first.commits[0]?.refs).toContain("HEAD -> main");
		expect(first.commits[0]?.authoredAt).toBeGreaterThan(0);
		const next = await gitLog({ repoRoot: root, limit: 2, before: first.commits[1]?.hash });
		expect(next.commits.map((c) => c.subject)).toEqual(["first"]);
		expect(next.hasMore).toBe(false);
	});
	it("follows file history and paginates across renames", async () => {
		await writeFile(join(root, "old name"), "initial\n");
		await commit("initial file");
		const initial = await git(root, "rev-parse", "HEAD");
		await rename(join(root, "old name"), join(root, "new name"));
		await commit("rename file");
		const renamed = await git(root, "rev-parse", "HEAD");
		await writeFile(join(root, "new name"), "changed\n");
		await commit("edit file");
		const history = await gitLog({ repoRoot: root, path: "new name" });
		expect(history.commits.map((c) => [c.subject, c.path])).toEqual([
			["edit file", "new name"],
			["rename file", "new name"],
			["initial file", "old name"],
		]);
		expect((await gitLog({ repoRoot: root, path: join(root, "new name") })).commits).toEqual(history.commits);
		if (process.platform !== "win32") {
			await symlink(root, join(base, "link"));
			expect((await gitLog({ repoRoot: root, path: join(base, "link", "new name") })).commits).toEqual(history.commits);
		}
		await expect(gitLog({ repoRoot: root, path: join(base, "outside") })).rejects.toMatchObject({
			code: "bad_request",
		});
		let before: string | undefined;
		for (const expected of history.commits) {
			const page = await gitLog({ repoRoot: root, path: "new name", limit: 1, before });
			expect(page.commits).toEqual([expected]);
			before = expected.hash;
		}
		expect((await gitLog({ repoRoot: root })).commits.every((c) => !("path" in c))).toBe(true);
		const diff = await gitCommitDiff({ repoRoot: root, hash: renamed, path: "new name" });
		expect(diff.diffs).toHaveLength(1);
		expect(diff.diffs[0]?.diff).toContain("rename from old name");
		expect((await gitCommitDiff({ repoRoot: root, hash: initial, path: "old name" })).diffs[0]?.diff).toContain(
			"+initial",
		);
	});
	it("includes commit body only when non-empty in both repo and file logs", async () => {
		await writeFile(join(root, "a"), "1\n");
		await commit("single line");
		await writeFile(join(root, "a"), "2\n");
		await commit("multi line\n\nline one\nline two\n");
		const repoLog = await gitLog({ repoRoot: root });
		expect(repoLog.commits.map((c) => ({ subject: c.subject, body: c.body }))).toEqual([
			{ subject: "multi line", body: "line one\nline two" },
			{ subject: "single line", body: undefined },
		]);
		expect("body" in repoLog.commits[1]!).toBe(false);
		const fileLog = await gitLog({ repoRoot: root, path: "a" });
		expect(fileLog.commits.map((c) => ({ subject: c.subject, body: c.body }))).toEqual([
			{ subject: "multi line", body: "line one\nline two" },
			{ subject: "single line", body: undefined },
		]);
		expect("body" in fileLog.commits[1]!).toBe(false);
	});
	it("ignores inherited Git repository overrides", async () => {
		vi.stubEnv("GIT_DIR", join(base, "missing"));
		vi.stubEnv("GIT_WORK_TREE", base);
		vi.stubEnv("GIT_INDEX_FILE", join(base, "index"));
		expect((await gitStatus({ repoRoot: root })).root).toBe(root);
	});
	it.skipIf(!nativeWatchAvailable)("watches atomic metadata replacement", async () => {
		const events: GlobalEvent[] = [];
		const watcher = new GitWatcher((event) => events.push(event));
		watchers.push(watcher);
		await gitStatus({ repoRoot: root }, watcher);
		await writeFile(join(root, ".git", "HEAD.next"), "ref: refs/heads/next\n");
		await rename(join(root, ".git", "HEAD.next"), join(root, ".git", "HEAD"));
		await vi.waitFor(() => expect(events).toContainEqual({ type: "git_changed", repoRoot: root }), { timeout: 2000 });
	});
	it("refreshes idle deadlines and only notifies repositories at, above or below the session cwd", async () => {
		vi.useFakeTimers();
		const events: GlobalEvent[] = [];
		const watcher = new GitWatcher((event) => events.push(event), 100, 10);
		watchers.push(watcher);
		// Missing metadata also exercises synchronous watch failure without relying on native watches.
		watcher.refresh(root, join(base, "missing"));
		await vi.advanceTimersByTimeAsync(80);
		watcher.refresh(root, join(base, "missing"));
		await vi.advanceTimersByTimeAsync(30);
		await watcher.turnEnded(join(base, "unrelated"));
		await vi.advanceTimersByTimeAsync(10);
		expect(events).toEqual([]);
		// A cwd above the repository (a directory of several repositories) counts too.
		await watcher.turnEnded(base);
		await vi.advanceTimersByTimeAsync(10);
		expect(events).toEqual([{ type: "git_changed", repoRoot: root }]);
		events.length = 0;
		await watcher.turnEnded(root);
		await vi.advanceTimersByTimeAsync(10);
		expect(events).toEqual([{ type: "git_changed", repoRoot: root }]);
		await vi.advanceTimersByTimeAsync(60);
		events.length = 0;
		await watcher.turnEnded(root);
		await vi.advanceTimersByTimeAsync(10);
		expect(events).toEqual([]);
	});
	it("debounces turn completion, expires idle repos and cleans up on shutdown", async () => {
		const events: GlobalEvent[] = [];
		const watcher = new GitWatcher((event) => events.push(event), 200, 20);
		watchers.push(watcher);
		await gitStatus({ repoRoot: root }, watcher);
		events.length = 0;
		await watcher.turnEnded(root);
		await watcher.turnEnded(root);
		await vi.waitFor(() => expect(events).toEqual([{ type: "git_changed", repoRoot: root }]));
		await new Promise((done) => setTimeout(done, 250));
		events.length = 0;
		await watcher.turnEnded(root);
		await new Promise((done) => setTimeout(done, 40));
		expect(events).toEqual([]);
		await gitStatus({ repoRoot: root }, watcher);
		await watcher.turnEnded(root);
		watcher.dispose();
		await new Promise((done) => setTimeout(done, 40));
		expect(events).toEqual([]);
	});
});

it("tree mode works outside a repository", async () => {
	await mkdir(join(base, "node_modules"));
	await writeFile(join(base, ".env"), "");
	expect((await listDir(base, false, true)).entries.map((e) => e.name)).toEqual([".env"]);
});
it("parses upstream counts and submodules", () => {
	expect(
		parseGitStatus(
			"root",
			"# branch.head main\0# branch.ab +2 -3\0# branch.upstream origin/main\0" +
				"1 .M S.M. 160000 160000 160000 abc abc sub\0",
		),
	).toMatchObject({
		branch: "main",
		ahead: 2,
		behind: 3,
		upstream: "origin/main",
		files: [{ path: "sub", unstaged: "modified", submodule: true }],
	});
});

describe.skipIf(!installed)("historical commit diffs", () => {
	it("reads root and later commits without including working tree changes", async () => {
		await init(root);
		await writeFile(join(root, "first.txt"), "old\n");
		await commit();
		const initial = await git(root, "rev-parse", "HEAD");
		const first = await gitCommitDiff({ repoRoot: root, hash: initial });
		expect(first.parent).toBeUndefined();
		expect(await gitCommitFiles({ repoRoot: root, hash: initial })).toMatchObject({
			files: [{ path: "first.txt", kind: "added", added: 1 }],
		});
		expect(first.diffs[0]).toMatchObject({ path: "first.txt", diff: expect.stringContaining("+old") });
		await rename(join(root, "first.txt"), join(root, "renamed.txt"));
		await writeFile(join(root, "binary.dat"), Buffer.from([0, 1, 2]));
		await commit("rename and binary");
		const hash = await git(root, "rev-parse", "HEAD");
		await writeFile(join(root, "renamed.txt"), "uncommitted secret\n");
		const result = await gitCommitDiff({ repoRoot: root, hash });
		expect(result.parent).toBe(initial);
		expect(await gitCommitFiles({ repoRoot: root, hash })).toMatchObject({
			parent: initial,
			files: [
				{ path: "binary.dat", binary: true },
				{ path: "renamed.txt", kind: "renamed", origPath: "first.txt", added: 0, removed: 0 },
			],
		});
		expect(result.diffs.map((d) => d.path).sort()).toEqual(["binary.dat", "renamed.txt"]);
		expect(result.diffs.find((d) => d.path === "renamed.txt")?.diff).toContain("rename from first.txt");
		expect(JSON.stringify(result)).not.toContain("uncommitted secret");
		await rm(join(root, "renamed.txt"));
		await commit("delete");
		const deletion = await gitCommitDiff({ repoRoot: root, hash: await git(root, "rev-parse", "HEAD") });
		expect(deletion.diffs[0]?.path).toBe("renamed.txt");
		expect(deletion.diffs[0]?.diff).toContain("-old");
	});
	it("compares merges to the first parent and handles empty commits", async () => {
		await init(root);
		await writeFile(join(root, "base"), "base\n");
		await commit();
		await git(root, "checkout", "-b", "topic");
		await writeFile(join(root, "topic"), "topic\n");
		await commit("topic");
		await git(root, "checkout", "main");
		await writeFile(join(root, "main"), "main\n");
		await commit("main");
		const parent = await git(root, "rev-parse", "HEAD");
		await git(root, "merge", "--no-ff", "topic", "-m", "merge");
		const result = await gitCommitDiff({ repoRoot: root, hash: await git(root, "rev-parse", "HEAD") });
		expect(result.parent).toBe(parent);
		expect(await gitCommitFiles({ repoRoot: root, hash: result.hash })).toMatchObject({
			parent,
			files: [{ path: "topic" }],
		});
		expect(result.diffs.map((d) => d.path)).toEqual(["topic"]);
		await git(root, "commit", "--allow-empty", "-m", "empty");
		expect((await gitCommitDiff({ repoRoot: root, hash: await git(root, "rev-parse", "HEAD") })).diffs).toEqual([]);
	});
	it("keeps embedded tabs and newlines and drops truncated records", () => {
		const path = "odd\tname\n";
		expect(parseCommitFiles(`M\0${path}\0A\0partial`, `2\t1\t${path}\0`)).toMatchObject({
			files: [{ path, added: 2, removed: 1 }],
			truncated: true,
		});
	});
	it.skipIf(process.platform === "win32")("pairs NUL-separated rename counts with the single-path patch", async () => {
		await init(root);
		const source = "from\tname";
		const path = "to\nname";
		await writeFile(join(root, source), "one\ntwo\nthree\n");
		await commit();
		await rename(join(root, source), join(root, path));
		await writeFile(join(root, path), "one\ntwo\nfour\n");
		await commit("rename");
		const hash = await git(root, "rev-parse", "HEAD");
		const listing = await gitCommitFiles({ repoRoot: root, hash });
		expect(listing.files).toEqual([{ kind: "renamed", path, origPath: source, binary: false, added: 1, removed: 1 }]);
		expect(listing.truncated).toBeUndefined();
		const patch = await gitCommitDiff({ repoRoot: root, hash, path });
		expect(patch.diffs).toEqual([{ path, diff: expect.stringContaining("+four") }]);
	});
	it("bounds manifest rows and discards an incomplete numstat rename", () => {
		const result = parseCommitFiles("A\0a\0".repeat(10_001), "1\t0\ta\0".repeat(10_001));
		expect(result.files).toHaveLength(10_000);
		expect(result.truncated).toBe(true);
		expect(parseCommitFiles("R100\0old\0new\0", "0\t0\t\0old\0new")).toEqual({ files: [], truncated: true });
	});
	it("rejects revision expressions and missing hashes, and bounds large patches", async () => {
		await init(root);
		await expect(gitCommitFiles({ repoRoot: root, hash: "HEAD~1" })).rejects.toMatchObject({ code: "bad_request" });
		await expect(gitCommitFiles({ repoRoot: root, hash: "deadbeef" })).rejects.toMatchObject({ code: "not_found" });
		await expect(gitCommitDiff({ repoRoot: root, hash: "--output=bad" })).rejects.toMatchObject({
			code: "bad_request",
		});
		await expect(gitCommitDiff({ repoRoot: root, hash: "HEAD~1" })).rejects.toMatchObject({ code: "bad_request" });
		await expect(gitCommitDiff({ repoRoot: root, hash: "deadbeef" })).rejects.toMatchObject({ code: "not_found" });
		await writeFile(join(root, "large"), "line\n".repeat(250_000));
		await commit();
		const result = await gitCommitDiff({ repoRoot: root, hash: await git(root, "rev-parse", "HEAD") });
		expect(result.truncated).toBe(true);
		expect(result.diffs[0]?.diff).toContain("omitted");
	});
});
