import { describe, expect, it } from "vitest";
import {
	classifyMarkdownLink,
	fileLinkIconName,
	fileLinkTarget,
	formatBytes,
	languageFor,
	resolveFileLinkPaths,
	toolFileTarget,
	wrapFileHref,
} from "./file-links";

describe("classifyMarkdownLink", () => {
	it.each([
		["src/a.ts", "src/a.ts"],
		["src/a.ts:42", "src/a.ts:42"],
		["a.ts:42", "a.ts:42"],
		["a.ts:42:7", "a.ts:42:7"],
		["./docs/x.md#L3-L9", "./docs/x.md#L3-L9"],
		["/Users/me/p/a.ts", "/Users/me/p/a.ts"],
		["~/notes.md", "~/notes.md"],
		["file:///tmp/a%20b.txt", "file:///tmp/a%20b.txt"],
		["C:\\work\\a.ts", "C:\\work\\a.ts"],
		["%E4%B8%AD.md", "%E4%B8%AD.md"],
	])("treats %s as a file", (href, target) => {
		expect(classifyMarkdownLink(href)).toEqual({ kind: "file", target });
	});

	it.each(["https://example.com", "HTTP://x.y", "mailto:a@b.c"])("leaves %s to the browser", (href) => {
		expect(classifyMarkdownLink(href)).toEqual({ kind: "external" });
	});

	it.each(["", "  ", "#heading", "javascript:alert(1)", "data:text/html,x", "vscode://file/a", "//evil.com/x"])(
		"ignores %j",
		(href) => {
			expect(classifyMarkdownLink(href)).toEqual({ kind: "ignore" });
		},
	);
});

describe("languageFor", () => {
	const known = new Set(["typescript", "ts", "tsx", "javascript", "json", "yaml", "md", "shellscript", "docker"]);
	const supports = (language: string) => known.has(language);
	it("maps extensions and names", () => {
		expect(languageFor("/a/b.ts", supports)).toBe("ts");
		expect(languageFor("x.mts", supports)).toBe("typescript");
		expect(languageFor("c.yml", supports)).toBe("yaml");
		expect(languageFor("run.sh", supports)).toBe("shellscript");
		expect(languageFor("/p/Dockerfile", supports)).toBe("docker");
	});
	it("returns undefined for unknown or plain text", () => {
		expect(languageFor("a.unknown", supports)).toBeUndefined();
		expect(languageFor("notes.txt", supports)).toBeUndefined();
		expect(languageFor("README", supports)).toBeUndefined();
		expect(languageFor(".gitignore", supports)).toBeUndefined();
	});
});

describe("formatBytes", () => {
	it("formats", () => {
		expect(formatBytes(512)).toBe("512 B");
		expect(formatBytes(1536)).toBe("1.5 KB");
		expect(formatBytes(20 * 1024 * 1024)).toBe("20 MB");
	});
});

