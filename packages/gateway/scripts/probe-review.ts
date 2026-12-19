/** Run with bun --no-env-file packages/gateway/scripts/probe-review.ts. Only reads its own tiny text fixture. */
import { deepStrictEqual, strictEqual } from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { displayDiff, previewDiffs } from "../src/diffs.ts";
import { gitEnvironment, gitStatus } from "../src/workspace/git.ts";

const root = mkdtempSync(join(tmpdir(), "argonium-review-"));
const env = { ...gitEnvironment(), GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", BASH_ENV: "" };
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, env, encoding: "utf8" });
const write = (path: string, value: string) => writeFileSync(join(root, path), value);

// A reference comparison for this fixture, not a scanner for real projects. No index or object writes.
function capture() {
	const files = new Map<string, string>();
	for (const path of git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0")) {
		if (path && existsSync(join(root, path))) files.set(path, readFileSync(join(root, path), "utf8"));
	}
	return files;
}

function compare(before: Map<string, string>, after: Map<string, string>) {
	const changes = new Map<string, string>();
	for (const path of new Set([...before.keys(), ...after.keys()])) {
		const a = before.get(path);
		const b = after.get(path);
		if (a !== b) changes.set(path, displayDiff(a ?? "", b ?? ""));
	}
	return changes;
}

try {
	git("init", "-q");
	write(".gitignore", "*.tmp\n");
	write("retry.ts", "retries = 1\n");
	write("retry.test.ts", "expected = 1\n");
	write("README.md", "original\n");
	write("old.txt", "obsolete\n");
	write("stable.txt", "stable\n");
	git("add", ".");
	git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "-qm", "baseline");
	write("README.md", "staged before the turn\n");
	git("add", "README.md");
	write("retry.ts", "retries = 2\n");
	write("my notes.txt", "before\n");
	const index = git("ls-files", "--stage");
	const start = await gitStatus({ repoRoot: root });
	const before = capture();

	// Two writes, one command without any edit/write tool, and a separate writer in the same window.
	write("retry.ts", "retries = 4\n");
	write("retry.ts", "retries = 3\n");
	const command = [
		"echo 'expected = 3' > retry.test.ts",
		"echo generated > new.txt",
		"rm old.txt",
		"echo ignored > build.tmp",
		"echo intermediate > stable.txt",
		"echo stable > stable.txt",
	].join("\n");
	strictEqual(previewDiffs({ name: "bash", arguments: { command } }, root), undefined);
	execFileSync("bash", ["--noprofile", "--norc", "-ec", command], { cwd: root, env });
	write("my notes.txt", "external edit\n");
	const after = capture();
	const end = await gitStatus({ repoRoot: root });
	const delta = compare(before, after);
	deepStrictEqual([...delta.keys()].sort(), ["my notes.txt", "new.txt", "old.txt", "retry.test.ts", "retry.ts"]);
	strictEqual(delta.get("retry.ts"), "-1 retries = 2\n+1 retries = 3");
	strictEqual(delta.get("retry.test.ts"), "-1 expected = 1\n+1 expected = 3");
	strictEqual(delta.get("new.txt"), "+1 generated");
	strictEqual(delta.get("old.txt"), "-1 obsolete");
	// Both entries look identical to git status before and after, despite different contents.
	for (const path of ["retry.ts", "my notes.txt"]) {
		const a = start.files.find((f) => f.path === path);
		const b = end.files.find((f) => f.path === path);
		strictEqual(a?.path, path);
		deepStrictEqual(a, b);
	}
	console.log("During the turn", Object.fromEntries(delta));

	// A later job cannot silently change a historical comparison.
	write("retry.test.ts", "expected = 5\n");
	const later = compare(after, capture());
	deepStrictEqual([...later.keys()], ["retry.test.ts"]);
	strictEqual(compare(before, after).get("retry.test.ts"), "-1 expected = 1\n+1 expected = 3");
	strictEqual(git("ls-files", "--stage"), index);
	console.log("After the turn", Object.fromEntries(later));
} finally {
	rmSync(root, { recursive: true, force: true });
}
