import { describe, expect, it } from "vitest";
import { unifiedToDisplay } from "./unified-diff";

describe("unifiedToDisplay", () => {
	it("numbers lines from hunk headers and drops file headers", () => {
		const diff = [
			"diff --git a/a.ts b/a.ts",
			"index 1..2 100644",
			"--- a/a.ts",
			"+++ b/a.ts",
			"@@ -1,3 +1,3 @@",
			" one",
			"-two",
			"+TWO",
			" three",
			"@@ -10,2 +10,3 @@ function f() {",
			" ten",
			"+eleven",
			" twelve",
			"\\ No newline at end of file",
			"",
		].join("\n");
		expect(unifiedToDisplay(diff)).toBe(
			[" 1 one", "-2 two", "+2 TWO", " 3 three", "function f() {", " 10 ten", "+11 eleven", " 12 twelve"].join("\n"),
		);
	});

	it("keeps notes outside hunks", () => {
		expect(unifiedToDisplay("diff --git a/x.png b/x.png\nindex 1..2\nBinary files a/x.png and b/x.png differ\n")).toBe(
			"Binary files a/x.png and b/x.png differ",
		);
	});
});
