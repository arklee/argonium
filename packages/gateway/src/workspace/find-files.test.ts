import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { FileFinder } from "./find-files.ts";

let root = "";
afterEach(async () => {
	if (root) await rm(root, { recursive: true, force: true });
});
it("finds and ranks visible, non-ignored files and caches until invalidated", async () => {
	root = await mkdtemp(join(tmpdir(), "argonium-find-"));
	await mkdir(join(root, "src"));
	await writeFile(join(root, ".gitignore"), "ignored.ts\n");
	await writeFile(join(root, "ignored.ts"), "");
	await writeFile(join(root, "src", "window.ts"), "");
	await writeFile(join(root, "src", "windowActions.ts"), "");
	const finder = new FileFinder(join(root, "agent"));
	const first = await finder.find(root, "window");
	expect(first.files.map((f) => f.relative)).toEqual(["src/window.ts", "src/windowActions.ts"]);
	expect(first.files[0]?.nameMatches).toEqual([0, 1, 2, 3, 4, 5]);
	// Without rg on PATH the fallback walk does not read .gitignore.
	if (spawnSync("rg", ["--version"]).status === 0) expect((await finder.find(root, "ignored")).files).toEqual([]);
	await writeFile(join(root, "src", "windowNew.ts"), "");
	expect((await finder.find(root, "window")).files).toHaveLength(2);
	finder.invalidate([join(root, "src")]);
	expect((await finder.find(root, "window")).files).toHaveLength(3);
	expect((await finder.find(root, " ")).files).toEqual([]);
});
