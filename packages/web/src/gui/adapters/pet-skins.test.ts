import { describe, expect, it } from "vitest";
import { normalizePetSkin } from "./pet-skins";

const png = "data:image/png;base64,iVBORw0KGgo=";
const frame = { x: 0, y: 0, w: 16, h: 16, duration: 1 };

describe("normalizePetSkin", () => {
	it("normalizes images, sheets and size", () => {
		const skin = normalizePetSkin({
			size: { width: 9999, height: 40.4 },
			states: { idle: png, working: { sheet: png, frames: [frame], direction: "pingpong" }, bogus: 1 },
		});
		expect(skin.size).toEqual({ width: 512, height: 40 });
		expect(skin.states.idle).toEqual({ kind: "image", url: png });
		expect(skin.states.working).toEqual({
			kind: "sheet",
			url: png,
			frames: [{ ...frame, duration: 16 }],
			direction: "pingpong",
		});
		expect(Object.keys(skin.states)).toEqual(["idle", "working"]);
		expect(normalizePetSkin({ states: { idle: png } }).size).toEqual({ width: 128, height: 128 });
	});

	it("rejects remote URLs, scripts, missing idle and bad frames", () => {
		const bad = [
			{ states: { idle: "https://example.com/pet.png" } },
			{ states: { idle: "data:text/html,<script>alert(1)</script>" } },
			{ states: { working: png } },
			{ states: { idle: { sheet: png, frames: [] } } },
			{ states: { idle: { sheet: png, frames: [{ ...frame, w: 0 }] } } },
			{ states: { idle: { sheet: png, frames: Array(513).fill(frame) } } },
			{ states: { idle: { sheet: png, frames: [frame], direction: "sideways" } } },
			{ states: { idle: png }, size: { width: "big", height: 1 } },
			{ states: { idle: `data:image/png;base64,${"A".repeat(8 * 1024 * 1024)}` } },
			null,
		];
		for (const item of bad) expect(() => normalizePetSkin(item)).toThrow();
	});
});