describe("file hrefs", () => {
	it("round-trips file targets and leaves the rest alone", () => {
		for (const target of ["a.ts:42", "../x/中文 名.md#L3-L9", "file:///tmp/a%20b"]) {
			const wrapped = wrapFileHref(target);
			expect(wrapped).toMatch(/^https:\/\//);
			expect(fileLinkTarget(wrapped!)).toBe(target);
		}
		expect(wrapFileHref("https://example.com")).toBeUndefined();
		expect(wrapFileHref("javascript:alert(1)")).toBeUndefined();
		expect(fileLinkTarget("https://example.com/?target=x")).toBeUndefined();
	});
});

describe("fileLinkIconName", () => {
	it.each([
		["packages/web/src/App.tsx", "packages/web/src/App.tsx"],
		["./docs/x.md#L10-L20", "./docs/x.md"],
		["src/a.ts:42", "src/a.ts"],
		["src/a.ts:42:5", "src/a.ts"],
		["file:///tmp/a%20b.txt#L1", "/tmp/a b.txt"],
		["file:///C:/work/a.ts", "C:/work/a.ts"],
		["C:\\work\\a.ts:12", "C:\\work\\a.ts"],
		["  文档/README  ", "文档/README"],
	])("extracts icon path from %s", (target, expected) => {
		expect(fileLinkIconName(target)).toBe(expected);
	});
});

describe("resolveFileLinkPaths", () => {
	it("decodes Markdown paths once for Windows menu actions, not resolved disk paths", () => {
		const target = `${encodeURIComponent("培训")}/%E8%A1%A8%20%231.docx#L3`;
		expect(resolveFileLinkPaths(target, "C:\\项目", true)).toEqual({
			cleanPath: "培训/表 #1.docx",
			absolutePath: "C:\\项目\\培训\\表 #1.docx",
			relativePath: "培训\\表 #1.docx",
			fileName: "表 #1.docx",
		});
		expect(resolveFileLinkPaths("a%2520b", "/tmp", true).fileName).toBe("a%20b");
		expect(resolveFileLinkPaths("a%20b", "/tmp").fileName).toBe("a%20b");
		expect(resolveFileLinkPaths("100%.pdf", "/tmp", true).fileName).toBe("100%.pdf");
	});

	it("resolves relative paths against cwd", () => {
		expect(resolveFileLinkPaths("packages/web/src/App.tsx", "/Users/me/repo")).toEqual({
			cleanPath: "packages/web/src/App.tsx",
			absolutePath: "/Users/me/repo/packages/web/src/App.tsx",
			relativePath: "packages/web/src/App.tsx",
			fileName: "App.tsx",
		});
	});

	it("strips ./ prefix and anchors", () => {
		expect(resolveFileLinkPaths("./docs/x.md#L10-L20", "/Users/me/repo/")).toEqual({
			cleanPath: "./docs/x.md",
			absolutePath: "/Users/me/repo/docs/x.md",
			relativePath: "docs/x.md",
			fileName: "x.md",
		});
	});

	it("computes relative path when absolute path is inside cwd", () => {
		expect(resolveFileLinkPaths("/Users/me/repo/src/a.ts:42", "/Users/me/repo")).toEqual({
			cleanPath: "/Users/me/repo/src/a.ts",
			absolutePath: "/Users/me/repo/src/a.ts",
			relativePath: "src/a.ts",
			fileName: "a.ts",
		});
	});

	it("keeps absolute path when outside cwd", () => {
		expect(resolveFileLinkPaths("/tmp/other.txt:12:5", "/Users/me/repo")).toEqual({
			cleanPath: "/tmp/other.txt",
			absolutePath: "/tmp/other.txt",
			relativePath: "/tmp/other.txt",
			fileName: "other.txt",
		});
	});

	it("normalizes .. segments and keeps paths outside cwd relative", () => {
		expect(resolveFileLinkPaths("../other/b.ts#L3", "/Users/me/repo/pkg")).toEqual({
			cleanPath: "../other/b.ts",
			absolutePath: "/Users/me/repo/other/b.ts",
			relativePath: "../other/b.ts",
			fileName: "b.ts",
		});
	});

	it("leaves ~ paths unexpanded", () => {
		expect(resolveFileLinkPaths("~/notes/a.md", "/Users/me/repo")).toEqual({
			cleanPath: "~/notes/a.md",
			absolutePath: "~/notes/a.md",
			relativePath: "~/notes/a.md",
			fileName: "a.md",
		});
	});

	it("decodes file URLs", () => {
		expect(resolveFileLinkPaths("file:///Users/me/repo/a%20b.ts", "/Users/me/repo").relativePath).toBe("a b.ts");
	});
});

it.each([
	"%ZZ",
	"javascript%3Aalert(1)",
	"https%3A%2F%2Fexample.org",
	"%2F%2Fevil",
	"%5C%5Cserver%5Cpath",
	"%00hidden",
	"file%3A%2F%2Fevil%2Fshare",
	"%2500hidden",
])("rejects unsafe or malformed file-link wrappers %s", (payload) => {
	expect(fileLinkTarget(`https://argon-file.invalid/?target=${payload}`)).toBeUndefined();
});

it("opens a tool file literally, keeping real anchors and leaving home expansion to the gateway", () => {
	expect(toolFileTarget("./src/file#L1", "/repo")).toEqual({ target: "/repo/src/file#L1", literal: true });
	expect(toolFileTarget("a:12", "/repo")).toEqual({ target: "/repo/a:12", literal: true });
	expect(toolFileTarget("~/notes", "/repo")).toEqual({ target: "~/notes" });
});
