import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIZE, getFonts } from "./fonts";

const store = new Map<string, string>();

beforeEach(() => {
	store.clear();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => store.get(key) ?? null,
		setItem: (key: string, value: string) => store.set(key, value),
		removeItem: (key: string) => store.delete(key),
	});
});
afterEach(() => vi.unstubAllGlobals());

const save = (value: unknown) => store.set("argon.fonts", JSON.stringify(value));

describe("getFonts legacy migration", () => {
	it("treats sizes equal to the old ui / content / code defaults as unset", () => {
		save({ ui: { family: "", size: 13 }, content: { family: "Inter", size: 13 }, code: { family: "", size: 12.5 } });
		expect(getFonts()).toEqual({
			text: { family: "Inter", size: DEFAULT_SIZE.text },
			code: { family: "", size: DEFAULT_SIZE.code },
		});
	});

	it("keeps sizes the user chose, preferring content over ui", () => {
		save({ ui: { family: "Geist", size: 12 }, content: { family: "", size: 16 }, code: { family: "", size: 15 } });
		expect(getFonts()).toEqual({ text: { family: "", size: 16 }, code: { family: "", size: 15 } });
	});

	it("falls back to the ui entry when content is missing", () => {
		save({ ui: { family: "Geist", size: 15 } });
		expect(getFonts().text).toEqual({ family: "Geist", size: 15 });
	});

	it("reads the current layout as is, including sizes of 13", () => {
		save({ text: { family: "", size: 13 }, code: { family: "", size: 13 } });
		expect(getFonts()).toEqual({ text: { family: "", size: 13 }, code: { family: "", size: 13 } });
	});
});
