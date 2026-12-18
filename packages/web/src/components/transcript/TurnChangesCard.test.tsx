import type { FileDiff } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@/i18n";
import { splitDisplayPath, TurnChangesCard, visibleTurnChanges } from "./TurnChangesCard";

let mockExpanded = false;
const setExpanded = vi.fn((next: boolean) => {
	mockExpanded = next;
});

vi.mock("@/lib/transcript/disclosure", () => ({
	useItemOpen: () => [mockExpanded, setExpanded] as const,
}));

vi.mock("@/gui/adapters/file-navigation", () => ({
	useFileNavigation: () => ({ cwd: "/repo", signal: new AbortController().signal, open: vi.fn(() => true) }),
}));

function makeDiff(path: string, added = 2, removed = 1): FileDiff {
	const lines: string[] = [];
	for (let i = 1; i <= added; i++) lines.push(`+ ${i} added`);
	for (let i = 1; i <= removed; i++) lines.push(`- ${i} removed`);
	return { path, diff: lines.join("\n") };
}

afterEach(() => {
	mockExpanded = false;
	setExpanded.mockClear();
});

describe("splitDisplayPath", () => {
	it("splits relative paths, cwd-prefixed paths, outside paths, root files, bare names, Windows paths, and home paths", () => {
		expect(splitDisplayPath("src/components/App.tsx", "/repo")).toEqual({
			dir: "src/components",
			sep: "/",
			name: "App.tsx",
			full: "src/components/App.tsx",
		});
		expect(splitDisplayPath("/repo/packages/web/src/App.tsx", "/repo")).toEqual({
			dir: "packages/web/src",
			sep: "/",
			name: "App.tsx",
			full: "packages/web/src/App.tsx",
		});
		expect(splitDisplayPath("/other/place/file.ts", "/repo")).toEqual({
			dir: "/other/place",
			sep: "/",
			name: "file.ts",
			full: "/other/place/file.ts",
		});
		expect(splitDisplayPath("/foo.ts", "/repo")).toEqual({
			dir: "",
			sep: "/",
			name: "foo.ts",
			full: "/foo.ts",
		});
		expect(splitDisplayPath("README.md", "/repo")).toEqual({
			dir: "",
			sep: "",
			name: "README.md",
			full: "README.md",
		});
		expect(splitDisplayPath("C:\\repo\\src\\index.ts", "C:\\repo")).toEqual({
			dir: "src",
			sep: "\\",
			name: "index.ts",
			full: "src\\index.ts",
		});
		expect(splitDisplayPath("~/notes.md", "/repo")).toEqual({
			dir: "~",
			sep: "/",
			name: "notes.md",
			full: "~/notes.md",
		});
	});
});

describe("visibleTurnChanges", () => {
	it("shows all items when there are 1 to 4 files and collapses 5+ to 3", () => {
		for (const count of [1, 3, 4]) {
			const items = Array.from({ length: count }, (_, i) => i);
			expect(visibleTurnChanges(items, false)).toEqual({
				visible: items,
				hiddenCount: 0,
				collapsible: false,
			});
		}

		const five = [0, 1, 2, 3, 4];
		expect(visibleTurnChanges(five, false)).toEqual({
			visible: [0, 1, 2],
			hiddenCount: 2,
			collapsible: true,
		});
		expect(visibleTurnChanges(five, true)).toEqual({
			visible: five,
			hiddenCount: 0,
			collapsible: true,
		});

		const fifty = Array.from({ length: 50 }, (_, i) => i);
		expect(visibleTurnChanges(fifty, false)).toEqual({
			visible: [0, 1, 2],
			hiddenCount: 47,
			collapsible: true,
		});
		expect(visibleTurnChanges(fifty, true)).toEqual({
			visible: fifty,
			hiddenCount: 0,
			collapsible: true,
		});
	});
});

describe("TurnChangesCard", () => {
	it("renders nothing when changes are empty or have zero diff stats", () => {
		expect(renderToStaticMarkup(<TurnChangesCard turnId="t1" changes={[]} cwd="/repo" />)).toBe("");
		expect(
			renderToStaticMarkup(
				<TurnChangesCard turnId="t1" changes={[{ path: "a.ts", diff: " 1 unchanged" }]} cwd="/repo" />,
			),
		).toBe("");
	});

	it("renders 1 file with split path, counts, and no expand toggle", () => {
		const html = renderToStaticMarkup(
			<TurnChangesCard turnId="t1" changes={[makeDiff("/repo/src/App.tsx", 3, 1)]} cwd="/repo" />,
		);
		expect(html).toContain("Edited 1 file");
		expect(html).toContain("View changes");
		expect(html).not.toContain(">Undo<");
		expect(html).toContain(">src<");
		expect(html).toContain(">App.tsx<");
		expect(html).toContain("+3");
		expect(html).toContain("-1");
		expect(html).not.toContain("aria-expanded=");
	});

	it("keeps the historical counts and filename after an edit was undone", () => {
		const html = renderToStaticMarkup(
			<TurnChangesCard sessionId="s" turnId="t" cwd="/repo" changes={[{ ...makeDiff("src/a#1.ts"), undone: true }]} />,
		);
		expect(html).toContain(">a#1.ts<");
		expect(html).toContain("Undone");
		expect(html).toContain("+2");
		expect(html).not.toContain(">Undo<");
	});

	it("renders all 4 files without an expand toggle", () => {
		const changes = [
			makeDiff("src/a.ts", 1, 0),
			makeDiff("src/b.ts", 2, 1),
			makeDiff("src/c.ts", 3, 2),
			makeDiff("src/d.ts", 4, 3),
		];
		const html = renderToStaticMarkup(<TurnChangesCard turnId="t2" changes={changes} cwd="/repo" />);
		expect(html).toContain("Edited 4 files");
		for (const name of ["a.ts", "b.ts", "c.ts", "d.ts"]) expect(html).toContain(name);
		expect(html).not.toContain("aria-expanded=");
	});

	it("collapses 5 files to 3 by default and expands with a scroll cap when open", () => {
		const changes = [
			makeDiff("src/one.ts", 2, 1),
			makeDiff("src/two.ts", 2, 1),
			makeDiff("src/three.ts", 2, 1),
			makeDiff("src/four.ts", 2, 1),
			makeDiff("src/five.ts", 2, 1),
		];

		mockExpanded = false;
		const collapsed = renderToStaticMarkup(<TurnChangesCard turnId="t3" changes={changes} cwd="/repo" />);
		expect(collapsed).toContain("Edited 5 files");
		expect(collapsed).toContain("+10");
		expect(collapsed).toContain("-5");
		expect(collapsed).toContain("one.ts");
		expect(collapsed).toContain("two.ts");
		expect(collapsed).toContain("three.ts");
		expect(collapsed).not.toContain("four.ts");
		expect(collapsed).not.toContain("five.ts");
		expect(collapsed).toContain("Show 2 more files");
		expect(collapsed).not.toContain("max-h-[min(320px,45vh)]");

		mockExpanded = true;
		const expanded = renderToStaticMarkup(<TurnChangesCard turnId="t3" changes={changes} cwd="/repo" />);
		expect(expanded).toContain("one.ts");
		expect(expanded).toContain("four.ts");
		expect(expanded).toContain("five.ts");
		expect(expanded).toContain("Show fewer");
		expect(expanded).toContain("max-h-[min(320px,45vh)]");
	});
});
