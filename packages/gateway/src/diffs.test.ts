import { mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { approvalFileVersion, displayDiff, openPreviews, previewDiffs } from "./diffs.ts";

test("a pending approval distinguishes creation, replacement and deletion without retaining file text", () => {
	const dir = mkdtempSync(join(tmpdir(), "approval-"));
	try {
		const path = join(dir, "file");
		const absent = approvalFileVersion(path);
		writeFileSync(path, "original contents");
		const original = approvalFileVersion(path);
		expect(original).toBeDefined();
		expect(original).not.toBe(absent);
		expect(original).not.toContain("original contents");
		expect(approvalFileVersion(path)).toBe(original);
		const replacement = join(dir, "replacement");
		writeFileSync(replacement, "original contents");
		renameSync(replacement, path);
		expect(approvalFileVersion(path)).not.toBe(original);
		rmSync(path);
		expect(approvalFileVersion(path)).toBe(absent);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a change shows with numbered lines and nearby context only", () => {
	const before = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join("\n");
	const after = before.replace("line 10", "LINE TEN");
	expect(displayDiff(before, after).split("\n")).toEqual([
		"    ...",
		"  6 line 6",
		"  7 line 7",
		"  8 line 8",
		"  9 line 9",
		"-10 line 10",
		"+10 LINE TEN",
		" 11 line 11",
		" 12 line 12",
		" 13 line 13",
		" 14 line 14",
		"    ...",
	]);
});

test("previews an edit, a write over a file, and a new file", () => {
	const dir = mkdtempSync(join(tmpdir(), "diffs-"));
	writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
	expect(
		previewDiffs({ name: "edit", arguments: { path: "a.txt", edits: [{ oldText: "two", newText: "2" }] } }, dir),
	).toEqual([{ path: "a.txt", diff: " 1 one\n-2 two\n+2 2" }]);
	expect(previewDiffs({ name: "write", arguments: { path: "a.txt", content: "one\n" } }, dir)?.[0]?.diff).toBe(
		" 1 one\n-2 two",
	);
	expect(previewDiffs({ name: "write", arguments: { path: "new.txt", content: "x\n" } }, dir)?.[0]?.diff).toBe("+1 x");
	expect(
		previewDiffs({ name: "edit", arguments: { path: "a.txt", edits: [{ oldText: "absent", newText: "" }] } }, dir),
	).toBeUndefined();
	expect(previewDiffs({ name: "bash", arguments: { command: "ls" } }, dir)).toBeUndefined();
});

test("write previews survive a restart; edit previews are not stored", () => {
	const dir = mkdtempSync(join(tmpdir(), "diffs-"));
	const file = join(dir, "write-diffs.jsonl");
	writeFileSync(join(dir, "a.txt"), "one\n");
	const first = openPreviews(file);
	first.take("w1", { name: "write", arguments: { path: "b.txt", content: "x\n" } }, dir);
	first.take("e1", { name: "edit", arguments: { path: "a.txt", edits: [{ oldText: "one", newText: "1" }] } }, dir);
	expect(first.get("e1")?.[0]?.diff).toBe("-1 one\n+1 1");
	// The file now exists with the new content; the stored preview still shows it as created.
	writeFileSync(join(dir, "b.txt"), "x\n");
	const second = openPreviews(file);
	expect(second.take("w1", { name: "write", arguments: { path: "b.txt", content: "x\n" } }, dir)?.[0]?.diff).toBe(
		"+1 x",
	);
	expect(second.get("e1")).toBeUndefined();
});
