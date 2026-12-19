import { expect, it } from "vitest";
import { type Anchor, drop, MARGIN, place, type Size } from "./placement";

const screen = { width: 1280, height: 800 };
const pet = { width: 120, height: 104 };
const tab = { width: 36, height: 44 };

function handlePosition(anchor: Anchor, viewport: Size, handle: Size, frame: Size) {
	const { left, top, width, height, placement } = place(anchor, viewport, frame, handle);
	expect(left).toBeGreaterThanOrEqual(0);
	expect(top).toBeGreaterThanOrEqual(MARGIN);
	expect(left + width).toBeLessThanOrEqual(viewport.width);
	expect(top + height).toBeLessThanOrEqual(viewport.height - MARGIN);
	return { x: left + placement.center, y: top + (placement.below ? handle.height : height) };
}

it("keeps the handle still as panels, menus and reminders grow at all four corners", () => {
	for (const viewport of [screen, { width: 350, height: 320 }]) {
		for (const x of [0, 0.5, 1]) {
			for (const y of [0, 0.5, 1]) {
				const anchor = { x, y };
				const start = handlePosition(anchor, viewport, pet, pet);
				for (const width of [200, 240, 300]) {
					expect(handlePosition(anchor, viewport, pet, { width, height: 500 })).toEqual(start);
				}
			}
		}
	}
});

it("only flips below when needed, without moving the pet", () => {
	const anchor = { x: 0.5, y: 0.3 };
	const small = { width: 240, height: 180 };
	const large = { width: 300, height: 460 };
	expect(place(anchor, screen, small, pet).placement.below).toBe(false);
	expect(place(anchor, screen, large, pet).placement.below).toBe(true);
	expect(handlePosition(anchor, screen, pet, large)).toEqual(handlePosition(anchor, screen, pet, small));
});

it("only snaps on a deliberate drop, keeps the tab flush on resize and releases on drag out", () => {
	for (const x of [-100, 1270]) {
		const anchor = drop(x, 480, screen, pet, true);
		expect(anchor.dock).toBe(x < 0 ? "left" : "right");
		const resized = { width: 720, height: 600 };
		const start = handlePosition(anchor, resized, tab, tab);
		expect(start.x).toBe(x < 0 ? 18 : 702);
		expect(handlePosition(anchor, resized, tab, { width: 300, height: 360 })).toEqual(start);
		expect(drop(x, 480, screen, pet, false).dock).toBeUndefined();
	}
	expect(drop(60, 480, screen, tab, true).dock).toBeUndefined();
	expect(drop(100, 480, screen, pet, true).dock).toBeUndefined();
});
