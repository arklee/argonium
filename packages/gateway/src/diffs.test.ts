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

test("native line diffs preserve numbering, blank lines, Unicode and final newline changes", () => {
	expect(displayDiff("", "")).toBe("");
	expect(displayDiff("a\n", "a")).toBe("-1 a\n+1 a");
	expect(displayDiff("a\na\n", "新🙂\n\na\na\n")).toBe("+1 新🙂\n+2 \n 1 a\n 2 a");
	expect(displayDiff("only", "")).toBe("-1 only");
});

test("a full rewrite lists all removals before additions", () => {
	const lines = Array.from({ length: 1000 }, (_, i) => i + 1);
	const text = (prefix: string) => lines.map((n) => prefix + n).join("\n");
	const diff = displayDiff(text("old"), text("new")).split("\n");
	expect(diff).toHaveLength(2000);
	expect(diff.slice(999, 1001)).toEqual(["-1000 old1000", "+   1 new1"]);
	expect(diff.at(-1)).toBe("+1000 new1000");
});

test("previews an edit, a write over a file, and a new file", () => {
	const dir = mkdtempSync(join(tmpdir(), "diffs-"));
	writeFileSync(join(dir, "a.txt"), "one\ntwo\n");
	expect(previewDiffs({ name: "write", arguments: { path: "a.txt", content: "one\r\ntwo\r\n" } }, dir)).toBeUndefined();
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
