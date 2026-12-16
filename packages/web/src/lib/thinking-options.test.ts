import { type ModelInfo, THINKING_LEVELS } from "@argonium/shared";
import { expect, it } from "vitest";
import { thinkingOptions } from "./thinking-options";

const modern = { supportsMax: true };
const legacy = { supportsMax: false };
const model = { provider: "openai", id: "astra", name: "Astra", reasoning: true };
const catalog: ModelInfo[] = [
	{ ...model, thinkingLevels: ["low", "medium", "high", "xhigh", "max"] },
	{ ...model, provider: "openai-codex", thinkingLevels: ["minimal", "low", "medium", "high", "xhigh", "max"] },
];

it("matches a fixed override or agent file by provider and id", () => {
	expect(thinkingOptions(catalog, model, "max", modern).levels).toEqual(catalog[0]?.thinkingLevels);
	expect(thinkingOptions(catalog, "openai-codex/astra", "minimal", modern).levels).toEqual(catalog[1]?.thinkingLevels);
});

it("keeps generic choices for global defaults, inherited models and unknown capabilities", () => {
	expect(thinkingOptions(catalog, model, "off", { ...modern, global: true })).toEqual({
		levels: THINKING_LEVELS,
		unsupported: "off",
	});
	for (const spec of [undefined, "astra", "missing/astra", model]) {
		expect(thinkingOptions([model], spec, "max", modern)).toEqual({ levels: THINKING_LEVELS, unsupported: undefined });
	}
});

it("does not offer max on legacy backends even if the catalog advertises it", () => {
	const six = ["off", "minimal", "low", "medium", "high", "xhigh"];
	expect(thinkingOptions([model], model, "low", legacy).levels).toEqual(six);
	expect(thinkingOptions(catalog, undefined, undefined, legacy).levels).toEqual(six);
	expect(thinkingOptions(catalog, model, "low", { ...legacy, global: true }).levels).toEqual(six);
	expect(thinkingOptions(catalog, model, "low", legacy).levels).toEqual(["low", "medium", "high", "xhigh"]);
	expect(thinkingOptions([model], model, "max", legacy)).toEqual({ levels: ["max", ...six], unsupported: "max" });
});

it("keeps an unsupported selection visible after refresh and restores it when supported", () => {
	const sparse = ["low", "medium", "xhigh"];
	expect(thinkingOptions([{ ...model, thinkingLevels: sparse }], model, "max", modern)).toEqual({
		levels: ["max", ...sparse],
		unsupported: "max",
	});
	expect(
		thinkingOptions([{ ...model, reasoning: false, thinkingLevels: ["off"] }], model, undefined, modern).levels,
	).toEqual(["off"]);
	expect(thinkingOptions(catalog, model, "max", modern).unsupported).toBeUndefined();
});
