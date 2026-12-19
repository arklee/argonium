import { type RefObject, useCallback, useEffect, useRef } from "react";

/** Correct once after the virtualizer has measured the new height, not on every animation frame. */
export function useScrollAnchor(scroller: RefObject<HTMLElement | null>) {
	const frame = useRef<number>(undefined);
	useEffect(
		() => () => {
			if (frame.current !== undefined) cancelAnimationFrame(frame.current);
		},
		[],
	);
	return useCallback(
		(rowKey: string, afterFold?: (row: HTMLElement) => void) => {
			if (frame.current !== undefined) cancelAnimationFrame(frame.current);
			const view = scroller.current;
			const row = view?.querySelector<HTMLElement>(`[data-row-key="${CSS.escape(rowKey)}"]`);
			if (!view || !row) return;
			const top = row.getBoundingClientRect().top;
			frame.current = requestAnimationFrame(() => {
				frame.current = requestAnimationFrame(() => {
					frame.current = undefined;
					if (!view.contains(row)) return;
					const moved = row.getBoundingClientRect().top - top;
					if (Math.abs(moved) >= 0.5) view.scrollTop += moved;
					afterFold?.(row);
				});
			});
		},
		[scroller],
	);
}
