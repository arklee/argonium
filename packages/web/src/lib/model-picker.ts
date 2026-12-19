import type { ModelInfo, ModelRef } from "@argonium/shared";

export const modelKey = ({ provider, id }: ModelRef) => JSON.stringify([provider, id]);

export function providerLabels(models: ModelInfo[]) {
	const names = new Map(models.map((m) => [m.provider, m.providerName || m.provider]));
	const counts = new Map<string, number>();
	for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
	for (const [id, name] of names) if (counts.get(name)! > 1) names.set(id, `${name} · ${id}`);
	return names;
}

export function modelGroups(
	models: ModelInfo[],
	labels: Map<string, string>,
	query: string,
	{
		currentProvider,
		enabled,
		favorites,
	}: {
		currentProvider?: string;
		enabled?: ReadonlyMap<string, ModelRef>;
		favorites?: ReadonlySet<string>;
	} = {},
) {
	const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
	const groups = new Map<string, ModelInfo[]>();
	// Keep the current account first without reordering the list as the user browses.
	if (currentProvider) groups.set(currentProvider, []);
	for (const m of models) {
		if (favorites && !favorites.has(modelKey(m))) continue;
		// Searching also finds models outside the project's enabled list.
		if (!terms.length && enabled && !enabled.has(modelKey(m))) continue;
		if (terms.length) {
			const text = `${m.name} ${m.id} ${m.provider} ${labels.get(m.provider)}`.toLowerCase();
			if (!terms.every((term) => text.includes(term))) continue;
		}
		const group = groups.get(m.provider) ?? [];
		group.push(m);
		groups.set(m.provider, group);
	}
	if (currentProvider && !groups.get(currentProvider)?.length) groups.delete(currentProvider);
	return groups;
}

/** Browse one account by default. An empty filter explicitly requests all matching accounts. */
export function modelRows(groups: Map<string, ModelInfo[]>, preferred?: string) {
	const provider = preferred === "" || (preferred && groups.has(preferred)) ? preferred : groups.keys().next().value;
	return { provider, rows: provider ? groups.get(provider)! : [...groups.values()].flat() };
}
