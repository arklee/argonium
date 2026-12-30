// Run separately because mock.module replaces a process-wide builtin. Exercise the installed Bun patch.
import { mock, test } from "bun:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";

const write = fs.writeFile;
let duringWrite;
mock.module("node:fs/promises", () => ({
	...fs,
	async writeFile(path, content, options) {
		// Deterministically cancel between opening with truncation and writing the first chunk.
		await write(path, "");
		duringWrite.abort();
		options?.signal?.throwIfAborted();
		await write(path, content, options);
	},
}));
const { NodeExecutionEnv } = await import("@earendil-works/pi-durable/env/node");
const { createEditTool, createWriteTool } = await import("@earendil-works/pi-durable/tools");

for (const tool of [createWriteTool(), createEditTool()]) {
	test(`${tool.name} preserves the old file before a write and completes a started write on cancellation`, async () => {
		const cwd = await fs.mkdtemp(join(tmpdir(), "argonium-cancel-"));
		try {
			const path = join(cwd, "sample.txt");
			await write(path, "original");
			const env = new NodeExecutionEnv({ cwd });
			const before = withAbortSignal(AbortSignal.abort(), BACKGROUND_CONTEXT);
			assert.equal((await env.writeFile(path, "unwanted", before)).ok, false);
			assert.equal(await fs.readFile(path, "utf8"), "original");

			const change =
				tool.name === "write" ? { content: "updated" } : { edits: [{ oldText: "original", newText: "updated" }] };
			duringWrite = new AbortController();
			const ctx = withAbortSignal(duringWrite.signal, BACKGROUND_CONTEXT);
			await assert.rejects(tool.execute({ path, ...change }, { env }, ctx), /aborted/i);
			assert.equal(duringWrite.signal.aborted, true);
			assert.equal(await fs.readFile(path, "utf8"), "updated");
		} finally {
			await fs.rm(cwd, { recursive: true, force: true });
		}
	});
}
