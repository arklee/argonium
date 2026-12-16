import { type RefObject, useCallback, useEffect, useRef } from "react";

/** A little past Collapse's 200 ms, so the last frame of the fold is corrected too. */
const HOLD_MS = 320;

/**
 * Keep one transcript row where it is on screen while the rows around it change height (a fold opening
 * or shutting above or below it). Call it before the change: it notes the row's position, then for a
 * few frames scrolls by however far the row has moved. Rows are found by their `data-row-key`.
 */
export function useScrollAnchor(scroller: RefObject<HTMLElement | null>): (rowKey: string) => void {
	const frame = useRef<number>(undefined);
	useEffect(
		() => () => {
			if (frame.current !== undefined) cancelAnimationFrame(frame.current);
		},
		[],
	);
	return useCallback(
		(rowKey: string) => {
			const find = () => scroller.current?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(rowKey)}"]`);
			const start = find();
			if (!start) return;
			const top = start.getBoundingClientRect().top;
			const until = performance.now() + HOLD_MS;
			if (frame.current !== undefined) cancelAnimationFrame(frame.current);
			const step = () => {
				const view = scroller.current;
				const row = find();
				if (view && row) {
					const moved = row.getBoundingClientRect().top - top;
					if (Math.abs(moved) >= 0.5) view.scrollTop += moved;
				}
				frame.current = performance.now() < until ? requestAnimationFrame(step) : undefined;
			};
			frame.current = requestAnimationFrame(step);
		},
		[scroller],
	);
}
