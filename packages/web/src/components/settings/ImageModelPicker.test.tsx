import type { AiServiceChoice } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ImageModelPicker, imageModelFor } from "./ImageModelPicker";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock("@/stores/app", () => ({ getClient: vi.fn() }));
const base = { id: "provider:a", name: "A", ready: true, type: "provider" as const };
function picker(choice: AiServiceChoice) {
	return renderToStaticMarkup(<ImageModelPicker choice={choice} model={imageModelFor(choice)} change={vi.fn()} />);
}
it("keeps auto selection on Codex and lists explicit variants as requests", () => {
	const choice = { ...base, image: { route: "codex" as const } };
	expect(imageModelFor(choice)).toBe("");
	const html = picker(choice);
	expect(html).toContain("codexAuto");
	expect(html).not.toContain("loadModels");
	for (const v of ["2.5", "2.6"])
		for (const variant of ["flare", "sunburst"]) expect(html).toContain(`gpt-image-${v}-${variant}`);
});
it("offers refresh for API accounts and preserves custom IDs", () => {
	const choice = { ...base, image: { route: "openai" as const } };
	expect(imageModelFor(choice)).toBe("gpt-image-2.6-flare");
	expect(picker(choice)).toContain("loadModels");
	const html = picker({ ...base, image: { route: "compatible", savedModel: "org/my-image" } });
	expect(html).not.toContain("loadModels");
	expect(html).toContain('value="org/my-image"');
});
