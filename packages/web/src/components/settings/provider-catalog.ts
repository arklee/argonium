import type { CustomModelConfig } from "@argonium/shared";

export interface CatalogSelection {
	models: CustomModelConfig[];
	hidden: string[];
}

export interface CatalogItem extends CustomModelConfig {
	enabled: boolean;
	source: "builtin" | "custom" | "discovered";
}

/** Discovery only proposes additions. A missing result never deletes a manual entry or its overrides. */
export function catalogItems(
	selection: CatalogSelection,
	builtin: CustomModelConfig[],
	discovered: CustomModelConfig[],
) {
	const rows = new Map<string, CatalogItem>();
	const hidden = new Set(selection.hidden);
	for (const model of builtin) rows.set(model.id, { ...model, source: "builtin", enabled: !hidden.has(model.id) });
	for (const model of selection.models) {
		rows.set(model.id, { ...rows.get(model.id), ...model, source: "custom", enabled: !hidden.has(model.id) });
	}
	for (const model of discovered) {
		if (!rows.has(model.id)) rows.set(model.id, { ...model, source: "discovered", enabled: false });
	}
	return [...rows.values()];
}

export function selectItems(selection: CatalogSelection, items: CatalogItem[], enabled: boolean): CatalogSelection {
	const hidden = new Set(selection.hidden);
	const models = new Map(selection.models.map((m) => [m.id, m]));
	for (const { id, source } of items) {
		if (enabled) {
			hidden.delete(id);
			if (source === "discovered" && !models.has(id)) models.set(id, { id });
		} else if (source !== "discovered") hidden.add(id);
	}
	return { models: [...models.values()], hidden: [...hidden] };
}
