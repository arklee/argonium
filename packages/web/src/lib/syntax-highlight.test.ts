import { describe, expect, it } from "vitest";
import { tokenize } from "./highlight-engine";
import {
	type HighlightRequest,
	highlightBlocks,
	isTooLargeToHighlight,
	MAX_HIGHLIGHT_CHARS,
	MAX_HIGHLIGHT_LINE_LENGTH,
	MAX_HIGHLIGHT_LINES,
	type Source,
} from "./highlight-types";
import { resolveHighlightLanguage, type ThemedToken, tokenStyle } from "./syntax-highlight";

describe("resolveHighlightLanguage", () => {
	it("resolves explicit languages and aliases", () => {
		expect(resolveHighlightLanguage("json")).toBe("json");
		expect(resolveHighlightLanguage("ts")).toBe("ts");
		expect(resolveHighlightLanguage("  ShellScript ")).toBe("shellscript");
		expect(resolveHighlightLanguage("not-a-real-lang-xyz")).toBeUndefined();
	});

	it.each(["constructor", "__proto__", "foo.constructor", "foo.__proto__"])("ignores prototype keys in %s", (path) => {
		expect(resolveHighlightLanguage(undefined, path)).toBeUndefined();
	});

	it("infers language from file paths", () => {
		expect(resolveHighlightLanguage(undefined, "/a/b/file.ts")).toBe("ts");
		expect(resolveHighlightLanguage(undefined, "src/App.tsx")).toBe("tsx");
		expect(resolveHighlightLanguage(undefined, "/app/Dockerfile")).toBe("docker");
		expect(resolveHighlightLanguage(undefined, "notes.txt")).toBeUndefined();
		expect(resolveHighlightLanguage(undefined, "file.unknownext")).toBeUndefined();
	});
});

describe("isTooLargeToHighlight", () => {
	it("checks char and line limits", () => {
		expect(isTooLargeToHighlight("const x = 1;")).toBe(false);
		const full = `${"a".repeat(999)}\n`.repeat(MAX_HIGHLIGHT_CHARS / 1000);
		expect(isTooLargeToHighlight(full)).toBe(false);
		expect(isTooLargeToHighlight(`${full}x`)).toBe(true);
		const long = "a".repeat(MAX_HIGHLIGHT_LINE_LENGTH);
		expect(isTooLargeToHighlight(long)).toBe(false);
		expect(isTooLargeToHighlight(`${long}x`)).toBe(true);
		expect(isTooLargeToHighlight(`${long}x\n`)).toBe(true);
		expect(isTooLargeToHighlight("x\n".repeat(MAX_HIGHLIGHT_LINES - 1))).toBe(false);
		expect(isTooLargeToHighlight("x\n".repeat(MAX_HIGHLIGHT_LINES))).toBe(true);
	});
});

describe("tokenStyle", () => {
	it("maps light/dark colors and font styles while stripping background colors", () => {
		const token = {
			content: "const",
			offset: 0,
			color: "#0000ff",
			htmlStyle: {
				color: "#111111",
				"--shiki-dark": "#eeeeee",
				"background-color": "#ffffff",
				"--shiki-dark-bg": "#000000",
				"font-style": "italic",
				"font-weight": "bold",
				"text-decoration": "underline",
			},
		} as unknown as ThemedToken;

		expect(tokenStyle(token)).toEqual({
			"--shiki-light": "#111111",
			"--shiki-dark": "#eeeeee",
			fontStyle: "italic",
			fontWeight: "bold",
			textDecoration: "underline",
		});
	});

	it("falls back to token.color when htmlStyle is absent", () => {
		const token = {
			content: "x",
			offset: 0,
			color: "#abcdef",
		} as unknown as ThemedToken;

		expect(tokenStyle(token)).toEqual({
			"--shiki-light": "#abcdef",
		});
	});
});

async function highlightLines(
	input: Source,
	language: HighlightRequest["language"],
	themes: HighlightRequest["themes"],
) {
	return (await tokenize({ blocks: highlightBlocks(input), language, themes }))?.tokens;
}

describe("highlightLines", () => {
	it("resets the grammar across gaps and keeps old and new context separate", async () => {
		const lines = await highlightLines(
			[
				{ kind: "ctx", text: "/* before" },
				{ kind: "del", text: "old */" },
				{ kind: "add", text: "new" },
				{ kind: "ctx", text: "const a = 1;" },
				{ kind: "gap", text: "…" },
				{ kind: "add", text: "const a = 1;" },
				{ kind: "gap", text: "…" },
				{ kind: "del", text: "const b = 2;" },
			],
			"ts",
			["github-light", "github-dark"],
		);
		expect(lines?.[1]?.map((t) => t.content).join("")).toBe("old */");
		expect(lines?.[2]?.[0]?.content).toBe("new");
		expect(lines?.[3]?.[0]?.content).toBe("const a = 1;");
		expect(lines?.[4]).toBeUndefined();
		expect(lines?.[5]?.[0]?.content).toBe("const");
		expect(lines?.[7]?.[0]?.content).toBe("const");
	});

	it("preserves real Shiki font variables when light and dark styles differ", async () => {
		const lines = await highlightLines("// note", "ts", ["github-light", "catppuccin-mocha"]);
		expect(tokenStyle(lines![0]![0]!)).toMatchObject({
			"--shiki-light-font-style": "inherit",
			"--shiki-dark-font-style": "italic",
		});
	});

	it("bounds the number of spans across all hunks, including cached blocks", async () => {
		const row = { kind: "add", text: JSON.stringify(Array(1000).fill(1)) } as const;
		const gap = { kind: "gap", text: "…" } as const;
		const hunk = [row, row, row, gap];
		const themes: ["github-light", "github-dark"] = ["github-light", "github-dark"];
		expect(await highlightLines(hunk, "json", themes)).toBeDefined();
		expect(await highlightLines([...hunk, ...hunk], "json", themes)).toBeUndefined();
		expect(await highlightLines(Array(6).fill(row.text).join("\n"), "json", themes)).toBeUndefined();
	});

	it("skips long lines in diffs too", async () => {
		const row = { kind: "del", text: "a".repeat(MAX_HIGHLIGHT_LINE_LENGTH + 1) } as const;
		expect(await highlightLines([row], "ts", ["github-light", "github-dark"])).toBeUndefined();
	});
});
