import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import "@/i18n";
import { DiffView } from "./DiffView";

const diff = Array.from({ length: 5000 }, (_, i) => `+${i + 1} line ${i + 1}`).join("\n");

it("limits the first page of a large diff while keeping original row indices", () => {
	const html = renderToStaticMarkup(<DiffView diff={diff} />);
	expect(html.match(/<tr /g)).toHaveLength(400);
	expect(html).toContain('data-row="399"');
	expect(html).not.toContain("line 401");
	expect(html).toContain("Show 400 more lines");
});

it("reveals a focused review row beyond the first page", () => {
	const html = renderToStaticMarkup(<DiffView diff={diff} focusIndex={420} />);
	expect(html).toContain('data-row="420"');
	expect(html).toContain("line 421");
	expect(html).not.toContain('data-row="421"');
});

it("omits the expansion control when the entire file is visible", () => {
	const html = renderToStaticMarkup(<DiffView diff="+1 text" />);
	expect(html).not.toContain("<button");
});
