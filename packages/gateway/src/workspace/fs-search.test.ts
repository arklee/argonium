import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRipgrep } from "./find-files.ts";
import { searchFiles } from "./fs-search.ts";

const dirs: string[] = [];

function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "argonium-fs-search-"));
	dirs.push(dir);
	return dir;
}

afterEach(() => {
	while (dirs.length) {
		rmSync(dirs.pop()!, { recursive: true, force: true });
	}
});

// The search runs ripgrep; without it on this machine only the validation errors can be exercised.
describe.skipIf(!findRipgrep(tmpdir()))("searchFiles", () => {
	it("searches literal text, respects caseSensitive and regex, and truncates at limit", async () => {
		const root = makeTempDir();
		mkdirSync(join(root, "src"));
		writeFileSync(join(root, "src", "a.ts"), "const Hello = 1;\nconst hello = 2;\n");
		writeFileSync(join(root, "src", "b.ts"), "export function greet() {\n  return 'hello';\n}\n");

		const ci = await searchFiles(root, { root, query: "hello" });
		expect(ci.truncated).toBe(false);
		expect(ci.matches).toHaveLength(3);

		const cs = await searchFiles(root, { root, query: "Hello", caseSensitive: true });
		expect(cs.matches).toHaveLength(1);
		expect(cs.matches[0]).toMatchObject({ path: "src/a.ts", line: 1 });

		const rx = await searchFiles(root, { root, query: "greet\\(\\)", regex: true });
		expect(rx.matches).toHaveLength(1);
		expect(rx.matches[0]).toMatchObject({ path: "src/b.ts", line: 1 });

		const limited = await searchFiles(root, { root, query: "hello", limit: 1 });
		expect(limited.matches).toHaveLength(1);
		expect(limited.truncated).toBe(true);
	});

	it("keeps matches when some files cannot be read", async () => {
		if (process.platform === "win32" || process.getuid?.() === 0) return;
		const root = makeTempDir();
		writeFileSync(join(root, "ok.txt"), "needle\n");
		const locked = join(root, "locked");
		mkdirSync(locked);
		writeFileSync(join(locked, "x.txt"), "needle\n");
		chmodSync(locked, 0);
		try {
			const result = await searchFiles(root, { root, query: "needle" });
			expect(result.matches).toEqual([expect.objectContaining({ path: "ok.txt", line: 1 })]);
		} finally {
			chmodSync(locked, 0o755);
		}
	});

	it("caps very long lines", async () => {
		const root = makeTempDir();
		writeFileSync(join(root, "min.js"), `${"a".repeat(5000)}needle${"b".repeat(5000)}\n`);
		const result = await searchFiles(root, { root, query: "needle" });
		expect(result.matches).toHaveLength(1);
		expect(result.matches[0]!.text.length).toBeLessThanOrEqual(241);
	});

	it("rejects empty queries", async () => {
		const root = makeTempDir();
		await expect(searchFiles(root, { root, query: "   " })).rejects.toThrow(/empty/i);
	});
});
