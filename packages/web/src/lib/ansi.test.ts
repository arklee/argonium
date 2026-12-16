import { describe, expect, it } from "vitest";
import { ansiCss, parseAnsi } from "./ansi";

describe("parseAnsi", () => {
	it("splits styled runs and resets", () => {
		expect(parseAnsi("a\x1b[1;31mb\x1b[22mc\x1b[0md")).toEqual([
			{ text: "a", style: {}, href: undefined },
			{ text: "b", style: { bold: true, fg: "#f14c4c" }, href: undefined },
			{ text: "c", style: { fg: "#f14c4c", bold: undefined, dim: undefined }, href: undefined },
			{ text: "d", style: {}, href: undefined },
		]);
	});

	it("reads 256 and truecolor", () => {
		expect(parseAnsi("\x1b[38;5;196mx")[0]?.style.fg).toBe("rgb(255, 0, 0)");
		expect(parseAnsi("\x1b[48;2;1;2;3mx")[0]?.style.bg).toBe("rgb(1, 2, 3)");
		expect(parseAnsi("\x1b[38;5;244mx")[0]?.style.fg).toBe("rgb(128, 128, 128)");
	});

	it("keeps http links from OSC 8 and drops other escapes", () => {
		const segments = parseAnsi("\x1b]8;;https://example.com\x07site\x1b]8;;\x07 \x1b_pi:c\x07end\x1b[2K");
		expect(segments).toEqual([
			{ text: "site", style: {}, href: "https://example.com" },
			{ text: " end", style: {}, href: undefined },
		]);
		expect(parseAnsi("\x1b]8;;javascript:alert(1)\x07x")[0]?.href).toBeUndefined();
	});

	it("merges adjacent text with equal styles", () => {
		expect(parseAnsi("\x1b[1ma\x1b[1mb")).toEqual([{ text: "ab", style: { bold: true }, href: undefined }]);
	});

	it("uses a custom 16-color palette when provided", () => {
		const palette = Array.from({ length: 16 }, (_, i) => `#${String(i).padStart(2, "0")}0000`);
		expect(parseAnsi("\x1b[31mred\x1b[94mblue", palette)).toEqual([
			{ text: "red", style: { fg: "#010000" }, href: undefined },
			{ text: "blue", style: { fg: "#120000" }, href: undefined },
		]);
	});
});

describe("ansiCss", () => {
	it("swaps colors for inverse and maps attributes", () => {
		expect(ansiCss({ inverse: true, bold: true, underline: true }, { fg: "#fff", bg: "#000" })).toEqual({
			color: "#000",
			backgroundColor: "#fff",
			fontWeight: "600",
			textDecoration: "underline",
		});
	});
});
