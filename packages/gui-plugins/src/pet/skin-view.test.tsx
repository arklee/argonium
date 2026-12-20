import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { PET_STATES } from "./package/index.ts";
import { builtinSkin, fromInfo, SkinView } from "./skin-view.tsx";

it("renders all Argon states with live theme colors and distinct gradient references", () => {
	const html = renderToStaticMarkup(
		PET_STATES.map((state) => <SkinView key={state} skin={builtinSkin} state={state} width={96} height={96} />),
	);
	const ids = [...html.matchAll(/<radialGradient id="([^"]+)"/g)].map((match) => match[1]);
	expect(new Set(ids).size).toBe(PET_STATES.length);
	for (const id of ids) expect(html).toContain(`fill="url(#${id})"`);
	expect(html).toContain("var(--primary)");
	expect(html).toContain("var(--primary-foreground)");
});

it("keeps third-party artwork isolated even when named Argon and missing a drag frame", () => {
	const skin = fromInfo({
		id: "argon",
		title: "Argon",
		size: { width: 96, height: 96 },
		states: { idle: { kind: "image", url: "data:image/svg+xml,%3Csvg%2F%3E" } },
	});
	const html = renderToStaticMarkup(<SkinView skin={skin} state="drag" width={96} height={96} />);
	expect(html).toContain('<img src="data:image/svg+xml,');
	expect(html).not.toContain("<svg");
});
