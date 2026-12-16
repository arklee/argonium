import { describe, expect, it } from "vitest";
import { isValidFileName } from "./file-name.ts";

describe("isValidFileName", () => {
	it("validates single segments and Windows names", () => {
		for (const name of ["", ".", "..", "a/b", "a\\b", "a\0b", "a\nb"]) expect(isValidFileName(name, false)).toBe(false);
		for (const name of ["CON", "nul.txt", "com9.log", "LPT1", "a.", "a ", "a:b"])
			expect(isValidFileName(name, true)).toBe(false);
		for (const name of [".env", "readme.md", "COM10", "console.txt"]) expect(isValidFileName(name, true)).toBe(true);
	});
});
