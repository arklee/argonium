import { describe, expect, it } from "vitest";
import { diffLineRange, formatReviewComments, joinPath, pathForAgent } from "@/lib/review-format";
import type { ReviewComment } from "@/stores/review-comments";

const strings = { header: "Review:", removedLines: (range: string) => `removed lines ${range}` };

describe("pathForAgent", () => {
	it("makes paths inside the cwd relative", () => {
		expect(pathForAgent("/repo", "/repo/src/a.ts")).toBe("src/a.ts");
		expect(pathForAgent("/repo/", "/repo/src/a.ts")).toBe("src/a.ts");
		expect(pathForAgent("C:\\repo", "C:\\repo\\src\\a.ts")).toBe("src\\a.ts");
	});
	it("keeps other paths as they are", () => {
		expect(pathForAgent("/repo", "/repository/a.ts")).toBe("/repository/a.ts");
	});
});

describe("joinPath", () => {
	it("uses the root's separator", () => {
		expect(joinPath("/repo", "src/a.ts")).toBe("/repo/src/a.ts");
		expect(joinPath("C:\\repo", "src/a.ts")).toBe("C:\\repo\\src/a.ts");
	});
});

describe("formatReviewComments", () => {
	const file: ReviewComment = {
		id: "1",
		cwd: "/repo",
		source: "file",
		path: "/repo/src/a.ts",
		draftKey: "k",
		startLine: 3,
		endLine: 4,
		snippet: "const a = 1;\nconst b = 2;",
		body: "  Rename these  ",
	};

	it("formats file comments with location, snippet and text", () => {
		expect(formatReviewComments("/repo", [file], strings)).toBe(
			"Review:\n\n`src/a.ts:3-4`\n```ts\nconst a = 1;\nconst b = 2;\n```\nRename these",
		);
	});

	it("prefers the buffer's current lines", () => {
		const text = formatReviewComments("/repo", [file], strings, () => ({ startLine: 5, endLine: 5, snippet: "x" }));
		expect(text).toContain("`src/a.ts:5`\n```ts\nx\n```");
	});

	it("skips empty comments and lengthens fences around backticks", () => {
		const text = formatReviewComments(
			"/repo",
			[
				{ ...file, snippet: "```js\n```" },
				{ ...file, id: "2", body: " " },
			],
			strings,
		);
		expect(text).toContain("````ts\n```js\n```\n````");
		expect(text.match(/src\/a\.ts/g)).toHaveLength(1);
	});

	it("formats diff comments with the new-file range", () => {
		const diff: ReviewComment = {
			id: "3",
			cwd: "/repo",
			source: "diff",
			path: "/repo/b.ts",
			diffKey: "d",
			label: "unstaged changes",
			rows: [
				{ kind: "del", line: 7, text: "old" },
				{ kind: "add", line: 7, text: "new" },
				{ kind: "ctx", line: 8, text: "same" },
			],
			body: "Why?",
		};
		expect(formatReviewComments("/repo", [diff], strings)).toBe(
			"Review:\n\n`b.ts:7-8` (unstaged changes)\n```diff\n-old\n+new\n same\n```\nWhy?",
		);
	});

	it("names old-file lines for removed lines only", () => {
		const diff: ReviewComment = {
			id: "4",
			cwd: "/repo",
			source: "diff",
			path: "/repo/b.ts",
			diffKey: "d",
			label: "commit abc",
			rows: [{ kind: "del", line: 12, text: "gone" }],
			body: "Keep this",
		};
		expect(formatReviewComments("/repo", [diff], strings)).toContain("`b.ts` (commit abc, removed lines 12)");
	});

	it("truncates oversized single-line snippets and notes unsaved edits", () => {
		const longLine = "a".repeat(5000);
		const text = formatReviewComments("/repo", [file], { ...strings, unsavedEdits: "unsaved edits in editor" }, () => ({
			startLine: 3,
			endLine: 4,
			snippet: longLine,
			unsaved: true,
		}));
		expect(text).toContain("`src/a.ts:3-4` (unsaved edits in editor)");
		expect(text).toContain(`${"a".repeat(4000)}…`);
		expect(text).not.toContain("a".repeat(4001));
	});
});

describe("diffLineRange", () => {
	it("prefers new-file lines over removed ones", () => {
		expect(
			diffLineRange([
				{ kind: "del", line: 3, text: "" },
				{ kind: "add", line: 9, text: "" },
				{ kind: "ctx", line: 10, text: "" },
			]),
		).toEqual({ first: 9, last: 10, removed: false });
	});
	it("falls back to old-file lines for removed lines only", () => {
		expect(
			diffLineRange([
				{ kind: "del", line: 3, text: "" },
				{ kind: "del", line: 4, text: "" },
			]),
		).toEqual({ first: 3, last: 4, removed: true });
	});
});
