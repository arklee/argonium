export type Size = { width: number; height: number };
export type Anchor = { x: number; y: number; dock?: "left" | "right"; monitor?: string };

export const MARGIN = 16;
const SNAP = 12;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max));

/** The saved position is the bottom centre of the handle, never that of its open panel. */
export function place(anchor: Anchor, viewport: Size, size: Size, handle?: Size) {
	const base = handle ?? size;
	const dock = handle && anchor.dock;
	const half = base.width / 2;
	const cx = dock
		? dock === "left"
			? half
			: viewport.width - half
		: clamp(anchor.x * viewport.width, MARGIN + half, viewport.width - MARGIN - half);
	const bottom = clamp(anchor.y * viewport.height, MARGIN + base.height, viewport.height - MARGIN);
	const above = bottom - base.height - MARGIN;
	const under = viewport.height - MARGIN - bottom;
	// Measure against the larger side first. Limiting to the current side here would
	// prevent a growing panel from ever reporting that it needs to flip.
	const space = Math.max(0, above, under);
	const below = !!handle && above < under && size.height - base.height > above;
	const width = Math.max(size.width, base.width);
	const height = clamp(size.height, base.height, base.height + space);
	const inset = dock ? 0 : MARGIN;
	const left = Math.round(clamp(cx - width / 2, inset, viewport.width - inset - width));
	const top = Math.round(bottom - (below ? base.height : height));
	return {
		left,
		top,
		width,
		height,
		placement: { center: cx - left, below, space, dock },
	};
}

/** Snap only after an intentional drop, not on a resize or a panel opening. */
export function drop(x: number, y: number, viewport: Size, base: Size, dockable: boolean): Anchor {
	const half = base.width / 2;
	const side = x < viewport.width / 2 ? "left" : "right";
	const distance = Math.min(x, viewport.width - x);
	const threshold = Math.min(half + MARGIN + SNAP, viewport.width / 3);
	const dock = dockable && distance <= threshold ? side : undefined;
	return {
		x: clamp(x, half + MARGIN, viewport.width - half - MARGIN) / viewport.width,
		y: clamp(y, base.height + MARGIN, viewport.height - MARGIN) / viewport.height,
		dock,
	};
}
