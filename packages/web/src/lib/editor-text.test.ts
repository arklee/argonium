import { describe, expect, it } from "vitest";
import { detectEol, normalizeEol, restoreEol } from "./editor-text";

describe("editor line endings", () => {
	it("detects the dominant ending", () => {
		expect(detectEol("a\nb\n")).toBe("lf");
		expect(detectEol("a\r\nb\r\n")).toBe("crlf");
		expect(detectEol("a\r\nb\r\nc\n")).toBe("crlf");
		expect(detectEol("a\r\nb\nc\n")).toBe("lf");
		expect(detectEol("no breaks")).toBe("lf");
		expect(detectEol("\n")).toBe("lf");
	});

	it("normalizes CRLF and lone CR to LF", () => {
		expect(normalizeEol("a\r\nb\rc\n")).toBe("a\nb\nc\n");
		expect(normalizeEol("plain")).toBe("plain");
	});

	it("round-trips a CRLF file", () => {
		const original = "one\r\ntwo\r\n";
		expect(restoreEol(normalizeEol(original), detectEol(original))).toBe(original);
		expect(restoreEol("a\nb", "lf")).toBe("a\nb");
	});
});
