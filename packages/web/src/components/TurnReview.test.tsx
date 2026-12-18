import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import "@/i18n";
import { TurnReview } from "./TurnReview";

vi.mock("@/lib/theme", () => ({ useShikiThemes: () => ["github-light", "github-dark"] }));
vi.mock("@/gui/adapters/file-navigation", () => ({ useFileNavigation: () => undefined }));

it("keeps repeated changes separate and makes the file list and workspace available", () => {
	const first = { path: "src/index.ts", diff: "-1 blue\n+1 green" };
	const second = { path: first.path, diff: "-1 green\n+1 pink" };
	const files = [
		{ path: first.path, diff: [first.diff, second.diff].join("\n"), parts: [first, second] },
		{ path: "README.md", diff: "+1 Hello" },
	];
	const page = { key: "turn:t", slot: "files", changes: { cwd: "/repo", files } };
	const html = renderToStaticMarkup(<TurnReview page={page} cwd="/repo" expanded git onExpand={vi.fn()} />);
	expect(html).toContain('aria-label="Changed files"');
	expect(html).toContain("Return to side panel");
	expect(html).toContain("Workspace changes");
	expect(html).toContain("Change 1");
	expect(html).toContain("Change 2");
	expect(html.match(/<table/g)).toHaveLength(3);
	expect(html).toContain("+3");
	expect(html).toContain("-2");
});

it("starts with combined replacements and exposes the original steps", () => {
	const path = "retry.ts";
	const files = [
		{
			path,
			diff: "-1 start\n+1 result",
			combined: true,
			parts: [
				{ path, diff: "-1 start\n+1 intermediate" },
				{ path, diff: "-1 intermediate\n+1 result" },
			],
		},
	];
	const html = renderToStaticMarkup(
		<TurnReview
			page={{ key: "turn:example", slot: "files", changes: { cwd: "/repo", files } }}
			cwd="/repo"
			expanded={false}
			git={false}
			onExpand={vi.fn()}
		/>,
	);
	expect(html).toContain("Show steps");
	expect(html).not.toContain("intermediate");
	expect(html).not.toContain("Workspace changes");
});

it("limits initial work while expanding a deep-linked file outside the first batch", () => {
	const files = Array.from({ length: 30 }, (_, n) => ({
		path: `${n}.txt`,
		diff: n === 28 ? Array.from({ length: 900 }, (_, i) => `+${i + 1} line_${i + 1}`).join("\n") : "+1 hello",
	}));
	const page = { key: "turn:big", slot: "files", changes: { cwd: "/repo", files, path: "28.txt" } };
	const html = renderToStaticMarkup(<TurnReview page={page} cwd="/repo" expanded git onExpand={vi.fn()} />);
	expect(html.match(/<table/g)).toHaveLength(9);
	expect(html).toContain("line_400");
	expect(html).not.toContain("line_401");
	expect(html).toContain("Show 400 more lines");
});
