import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChunkedUploads, UPLOAD_CHUNK_SIZE } from "./chunked-upload.ts";
import { MAX_UPLOAD_BYTES } from "./fs-api.ts";

let home: string;
let uploads: ChunkedUploads;
beforeEach(async () => {
	home = await mkdtemp(join(tmpdir(), "argonium-chunks-"));
	uploads = new ChunkedUploads(home);
	await uploads.start();
});
afterEach(async () => {
	await uploads.close();
	vi.useRealTimers();
	await rm(home, { recursive: true, force: true });
});
it("stores exact bytes with shared naming and private permissions", async () => {
	const bytes = Buffer.alloc(UPLOAD_CHUNK_SIZE + 23, 123);
	const { uploadId, chunkSize } = await uploads.begin("../input.bin", bytes.length);
	expect(chunkSize).toBe(UPLOAD_CHUNK_SIZE);
	for (let offset = 0; offset < bytes.length; offset += chunkSize)
		await uploads.chunk(uploadId, offset, bytes.subarray(offset, offset + chunkSize).toString("base64"));
	const { path } = await uploads.commit(uploadId, createHash("sha256").update(bytes).digest("hex").toUpperCase());
	expect((await readFile(path)).equals(bytes)).toBe(true);
	expect(path).toMatch(/uploads[/\\]\d{4}-\d{2}-\d{2}[/\\][a-f0-9]{8}[/\\]input.bin$/);
	expect((await stat(path)).mode & 0o777).toBe(0o600);
});
it("serializes concurrent chunks and resumes after offset conflicts", async () => {
	const { uploadId } = await uploads.begin("x", 2);
	const results = await Promise.allSettled([uploads.chunk(uploadId, 0, "YQ=="), uploads.chunk(uploadId, 0, "Yg==")]);
	expect(results[0]?.status).toBe("fulfilled");
	expect(results[1]).toMatchObject({
		status: "rejected",
		reason: { code: "conflict", message: expect.stringContaining("received=1") },
	});
	await uploads.chunk(uploadId, 1, "Yg==");
	expect(await readFile((await uploads.commit(uploadId)).path, "utf8")).toBe("ab");
});
it("rejects invalid sizes, oversized chunks, overflow and incomplete commits", async () => {
	for (const size of [-1, MAX_UPLOAD_BYTES + 1, 1.5, Number.NaN])
		await expect(uploads.begin("x", size)).rejects.toMatchObject({ code: "bad_request" });
	const { uploadId } = await uploads.begin("x", 1);
	await expect(uploads.chunk(uploadId, 0, "YWI=")).rejects.toMatchObject({ code: "bad_request" });
	await expect(uploads.commit(uploadId)).rejects.toMatchObject({ code: "bad_request" });
	const large = await uploads.begin("large", MAX_UPLOAD_BYTES);
	await expect(
		uploads.chunk(large.uploadId, 0, Buffer.alloc(UPLOAD_CHUNK_SIZE + 1).toString("base64")),
	).rejects.toMatchObject({ code: "bad_request" });
});
it("discards a hash mismatch", async () => {
	const { uploadId } = await uploads.begin("x", 0);
	await expect(uploads.commit(uploadId, "bad")).rejects.toMatchObject({ code: "bad_request" });
	await expect(uploads.commit(uploadId)).rejects.toMatchObject({ code: "not_found" });
	await expect(stat(join(home, "uploads", ".partial", uploadId))).rejects.toMatchObject({ code: "ENOENT" });
});
it("aborts idempotently", async () => {
	const { uploadId } = await uploads.begin("x", 0);
	await uploads.abort(uploadId);
	await uploads.abort(uploadId);
	await expect(uploads.chunk(uploadId, 0, "")).rejects.toMatchObject({ code: "not_found" });
});
it("expires idle uploads by timer while preserving recently touched ones", async () => {
	await uploads.close();
	vi.useFakeTimers();
	uploads = new ChunkedUploads(home);
	await uploads.start();
	const stale = await uploads.begin("old", 1);
	const active = await uploads.begin("active", 1);
	await vi.advanceTimersByTimeAsync(600_000);
	await uploads.chunk(active.uploadId, 0, "YQ==");
	await vi.advanceTimersByTimeAsync(30_000);
	await expect(uploads.commit(stale.uploadId)).rejects.toMatchObject({ code: "not_found" });
	await uploads.commit(active.uploadId);
});
it("cleans leftovers on start and partial data on close", async () => {
	await uploads.close();
	const partial = join(home, "uploads", ".partial");
	await mkdir(partial, { recursive: true });
	await writeFile(join(partial, "leftover"), "x");
	uploads = new ChunkedUploads(home);
	await uploads.start();
	await expect(stat(partial)).rejects.toMatchObject({ code: "ENOENT" });
	await uploads.begin("x", 0);
	await uploads.close();
	await expect(stat(partial)).rejects.toMatchObject({ code: "ENOENT" });
});
