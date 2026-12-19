import type { ModelInfo } from "@argonium/shared";
import { expect, it } from "vitest";
import { modelGroups, modelKey, modelRows, providerLabels } from "./model-picker";

const personal = { provider: "personal", providerName: "OpenAI", id: "gpt", name: "Astra", reasoning: true };
const work = { ...personal, provider: "work" };
const mini = { ...personal, id: "gpt-mini", name: "Mini" };
const models: ModelInfo[] = [personal, work, mini];
const labels = providerLabels(models);

it("opens just the current account, falling back to the first available account", () => {
	const groups = modelGroups(models, labels, "");
	expect(modelRows(groups, "work")).toEqual({ provider: "work", rows: [work] });
	expect(modelRows(groups, "removed")).toEqual({ provider: "personal", rows: [personal, mini] });
	expect(modelRows(groups).rows).toEqual([personal, mini]);
	expect(modelRows(groups, "").rows).toEqual([personal, mini, work]);
	expect(modelRows(new Map()).rows).toEqual([]);
});

it("disambiguates duplicate provider names and searches account, model name and ID together", () => {
	expect(labels.get("work")).toBe("OpenAI · work");
	const groups = modelGroups(models, labels, "OPENAI astra gpt");
	expect(modelRows(groups, "").rows).toEqual([personal, work]);
	expect(modelRows(groups, "work").rows).toEqual([work]);
	expect(modelRows(modelGroups(models, labels, "work astra")).rows).toEqual([work]);
});

it("keeps the current provider first when it has results, not as an empty heading", () => {
	const options = { currentProvider: "work" };
	expect([...modelGroups(models, labels, "", options).keys()]).toEqual(["work", "personal"]);
	expect([...modelGroups(models, labels, "mini", options).keys()]).toEqual(["personal"]);
});

it("search can go beyond enabled models without mixing up favorites across accounts", () => {
	const enabled = new Map([[modelKey(work), work]]);
	const favorites = new Set([modelKey(personal)]);
	expect(modelRows(modelGroups(models, labels, "", { enabled })).rows).toEqual([work]);
	expect(modelGroups(models, labels, "", { enabled, favorites }).size).toBe(0);
	expect(modelRows(modelGroups(models, labels, "astra", { enabled, favorites }), "").rows).toEqual([personal]);
});
