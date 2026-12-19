import { reducedMotion } from "./smooth-text";

/** Only move rows within the virtualizer's mounted buffer. For a very tall group, a short
 * entrance is easier to follow than pushing an entire screen of text past the reader. */
export function foldTiming(height: number, viewport: number, open: boolean) {
	const reveal = height > 0 && height <= Math.min(900, viewport);
	return {
		reveal,
		duration: reveal ? Math.round((open ? 145 : 115) + height * 0.11) : open ? 160 : 110,
	};
}

/** Virtua positions the rows below a group at their final offset before paint. Undo that
 * displacement visually, not by changing their layout or scaling text. On exit do the reverse. */
export function animateFold(element: HTMLElement, open: boolean, moveRows: boolean, onFinish: () => void) {
	if (!element.animate || document.hidden || reducedMotion()) return;
	const row = moveRows ? element.closest<HTMLElement>("[data-row-key]") : null;
	const view = row?.closest<HTMLElement>(".argon-chat");
	const height = view ? element.getBoundingClientRect().height : 0;
	const { reveal, duration } = foldTiming(height, view?.clientHeight ?? 0, open);
	const following: HTMLElement[] = [];
	if (reveal && view && row) {
		const bottom = view.getBoundingClientRect().bottom;
		// Read before starting any animations. At this point virtua still has the old offsets.
		for (const next of view.querySelectorAll<HTMLElement>("[data-row-key]")) {
			if (!(row.compareDocumentPosition(next) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
			if (next.closest(".argon-chat") !== view) continue;
			if (next.getBoundingClientRect().top - (open ? 0 : height) >= bottom) break;
			following.push(next);
		}
	}
	const options: KeyframeAnimationOptions = {
		duration,
		easing: "cubic-bezier(0.22, 0.72, 0.24, 1)",
		fill: "both",
	};
	const play = (node: HTMLElement, from: Keyframe, to: Keyframe) =>
		node.animate(open ? [from, to] : [to, from], options);
	const fold = reveal
		? play(element, { clipPath: "inset(0 0 100% 0)", opacity: 0.35 }, { clipPath: "inset(0)", opacity: 1 })
		: play(element, { translate: "0 -6px", opacity: 0 }, { translate: "0 0", opacity: 1 });
	const shifts = following.map((next) => play(next, { translate: `0 -${height}px` }, { translate: "0 0" }));
	fold.onfinish = onFinish;
	return {
		reverse() {
			fold.reverse();
			for (const shift of shifts) shift.reverse();
		},
		cancel() {
			fold.onfinish = null;
			fold.cancel();
			for (const shift of shifts) shift.cancel();
		},
	};
}
