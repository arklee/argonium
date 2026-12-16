import { createHash } from "node:crypto";
import { chmod, lstat, mkdtemp, readFile, readlink, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join, parse } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
	copyEntry,
	createDir,
	createFile,
	deleteEntry,
	downloadFile,
	readFileForDisplay,
	renameEntry,
	writeTextFile,
} from "./fs-api.ts";

let dir: string;
beforeEach(async () => {
	dir = await mkdtemp(join(tmpdir(), "argonium-fs-"));
});
afterEach(async () => {
	await rm(dir, { recursive: true, force: true });
});

it("manages files and directories without overwriting targets", async () => {
	const folder = join(dir, "folder");
	const file = join(folder, "file.txt");
	await expect(createDir(folder)).resolves.toEqual({ path: folder });
	await expect(createFile(file)).resolves.toEqual({ path: file });
	await writeFile(file, "hello");
	await expect(createFile(file)).rejects.toMatchObject({ code: "conflict" });
	await expect(createDir(folder)).rejects.toMatchObject({ code: "conflict" });
	await expect(copyEntry(file, file)).rejects.toMatchObject({ code: "conflict" });
	await expect(renameEntry(file, folder)).rejects.toMatchObject({ code: "conflict" });
	const copy = join(dir, "copy");
	await copyEntry(folder, copy);
	expect(await readFile(join(copy, "file.txt"), "utf8")).toBe("hello");
	const moved = join(dir, "moved");
	await renameEntry(copy, moved);
	expect(await downloadFile(join(moved, "file.txt"))).toMatchObject({ data: Buffer.from("hello").toString("base64") });
	await expect(downloadFile(moved)).rejects.toMatchObject({ code: "bad_request" });
	await expect(deleteEntry(moved)).resolves.toEqual({ ok: true });
	for (const operation of [() => renameEntry(moved, copy), () => copyEntry(moved, copy), () => deleteEntry(moved)])
		await expect(operation()).rejects.toMatchObject({ code: "not_found" });
});

it("treats dangling symlinks as existing entries", async () => {
	const file = join(dir, "file.txt");
	await writeFile(file, "hello");
	const dangling = join(dir, "dangling");
	await symlink(join(dir, "missing"), dangling);
	await expect(renameEntry(file, dangling)).rejects.toMatchObject({ code: "conflict" });
	await expect(copyEntry(file, dangling)).rejects.toMatchObject({ code: "conflict" });
	expect(await readlink(dangling)).toBe(join(dir, "missing"));
	expect(await readFile(file, "utf8")).toBe("hello");
	// The link itself can be renamed and deleted.
	const moved = join(dir, "moved-link");
	await expect(renameEntry(dangling, moved)).resolves.toEqual({ path: moved });
	await expect(deleteEntry(moved)).resolves.toEqual({ ok: true });
});

it("rejects relative paths and protects root and home", async () => {
	for (const operation of [
		() => createFile("relative"),
		() => createDir("relative"),
		() => renameEntry("relative", dir),
		() => copyEntry(dir, "relative"),
		() => deleteEntry("relative"),
		() => downloadFile("relative"),
	])
		await expect(operation()).rejects.toMatchObject({ code: "bad_request" });
	for (const path of [homedir(), parse(dir).root]) {
		await expect(deleteEntry(path)).rejects.toMatchObject({ code: "bad_request" });
		await expect(renameEntry(path, join(dir, "target"))).rejects.toMatchObject({ code: "bad_request" });
	}
	if (process.platform !== "win32") {
		const link = join(dir, "home-link");
		await symlink(homedir(), link);
		await expect(deleteEntry(link)).rejects.toMatchObject({ code: "bad_request" });
		await expect(renameEntry(link, join(dir, "target"))).rejects.toMatchObject({ code: "bad_request" });
	}
});

it("writes text and exposes hashes only for complete text previews", async () => {
	const file = join(dir, "text.txt");
	await writeFile(file, "old");
	const result = await writeTextFile(file, "hello\r\nworld\r\n");
	const bytes = await readFile(file);
	expect(bytes.toString()).toBe("hello\r\nworld\r\n");
	expect(result).toEqual({
		path: file,
		size: bytes.length,
		modifiedAt: (await stat(file)).mtimeMs,
		hash: createHash("sha256").update(bytes).digest("hex"),
	});
	expect(await readFileForDisplay(file, undefined)).toMatchObject({ kind: "text", hash: result.hash });
	await writeFile(file, "a".repeat(1024 * 1024 + 1));
	expect(await readFileForDisplay(file, undefined)).toMatchObject({ kind: "text", truncated: true });
	expect(await readFileForDisplay(file, undefined)).not.toHaveProperty("hash");
});

