import { afterEach, expect, it, vi } from "vitest";
import { animateFold, foldTiming } from "./fold-motion";

afterEach(() => vi.unstubAllGlobals());

it("paces folds by distance but does not move a screenful of text or exceed the virtual buffer", () => {
	const short = foldTiming(100, 800, true);
	const long = foldTiming(680, 800, true);
	expect(long.reveal).toBe(true);
	expect(long.duration).toBeGreaterThan(short.duration);
	expect(foldTiming(680, 800, false).duration).toBeLessThan(long.duration);
	expect(foldTiming(680, 400, true).reveal).toBe(false);
	expect(foldTiming(1200, 1400, true).reveal).toBe(false);
});

it("skips motion in hidden tabs and when reduced motion is requested", () => {
	const element = { animate: vi.fn() } as unknown as HTMLElement;
	vi.stubGlobal("document", { hidden: true });
	expect(animateFold(element, true, true, vi.fn())).toBeUndefined();
	vi.stubGlobal("document", { hidden: false });
	vi.stubGlobal("window", { matchMedia: () => ({ matches: true }) });
	expect(animateFold(element, false, true, vi.fn())).toBeUndefined();
	expect(element.animate).not.toHaveBeenCalled();
});

it("reveals a group without animating layout and reverses the following rows in sync", () => {
	vi.stubGlobal("document", { hidden: false });
	vi.stubGlobal("Node", { DOCUMENT_POSITION_FOLLOWING: 4 });
	const effect = () => ({ cancel: vi.fn(), reverse: vi.fn(), onfinish: null });
	const fold = effect();
	const shift = effect();
	const row = { closest: () => view, compareDocumentPosition: (node: unknown) => (node === row ? 0 : 4) };
	const next = { closest: () => view, getBoundingClientRect: () => ({ top: 80 }), animate: vi.fn(() => shift) };
	const offscreen = { ...next, getBoundingClientRect: () => ({ top: 820 }), animate: vi.fn() };
	const view = {
		clientHeight: 800,
		getBoundingClientRect: () => ({ bottom: 800 }),
		querySelectorAll: () => [row, next, offscreen],
	};
	const animate = vi.fn(() => fold);
	const element = { closest: () => row, getBoundingClientRect: () => ({ height: 680 }), animate };
	const motion = animateFold(element as unknown as HTMLElement, true, true, vi.fn());
	expect(animate).toHaveBeenCalledWith(
		[expect.objectContaining({ clipPath: "inset(0 0 100% 0)" }), expect.objectContaining({ clipPath: "inset(0)" })],
		expect.anything(),
	);
	expect(next.animate).toHaveBeenCalledWith([{ translate: "0 -680px" }, { translate: "0 0" }], expect.anything());
	expect(offscreen.animate).not.toHaveBeenCalled();
	motion?.reverse();
	motion?.cancel();
	for (const animation of [fold, shift]) {
		expect(animation.reverse).toHaveBeenCalledOnce();
		expect(animation.cancel).toHaveBeenCalledOnce();
	}
	expect(fold.onfinish).toBeNull();
});
