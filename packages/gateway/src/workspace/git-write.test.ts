import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { gitEnvironment, gitInstalled, gitStatus } from "./git.ts";
import { gitWrite } from "./git-write.ts";

const exec = promisify(execFile);
let root: string;

async function git(...args: string[]) {
	return (await exec("git", ["-C", root, ...args], { env: gitEnvironment() })).stdout.trim();
}

async function request() {
	const { revision } = await gitStatus({ repoRoot: root });
	expect(revision).toBeTruthy();
	return { sessionId: "test", repoRoot: root, revision: revision! };
}

async function change(action: "stage" | "unstage", ...paths: string[]) {
	return gitWrite({ ...(await request()), action, paths });
}

async function initial() {
	await writeFile(join(root, "a"), "base\n");
	await writeFile(join(root, "b"), "other\n");
	await git("add", "a", "b");
	await git("commit", "-m", "initial");
}

async function partial() {
	await initial();
	await writeFile(join(root, "a"), "index\n");
	await git("add", "a");
	await writeFile(join(root, "a"), "working\n");
}

describe.skipIf(!gitInstalled())("Git write API", () => {
	beforeEach(async () => {
		root = await realpath(await mkdtemp(join(tmpdir(), "argonium-git-write-")));
		await git("init", "-b", "main");
		await git("config", "user.name", "Argonium Test");
		await git("config", "user.email", "test@example.invalid");
		await git("config", "commit.gpgsign", "false");
		await git("config", "core.hooksPath", join(root, ".git", "test-hooks"));
	});

	afterEach(async () => {
		await rm(root, { recursive: true, force: true });
	});

	it("stages only selected modifications and deletions", async () => {
		await initial();
		await writeFile(join(root, "a"), "changed\n");
		await rm(join(root, "b"));
		await writeFile(join(root, "new"), "untracked\n");
		await change("stage", "a", "b");
		expect(await git("diff", "--cached", "--name-status")).toBe("M\ta\nD\tb");
		expect(await git("show", ":a")).toBe("changed");
		await change("unstage", "b");
		expect(await git("diff", "--cached", "--name-only")).toBe("a");
		expect(await git("diff", "--name-status")).toBe("D\tb");
	});

	it("unstages a partially staged path without changing the worktree or other index entries", async () => {
		await partial();
		await writeFile(join(root, "b"), "keep\n");
		await git("add", "b");
		await change("unstage", "a");
		expect(await git("show", ":a")).toBe("base");
		expect(await git("show", ":b")).toBe("keep");
		expect(await readFile(join(root, "a"), "utf8")).toBe("working\n");
	});

	it("commits exactly the index, including only the staged version of a partially staged path", async () => {
		await partial();
		await writeFile(join(root, "b"), "not staged\n");
		await writeFile(join(root, "new"), "untracked\n");
		const tree = await git("write-tree");
		const message = "selected changes\n\nbody";
		await gitWrite({ ...(await request()), action: "commit", message });
		expect(await git("rev-parse", "HEAD^{tree}")).toBe(tree);
		expect(await git("log", "-1", "--format=%B")).toBe(message);
		expect(await git("diff", "--cached")).toBe("");
		expect(await readFile(join(root, "a"), "utf8")).toBe("working\n");
		expect(await git("diff", "--name-only")).toBe("a\nb");
		expect(await readFile(join(root, "new"), "utf8")).toBe("untracked\n");
	});

	it("stages and unstages both sides of a rename", async () => {
		await initial();
		await rename(join(root, "a"), join(root, "new name"));
		await change("stage", "a", "new name");
		expect(await git("diff", "--cached", "-M", "--name-status")).toBe("R100\ta\tnew name");
		await change("unstage", "a", "new name");
		expect(await git("diff", "--cached")).toBe("");
		expect(await git("diff", "--name-status")).toBe("D\ta");
		expect(await readFile(join(root, "new name"), "utf8")).toBe("base\n");
	});

	it("unstages new files before the first commit without removing them", async () => {
		await writeFile(join(root, "a"), "first\n");
		await writeFile(join(root, "b"), "second\n");
		await change("stage", "a", "b");
		await change("unstage", "b");
		await gitWrite({ ...(await request()), action: "commit", message: "first" });
		expect(await git("ls-tree", "--name-only", "HEAD")).toBe("a");
		expect(await git("show", "HEAD:a")).toBe("first");
		expect(await git("status", "--porcelain")).toBe("?? b");
	});

	it("treats options, pathspecs and whitespace as literal filenames", async () => {
		const paths = ["--all", "[a]", "空 格"];
		if (process.platform !== "win32") paths.push(":(glob)*", "tab\tline\nbreak");
		for (const name of [...paths, "a"]) await writeFile(join(root, name), "text\n");
		await change("stage", ...paths);
		expect(await git("ls-files", "-z")).toBe(`${paths.sort().join("\0")}\0`);
		await git("add", "a");
		await change("unstage", ...paths);
		expect(await git("ls-files")).toBe("a");
	});

	it("rejects escaping paths before staging any part of a batch", async () => {
		await writeFile(join(root, "a"), "text\n");
		await mkdir(join(root, "sub"));
		for (const path of ["../outside", "sub/../a", join(root, "a"), "C:\\escape"]) {
			await expect(change("stage", "a", path)).rejects.toThrow();
			expect(await git("ls-files")).toBe("");
		}
	});

	it("rejects stale staging of a file that was already modified", async () => {
		await partial();
		const stale = await request();
		await writeFile(join(root, "a"), "new changes after review\n");
		await expect(gitWrite({ ...stale, action: "stage", paths: ["a"] })).rejects.toMatchObject({ code: "conflict" });
		expect(await git("show", ":a")).toBe("index");
	});

	it("rejects stale unstage requests after another path is staged", async () => {
		await partial();
		const stale = await request();
		await writeFile(join(root, "b"), "changed\n");
		await git("add", "b");
		await expect(gitWrite({ ...stale, action: "unstage", paths: ["a"] })).rejects.toThrow();
		expect(await git("show", ":a")).toBe("index");
	});

	it("rejects a stale commit when only the staged blob changed, not the status flags", async () => {
		await partial();
		const stale = await request();
		const head = await git("rev-parse", "HEAD");
		const before = await git("status", "--porcelain");
		const blob = await git("rev-parse", "HEAD:b");
		await git("update-index", "--cacheinfo", `100644,${blob},a`);
		expect(await git("status", "--porcelain")).toBe(before);
		expect((await request()).revision).not.toBe(stale.revision);
		await expect(gitWrite({ ...stale, action: "commit", message: "stale" })).rejects.toThrow();
		expect(await git("rev-parse", "HEAD")).toBe(head);
		expect(await git("show", ":a")).toBe("other");
	});

	it("accepts only one of two concurrent commits with the same revision", async () => {
		await partial();
		const params = { ...(await request()), action: "commit" as const, message: "once" };
		const results = await Promise.allSettled([gitWrite(params), gitWrite(params)]);
		expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
		expect(await git("rev-list", "--count", "HEAD")).toBe("2");
		expect(await git("show", "HEAD:a")).toBe("index");
	});

	it("blocks writes during an unresolved merge without resolving the conflict", async () => {
		await initial();
		await git("checkout", "-b", "topic");
		await writeFile(join(root, "a"), "topic\n");
		await git("commit", "-am", "topic");
		await git("checkout", "main");
		await writeFile(join(root, "a"), "main\n");
		await git("commit", "-am", "main");
		await expect(git("merge", "topic")).rejects.toThrow();
		const conflicts = await git("ls-files", "-u");
		expect(conflicts).not.toBe("");
		const params = await request();
		for (const action of ["stage", "unstage"] as const) {
			await expect(gitWrite({ ...params, action, paths: ["a"] })).rejects.toThrow();
		}
		await expect(gitWrite({ ...params, action: "commit", message: "merge" })).rejects.toThrow();
		expect(await git("ls-files", "-u")).toBe(conflicts);
	});

	it.skipIf(process.platform === "win32")("preserves HEAD, index and worktree when a hook fails", async () => {
		await partial();
		const head = await git("rev-parse", "HEAD");
		const hooks = join(root, ".git", "test-hooks");
		await mkdir(hooks);
		await writeFile(join(hooks, "pre-commit"), "#!/bin/sh\necho ran > .git/hook-ran\nexit 1\n", { mode: 0o755 });
		await expect(gitWrite({ ...(await request()), action: "commit", message: "blocked" })).rejects.toThrow();
		expect(await readFile(join(root, ".git", "hook-ran"), "utf8")).toBe("ran\n");
		expect(await git("rev-parse", "HEAD")).toBe(head);
		expect(await git("show", ":a")).toBe("index");
		expect(await readFile(join(root, "a"), "utf8")).toBe("working\n");
	});
});
