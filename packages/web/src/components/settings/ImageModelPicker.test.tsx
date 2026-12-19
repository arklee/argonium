import type { AiServiceChoice } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { t } from "@/i18n";
import { ImageModelPicker, imageModelFor, imageModelIds } from "./ImageModelPicker";

const base = { id: "provider:a", name: "A", ready: true, type: "provider" as const };
function picker(choice: AiServiceChoice) {
	return renderToStaticMarkup(<ImageModelPicker choice={choice} model={imageModelFor(choice)} change={vi.fn()} />);
}
it("keeps auto selection on Codex and lists explicit variants as requests", () => {
	const choice = { ...base, image: { route: "codex" as const } };
	expect(imageModelFor(choice)).toBe("");
	const html = picker(choice);
	expect(html).toContain(t("settings.aiServices.codexAuto"));
	expect(html).not.toContain(t("settings.aiServices.loadModels"));
	const ids = imageModelIds(choice);
	for (const v of ["2.5", "2.6"])
		for (const variant of ["flare", "sunburst"]) expect(ids).toContain(`gpt-image-${v}-${variant}`);
	expect(ids).toContain("gpt-image-2.5");
});
it("offers refresh for API accounts and preserves custom IDs", () => {
	const choice = { ...base, image: { route: "openai" as const } };
	expect(imageModelFor(choice)).toBe("gpt-image-2.6-flare");
	expect(picker(choice)).toContain(t("settings.aiServices.loadModels"));
	const ids = imageModelIds(choice, ["gpt-image-2", "new-image"]);
	expect(ids).not.toContain("gpt-image-2.5");
	expect(ids.filter((id) => id === "gpt-image-2")).toHaveLength(1);
	expect(ids).toContain("new-image");
	const html = picker({ ...base, image: { route: "compatible", savedModel: "org/my-image" } });
	expect(html).not.toContain(t("settings.aiServices.loadModels"));
	expect(html).toContain('value="org/my-image"');
});
