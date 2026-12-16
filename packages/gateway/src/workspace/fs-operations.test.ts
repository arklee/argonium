import { describe, expect, it, vi } from "vitest";
import { FsOperations } from "./fs-operations.ts";

describe("FsOperations", () => {
	it("deduplicates pending and settled operations and rejects reuse", async () => {
		const cache = new FsOperations();
		const action = vi.fn(async () => 42);
		const first = cache.run("abc", "copy", { from: "a" }, action);
		expect(cache.run("abc", "copy", { from: "a" }, action)).toBe(first);
		await expect(first).resolves.toBe(42);
		await expect(cache.run("abc", "copy", { from: "a" }, action)).resolves.toBe(42);
		expect(action).toHaveBeenCalledTimes(1);
		expect(() => cache.run("abc", "copy", { from: "b" }, action)).toThrow();
		expect(() => cache.run("bad id", "copy", {}, action)).toThrow();
	});
});
