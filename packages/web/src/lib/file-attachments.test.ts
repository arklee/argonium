import { describe, expect, it } from "vitest";
import {
	extractLeadingFileRefs,
	type FileAttachment,
	fileReference,
	normalizeFileRef,
	serializePromptWithFiles,
} from "./file-attachments";

function makeFile(overrides: Partial<FileAttachment>): FileAttachment {
	return {
		id: "1",
		name: "file.ts",
		ref: "src/file.ts",
		openPath: "src/file.ts",
		isDir: false,
		source: "workspace",
		status: "ready",
		...overrides,
	};
}

describe("normalizeFileRef and fileReference", () => {
	it("keeps normal paths and quotes spaces", () => {
		expect(normalizeFileRef("src/app.ts")).toBe("src/app.ts");
		expect(fileReference("src/app.ts")).toBe("@src/app.ts");
		expect(fileReference("docs/my notes.md")).toBe('@"docs/my notes.md"');
	});

	it("ensures directories end with a trailing slash", () => {
		expect(normalizeFileRef("packages/web", true)).toBe("packages/web/");
		expect(normalizeFileRef("packages/web/", true)).toBe("packages/web/");
		expect(fileReference("src", true)).toBe("@src/");
	});

	it("prefixes bare extensionless filenames with ./ to avoid subagent mention collisions", () => {
		expect(normalizeFileRef("Makefile", false)).toBe("./Makefile");
		expect(fileReference("Dockerfile", false)).toBe("@./Dockerfile");
		expect(normalizeFileRef("README.md", false)).toBe("README.md");
	});
});

describe("serializePromptWithFiles", () => {
	it("returns trimmed text when no ready files exist", () => {
		const uploading = makeFile({ status: "uploading", ref: "" });
		const errored = makeFile({ status: "error" });
		expect(serializePromptWithFiles("  hello  ", [uploading, errored])).toBe("hello");
	});

	it("serializes files-only prompts without trailing blank lines", () => {
		const files = [makeFile({ ref: "src/a.ts" }), makeFile({ id: "2", ref: "docs/my spec.md" })];
		expect(serializePromptWithFiles("", files)).toBe('@src/a.ts @"docs/my spec.md"');
	});

	it("separates leading file refs from body with a blank line", () => {
		const files = [makeFile({ ref: "src/a.ts" })];
		expect(serializePromptWithFiles("Review this file", files)).toBe("@src/a.ts\n\nReview this file");
	});
});

describe("extractLeadingFileRefs", () => {
	it("extracts single and multiple refs with a body", () => {
		const parsed = extractLeadingFileRefs('@src/a.ts @"docs/my spec.md"\n\nPlease compare these.');
		expect(parsed.body).toBe("Please compare these.");
		expect(parsed.refs).toEqual([
			{ ref: "src/a.ts", name: "a.ts", isDir: false, source: "workspace" },
			{ ref: "docs/my spec.md", name: "my spec.md", isDir: false, source: "workspace" },
		]);
	});

	it("extracts refs-only messages", () => {
		const parsed = extractLeadingFileRefs("@/Users/me/.argon/uploads/2026-12-06/abcd1234/report.pdf");
		expect(parsed.body).toBe("");
		expect(parsed.refs).toEqual([
			{
				ref: "/Users/me/.argon/uploads/2026-12-06/abcd1234/report.pdf",
				name: "report.pdf",
				isDir: false,
				source: "upload",
			},
		]);
	});

	it("detects directories", () => {
		const parsed = extractLeadingFileRefs("@packages/web/\n\nSummarize this folder");
		expect(parsed.refs).toEqual([{ ref: "packages/web/", name: "web", isDir: true, source: "workspace" }]);
		expect(parsed.body).toBe("Summarize this folder");
	});

	it("ignores subagent mentions and non-header text", () => {
		expect(extractLeadingFileRefs("@Explore audit the auth module")).toEqual({
			refs: [],
			body: "@Explore audit the auth module",
		});
		expect(extractLeadingFileRefs("@alice\n\nhello")).toEqual({
			refs: [],
			body: "@alice\n\nhello",
		});
		expect(extractLeadingFileRefs("@src/a.ts\nsingle newline is not a header")).toEqual({
			refs: [],
			body: "@src/a.ts\nsingle newline is not a header",
		});
	});

	it("round-trips serializePromptWithFiles", () => {
		const files = [
			makeFile({ ref: "Makefile", name: "Makefile" }),
			makeFile({ id: "2", ref: "packages/web", name: "web", isDir: true }),
			makeFile({
				id: "3",
				ref: "/home/u/.argon/uploads/2026-12-06/1234abcd/my file.txt",
				name: "my file.txt",
				source: "upload",
			}),
		];
		const serialized = serializePromptWithFiles("Check all of these", files);
		const parsed = extractLeadingFileRefs(serialized);
		expect(parsed.body).toBe("Check all of these");
		expect(parsed.refs).toEqual([
			{ ref: "./Makefile", name: "Makefile", isDir: false, source: "workspace" },
			{ ref: "packages/web/", name: "web", isDir: true, source: "workspace" },
			{
				ref: "/home/u/.argon/uploads/2026-12-06/1234abcd/my file.txt",
				name: "my file.txt",
				isDir: false,
				source: "upload",
			},
		]);
	});
});
