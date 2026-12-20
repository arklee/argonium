import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_SIZE,
	densityForFonts,
	familyStack,
	getFonts,
	setFont,
	setTextDensity,
	systemFonts,
	TEXT_DENSITY_PRESETS,
} from "./fonts";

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

describe("system font defaults", () => {
	it.each([
		["MacIntel", "-apple-system", "ui-monospace"],
		["macOS", "-apple-system", "ui-monospace"],
		["Win32", '"Segoe UI Variable"', '"Cascadia Mono"'],
		["Windows", '"Segoe UI Variable"', '"Cascadia Mono"'],
		["Linux x86_64", "system-ui", "ui-monospace"],
	])("prefers native families on %s", (platform, text, code) => {
		const fonts = systemFonts(platform);
		expect(fonts.text.split(", ")[0]).toBe(text);
		expect(fonts.text).toContain('system-ui, "Geist Variable", sans-serif');
		expect(fonts.code.split(", ")[0]).toBe(code);
		expect(fonts.code).not.toContain("Geist");
	});

	it("keeps explicit choices ahead of the platform defaults", () => {
		expect(familyStack("text", "Geist Variable")).toBe(`"Geist Variable", ${familyStack("text", "")}`);
		expect(familyStack("code", "JetBrains Mono")).toBe(`"JetBrains Mono", ${familyStack("code", "")}`);
	});
});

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

	it("preserves the visible conversation size when saving an older density again", () => {
		save({ text: { family: "Inter", size: 15 }, code: { family: "", size: 14 } });
		expect(densityForFonts(getFonts())).toBe("comfortable");
		setFont("code", { family: "Menlo", size: 14 });
		expect(getFonts().text).toEqual({ family: "Inter", size: 16 });
		expect(getFonts().code).toEqual({ family: "Menlo", size: 14 });
	});
});

describe("text density presets", () => {
	it.each([
		["compact", 12, 14, 21, 8, 12, 17, 24, 2, 12, 24, 7, 13],
		["standard", 13, 15, 25, 12, 13, 20, 28, 3, 16, 32, 10, 16],
		["comfortable", 13, 16, 27, 13, 14, 22, 30, 4, 18, 36, 10, 16],
		["spacious", 14, 17, 29, 14, 15, 23, 32, 5, 22, 40, 12, 18],
	] as const)(
		"applies %s typography and layout density",
		(density, ui, text, line, gap, code, codeLine, rowH, gapProcess, gapReply, gapUser, bubbleY, bubbleX) => {
			const vars = new Map<string, string>();
			vi.stubGlobal("document", { documentElement: { style: { setProperty: vars.set.bind(vars) } } });
			setTextDensity(density);
			expect(densityForFonts(getFonts())).toBe(density);
			expect(vars.get("--ui-font-size")).toBe(`${ui}px`);
			expect(vars.get("--content-font-size")).toBe(`${text}px`);
			expect(Number(vars.get("--content-line-height")) * text).toBeCloseTo(line);
			expect(vars.get("--paragraph-gap")).toBe(`${gap}px`);
			expect(vars.get("--code-font-size")).toBe(`${code}px`);
			expect(vars.get("--code-line-height")).toBe(`${codeLine}px`);
			expect(vars.get("--process-row-h")).toBe(`${rowH}px`);
			expect(vars.get("--row-gap-process")).toBe(`${gapProcess}px`);
			expect(vars.get("--row-gap-reply")).toBe(`${gapReply}px`);
			expect(vars.get("--row-gap-user")).toBe(`${gapUser}px`);
			expect(vars.get("--bubble-py")).toBe(`${bubbleY}px`);
			expect(vars.get("--bubble-px")).toBe(`${bubbleX}px`);
		},
	);

	it("falls back layout density by nearest text size for custom font sizes", () => {
		const vars = new Map<string, string>();
		vi.stubGlobal("document", { documentElement: { style: { setProperty: vars.set.bind(vars) } } });
		setFont("text", { family: "", size: 12 });
		expect(vars.get("--process-row-h")).toBe("24px");
		expect(vars.get("--row-gap-process")).toBe("2px");
		setFont("text", { family: "", size: 20 });
		expect(vars.get("--process-row-h")).toBe("32px");
		expect(vars.get("--row-gap-process")).toBe("5px");
	});

	it("maps presets symmetrically and preserves custom font families", () => {
		setFont("text", { family: "Inter", size: DEFAULT_SIZE.text });
		setTextDensity("comfortable");
		expect(getFonts()).toEqual({
			text: { family: "Inter", size: TEXT_DENSITY_PRESETS.comfortable.text },
			code: { family: "", size: TEXT_DENSITY_PRESETS.comfortable.code },
		});
		expect(densityForFonts(getFonts())).toBe("comfortable");
	});

	it("clears storage when returning to standard without custom families and leaves custom sizes unmatched", () => {
		setTextDensity("spacious");
		expect(store.has("argon.fonts")).toBe(true);
		setTextDensity("standard");
		expect(store.has("argon.fonts")).toBe(false);
		expect(densityForFonts(getFonts())).toBe("standard");

		save({ text: { family: "", size: 17 }, code: { family: "", size: 13 } });
		expect(densityForFonts(getFonts())).toBeUndefined();
	});
});
