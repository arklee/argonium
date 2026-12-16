import { existsSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { pruneUploads } from "./fs-api.ts";

test("removes upload days older than a month and nothing else", async () => {
	const home = mkdtempSync(join(tmpdir(), "uploads-"));
	for (const name of ["2026-01-01", "2026-03-20", ".partial", "notes"])
		mkdirSync(join(home, "uploads", name, "x"), { recursive: true });
	expect(await pruneUploads(home, Date.parse("2026-04-01T12:00:00Z"))).toEqual(["2026-01-01"]);
	expect(["2026-03-20", ".partial", "notes"].every((name) => existsSync(join(home, "uploads", name)))).toBe(true);
	expect(await pruneUploads(join(home, "missing"))).toEqual([]);
});
