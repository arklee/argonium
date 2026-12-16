import type { AgentClient } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { loadSessionImages } from "./images";

it("shares an image only within one connection and an unambiguous session and item", async () => {
	const request = vi.fn(async () => ({ images: [{ data: "abc", mimeType: "image/png" }] }));
	const client = { connection: { status: "connected" }, request } as unknown as AgentClient;
	const ref = { sessionId: "one", toolCallId: "two:three" };
	const pending = loadSessionImages(client, ref);
	expect(loadSessionImages(client, ref)).toBe(pending);
	await pending;
	await loadSessionImages(client, ref);
	expect(request).toHaveBeenCalledTimes(1);
	await loadSessionImages(client, { sessionId: "one:two", toolCallId: "three" });
	await loadSessionImages(client, { sessionId: "one", itemId: "two:three" });
	await loadSessionImages({ ...client, connection: { ...client.connection } }, ref);
	expect(request).toHaveBeenCalledTimes(4);
});
it("skips disconnected reads and retries after failures and empty results", async () => {
	const request = vi
		.fn()
		.mockRejectedValueOnce(new Error("missing"))
		.mockResolvedValueOnce({ images: [] })
		.mockResolvedValueOnce({ images: [{ data: "abc", mimeType: "image/png" }] });
	const client = { connection: { status: "connected" }, request } as unknown as AgentClient;
	const ref = { sessionId: "one", itemId: "item" };
	expect(await loadSessionImages({ ...client, connection: { status: "connecting", attempt: 1 } }, ref)).toEqual([]);
	await expect(loadSessionImages(client, ref)).rejects.toThrow("missing");
	expect(await loadSessionImages(client, ref)).toEqual([]);
	expect(await loadSessionImages(client, ref)).toHaveLength(1);
	expect(request).toHaveBeenCalledTimes(3);
});
