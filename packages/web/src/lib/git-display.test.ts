import type { GitStatus } from "@argonium/shared";
import { expect, it } from "vitest";
import {
	commitFileInfo,
	displayCommitDiff,
	refBadges,
	remoteNames,
	sameChanges,
	splitPath,
	workTargets,
} from "./git-display";

it("keeps a full navigation order and stable anchors across virtualized groups", () => {
	const files: GitStatus["files"] = Array.from({ length: 2000 }, (_, i) => ({ path: String(i), unstaged: "modified" }));
	files[0] = { path: "file:0", staged: "added", unstaged: "modified" };
	files[1] = { path: "conflict", conflicted: true, unstaged: "modified" };
	const { groups, targets } = workTargets({ root: "/repo", files });
	expect(groups.map((g) => [g.id, g.start, g.count])).toEqual([
		["conflicted", 0, 1],
		["staged", 1, 1],
		["unstaged", 2, 1999],
	]);
	expect(new Set(targets.map((t) => t.key)).size).toBe(2001);
	expect(targets.at(-1)?.file.path).toBe("1999");
	const anchor = targets.at(-1)?.key;
	expect(workTargets({ root: "/repo", files: files.slice(2) }).targets.findIndex((t) => t.key === anchor)).toBe(1997);
});

it("keeps old and new comment line numbers and rename-only information when opening one patch", () => {
	const path = "renamed";
	expect(displayCommitDiff({ path, diff: "@@ -2 +12 @@\n-old\n+new\n" })).toEqual({ path, diff: "-2 old\n+12 new" });
	const rename = { path, diff: "rename from old\nrename to renamed" };
	expect(displayCommitDiff(rename)).toEqual(rename);
});

it("reuses unchanged Git rows across polls but invalidates changes to targets, order and truncation", () => {
	const status: GitStatus = {
		root: "/repo",
		files: [
			{ path: "a", untracked: true },
			{ path: "b", staged: "added" },
		],
	};
	expect(sameChanges(status, { ...structuredClone(status), branch: "new" })).toBe(true);
	expect(sameChanges(status, { ...status, root: "/other" })).toBe(false);
	expect(sameChanges(status, { ...status, truncated: true })).toBe(false);
	expect(sameChanges(status, { ...status, files: status.files.toReversed() })).toBe(false);
	expect(sameChanges(status, { ...status, files: status.files.slice(1) })).toBe(false);
	expect(sameChanges(status, { ...status, files: status.files.with(1, { path: "b", unstaged: "modified" }) })).toBe(
		false,
	);
});

it("finds remotes from <remote>/HEAD and the upstream", () => {
	expect([...remoteNames([["origin/HEAD"], ["fork/HEAD", "main"]], "mirror/main")].sort()).toEqual([
		"fork",
		"mirror",
		"origin",
		"upstream",
	]);
});

it("folds remote twins into local branches and drops remote HEAD", () => {
	const remotes = remoteNames([]);
	expect(refBadges(["HEAD -> main", "origin/main", "origin/HEAD", "tag: v1"], remotes)).toEqual([
		{ kind: "branch", name: "main", head: true, synced: "origin/main" },
		{ kind: "tag", name: "v1" },
	]);
	expect(refBadges(["origin/codex/x", "codex/x", "origin/other"], remotes)).toEqual([
		{ kind: "branch", name: "codex/x", head: false, synced: "origin/codex/x" },
		{ kind: "remote", name: "origin/other" },
	]);
	expect(refBadges(["HEAD", "tag: v2"], remotes)).toEqual([{ kind: "head" }, { kind: "tag", name: "v2" }]);
	expect(refBadges(undefined, remotes)).toEqual([]);
});

it("reads the change kind from patch headers", () => {
	expect(commitFileInfo("diff --git a/x b/x\nnew file mode 100644\nindex 0..1\n@@ -0,0 +1 @@\n+x\n")).toEqual({
		kind: "added",
	});
	expect(commitFileInfo("diff --git a/x b/x\ndeleted file mode 100644\n@@ -1 +0,0 @@\n-x\n").kind).toBe("deleted");
	expect(commitFileInfo("diff --git a/a b/b\nsimilarity index 100%\nrename from a\nrename to b\n")).toEqual({
		kind: "renamed",
		origPath: "a",
	});
	expect(commitFileInfo("diff --git a/x b/x\nindex 1..2\n@@ -1 +1 @@\n-new file mode 1\n+y\n").kind).toBe("modified");
});

it("splits paths", () => {
	expect(splitPath("a/b/c.ts")).toEqual(["c.ts", "a/b"]);
	expect(splitPath("c.ts")).toEqual(["c.ts", ""]);
});
