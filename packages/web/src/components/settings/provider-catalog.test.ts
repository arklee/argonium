import { expect, it } from "vitest";
import { catalogItems, selectItems } from "./provider-catalog";

it("merges discovery without enabling new models or overwriting local details", () => {
	const original = { models: [{ id: "local", name: "My model", contextWindow: 4096 }], hidden: ["b", "missing"] };
	const rows = catalogItems(original, [{ id: "a" }, { id: "b" }], [{ id: "local" }, { id: "new" }, { id: "new" }]);
	expect(rows.map((m) => [m.id, m.enabled])).toEqual([
		["a", true],
		["b", false],
		["local", true],
		["new", false],
	]);
	const selected = selectItems(
		original,
		rows.filter((m) => m.id !== "a"),
		true,
	);
	expect(selected).toEqual({ models: [...original.models, { id: "new" }], hidden: ["missing"] });
	const off = selectItems(selected, catalogItems(selected, [], []), false);
	expect(off.models[0]?.contextWindow).toBe(4096);
	expect(off.hidden).toEqual(["missing", "local", "new"]);
});