it("detects conflicts using hash or metadata and supports force", async () => {
	const file = join(dir, "conflict.txt");
	await writeFile(file, "first");
	const baseline = await readFileForDisplay(file, undefined);
	if (baseline.kind !== "text" || !baseline.hash) throw new Error("Expected text hash");
	await writeFile(file, "other");
	await utimes(file, new Date(baseline.modifiedAt), new Date(baseline.modifiedAt));
	await expect(writeTextFile(file, "saved", baseline)).rejects.toMatchObject({ code: "conflict" });
	await expect(writeTextFile(file, "saved", { size: 1, modifiedAt: baseline.modifiedAt })).rejects.toMatchObject({
		code: "conflict",
	});
	const current = await stat(file);
	await expect(
		writeTextFile(file, "saved", { size: current.size, modifiedAt: current.mtimeMs - 1000 }),
	).rejects.toMatchObject({ code: "conflict" });
	await writeTextFile(file, "saved", baseline, true);
	expect(await readFile(file, "utf8")).toBe("saved");
});

it("handles missing files, size limits and invalid paths", async () => {
	const file = join(dir, "new.txt");
	await expect(writeTextFile(file, "new")).rejects.toMatchObject({ code: "not_found" });
	await writeTextFile(file, "new", undefined, true);
	expect(await readFile(file, "utf8")).toBe("new");
	await expect(writeTextFile(file, "a".repeat(1024 * 1024 + 1))).rejects.toMatchObject({ code: "bad_request" });
	await expect(writeTextFile("relative", "text")).rejects.toMatchObject({ code: "bad_request" });
	await expect(writeTextFile(dir, "text")).rejects.toMatchObject({ code: "bad_request" });
});

it("preserves BOM, target symlinks and file mode", async () => {
	const file = join(dir, "target.txt");
	await writeFile(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("old")]));
	if (process.platform !== "win32") await chmod(file, 0o640);
	const before = await readFileForDisplay(file, undefined);
	expect(before).toMatchObject({
		kind: "text",
		text: "old",
		hash: createHash("sha256")
			.update(await readFile(file))
			.digest("hex"),
	});
	const link = join(dir, "link.txt");
	await symlink(file, link);
	const result = await writeTextFile(link, "new\r\n");
	const bytes = await readFile(file);
	expect(bytes).toEqual(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("new\r\n")]));
	expect(result.hash).toBe(createHash("sha256").update(bytes).digest("hex"));
	expect((await lstat(link)).isSymbolicLink()).toBe(true);
	if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o640);
});

it("rejects oversized disk conflicts and BOM-expanded writes over 1 MiB", async () => {
	const file = join(dir, "oversize.txt");
	await writeFile(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("small")]));
	const baseline = await readFileForDisplay(file, undefined);
	if (baseline.kind !== "text" || !baseline.hash) throw new Error("Expected text hash");
	await expect(writeTextFile(file, "a".repeat(1024 * 1024 - 1), baseline)).rejects.toMatchObject({
		code: "bad_request",
	});
	await writeFile(file, "x".repeat(1024 * 1024 + 1));
	await expect(writeTextFile(file, "saved", baseline)).rejects.toMatchObject({ code: "conflict" });
});

it("claims distinct suffixes and refuses directory descendants", async () => {
	const folder = join(dir, "folder");
	await createDir(folder);
	const source = join(folder, "file.txt");
	await writeFile(source, "original");
	await expect(copyEntry(folder, join(folder, "nested"))).rejects.toMatchObject({ code: "bad_request" });
	await expect(renameEntry(folder, join(folder, "nested"))).rejects.toMatchObject({ code: "bad_request" });
	const copies = await Promise.all([copyEntry(source, source, " copy"), copyEntry(source, source, " copy")]);
	expect(new Set(copies.map((item) => item.path))).toEqual(
		new Set([join(folder, "file copy.txt"), join(folder, "file copy 2.txt")]),
	);
	expect(await readFile(source, "utf8")).toBe("original");
	await expect(renameEntry(source, source)).resolves.toEqual({ path: source });
	await expect(createFile(join(dir, ".git", "x"))).rejects.toMatchObject({ code: "bad_request" });
});

it("reads literal names and identifies links in directory copies", async () => {
	const source = join(dir, "source");
	await createDir(source);
	await writeFile(join(source, "a:12"), "content");
	await symlink("a:12", join(source, "link"));
	await copyEntry(source, join(dir, "copy"));
	expect(await readlink(join(dir, "copy", "link"))).toBe("a:12");
	expect(await readFileForDisplay(join(source, "a:12"), undefined, undefined, true)).toMatchObject({ text: "content" });
	await expect(readFileForDisplay("relative", undefined, undefined, true)).rejects.toMatchObject({
		code: "bad_request",
	});
});
