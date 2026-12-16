import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { setupModels } from "./models.ts";

const homes: string[] = [];
const home = () => {
	const dir = mkdtempSync(join(tmpdir(), "argonium-models-"));
	homes.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("a built-in provider at another endpoint", () => {
	it("keeps its sign-in and models, and sends requests to the new address", async () => {
		const seen: { url: string; proxy?: string }[] = [];
		const server = createServer((request, response) => {
			seen.push({ url: request.url ?? "", proxy: request.headers["x-proxy"] as string | undefined });
			response.writeHead(500, { "content-type": "application/json" }).end("{}");
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		const address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
		try {
			const dir = home();
			const setup = await setupModels({ ANTHROPIC_API_KEY: "test-key" }, dir);
			const before = setup.list().find((model) => model.provider === "anthropic");
			expect(before).toBeDefined();
			const original = setup.models.getModel("anthropic", before!.id)!.baseUrl;

			await setup.save("anthropic", { baseUrl: `${address}/`, headers: { "x-proxy": "yes" } }, false);
			const info = (await setup.providers()).find((provider) => provider.id === "anthropic")!;
			expect(info.origin).toBe("builtin");
			expect(info.config).toEqual({ baseUrl: address, headers: { "x-proxy": "yes" } });
			expect(info.auth.configured).toBe(true);
			const moved = setup.models.getModel("anthropic", before!.id)!;
			expect(moved.baseUrl).toBe(address);

			await setup.models
				.completeSimple(
					moved,
					{ messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
					{
						maxRetries: 0,
					} as never,
				)
				.catch(() => undefined);
			expect(seen.length).toBeGreaterThan(0);
			expect(seen[0]!.proxy).toBe("yes");

			// The override is kept across restarts, and removing it restores the provider's own address.
			const again = await setupModels({ ANTHROPIC_API_KEY: "test-key" }, dir);
			expect(again.models.getModel("anthropic", before!.id)!.baseUrl).toBe(address);
			await again.remove("anthropic");
			expect(again.models.getModel("anthropic", before!.id)!.baseUrl).toBe(original);
			expect((await again.providers()).find((provider) => provider.id === "anthropic")!.config).toBeUndefined();
		} finally {
			server.close();
		}
	}, 30_000);

	it("rejects an address that is not http(s)", async () => {
		const setup = await setupModels({ ANTHROPIC_API_KEY: "test-key" }, home());
		await expect(setup.save("anthropic", { baseUrl: "ftp://example.test" }, false)).rejects.toThrow(/http/);
	});
});
