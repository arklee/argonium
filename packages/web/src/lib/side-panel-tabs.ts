export type SidePanelTabMode = "full" | "compact" | "icons" | "overflow";

export interface SidePanelTabLayout {
	mode: SidePanelTabMode;
	visibleIds: string[];
	overflowIds: string[];
}

export interface ComputeSidePanelTabLayoutParams {
	containerWidth: number;
	tabIds: readonly string[];
	activeId: string;
	fullWidths: readonly number[];
	iconWidths: readonly number[];
	moreButtonWidth: number;
	gap: number;
}

function totalWidth(widths: readonly number[], gap: number): number {
	if (widths.length === 0) return 0;
	let total = 0;
	for (const width of widths) total += width;
	return total + (widths.length - 1) * gap;
}

/**
 * Compute how the side-panel tabs fit in `containerWidth`, stepping down from full labels -> active-only
 * label -> icon-only -> icon-only with an overflow menu while keeping the active tab visible.
 */
export function computeSidePanelTabLayout({
	containerWidth,
	tabIds,
	activeId,
	fullWidths,
	iconWidths,
	moreButtonWidth,
	gap,
}: ComputeSidePanelTabLayoutParams): SidePanelTabLayout {
	const count = tabIds.length;
	if (count === 0) {
		return { mode: "full", visibleIds: [], overflowIds: [] };
	}
	if (containerWidth <= 0 || fullWidths.length !== count || iconWidths.length !== count) {
		return { mode: "full", visibleIds: [...tabIds], overflowIds: [] };
	}

	if (totalWidth(fullWidths, gap) <= containerWidth) {
		return { mode: "full", visibleIds: [...tabIds], overflowIds: [] };
	}

	const rawActiveIdx = tabIds.indexOf(activeId);
	const activeIdx = Math.max(rawActiveIdx, 0);

	const compactWidths = iconWidths.map((iconWidth, idx) =>
		idx === activeIdx ? (fullWidths[idx] ?? iconWidth) : iconWidth,
	);
	if (totalWidth(compactWidths, gap) <= containerWidth) {
		return { mode: "compact", visibleIds: [...tabIds], overflowIds: [] };
	}

	if (count === 1 || totalWidth(iconWidths, gap) <= containerWidth) {
		return { mode: "icons", visibleIds: [...tabIds], overflowIds: [] };
	}

	const budget = Math.max(0, containerWidth - moreButtonWidth - gap);
	const visibleIndices: number[] = [];
	let used = 0;
	for (let i = 0; i < count; i++) {
		const w = iconWidths[i] ?? 0;
		const next = visibleIndices.length === 0 ? w : used + gap + w;
		if (next > budget) break;
		visibleIndices.push(i);
		used = next;
	}

	if (!visibleIndices.includes(activeIdx)) {
		const activeWidth = iconWidths[activeIdx] ?? 0;
		while (visibleIndices.length > 0) {
			const needed = used + gap + activeWidth;
			if (needed <= budget) break;
			const removedIdx = visibleIndices.pop();
			if (removedIdx !== undefined) {
				const removedWidth = iconWidths[removedIdx] ?? 0;
				used = visibleIndices.length === 0 ? 0 : used - gap - removedWidth;
			}
		}
		visibleIndices.push(activeIdx);
	}

	const visibleSet = new Set(visibleIndices);
	const visibleIds = visibleIndices.map((idx) => tabIds[idx]).filter((id): id is string => id !== undefined);
	const overflowIds = tabIds.filter((_, idx) => !visibleSet.has(idx));

	return { mode: "overflow", visibleIds, overflowIds };
}
