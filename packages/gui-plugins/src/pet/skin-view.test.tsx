import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { defaultSkin, moods } from "./skin.ts";
import { builtinSkin, fromInfo, SkinView } from "./skin-view.tsx";

it("uses the original Argon artwork for each mood", () => {
	for (const state of moods) {
		const html = renderToStaticMarkup(<SkinView skin={builtinSkin} state={state} width={96} height={96} />);
		expect(html).toContain(`<img src="${defaultSkin.states[state]}"`);
	}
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
