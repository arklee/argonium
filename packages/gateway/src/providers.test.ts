import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupModels } from "./models.ts";

const homes: string[] = [];
const home = () => {
	const dir = mkdtempSync(join(tmpdir(), "argonium-providers-"));
	homes.push(dir);
	return dir;
};
afterEach(() => {
	for (const dir of homes.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const say = { messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never;
const kept = (dir: string) => JSON.parse(readFileSync(join(dir, "providers.json"), "utf8"));
/** A server that records what it is asked and refuses, so nothing waits. */
const endpoint = async () => {
	const seen: { url: string; headers: Record<string, unknown> }[] = [];
	const server = createServer((request, response) => {
		seen.push({ url: request.url ?? "", headers: request.headers });
		response.writeHead(500, { "content-type": "application/json" }).end("{}");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return { seen, address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => server.close() };
};

describe("providers", () => {
	it("loads provider settings on replicas without a second importer or plugin host", async () => {
		const dir = home();
		const primary = await setupModels({}, dir, 0);
		const replica = await setupModels({ GEMINI_API_KEY: "replica-only" }, dir, 1);
		expect(replica.magpie).toBeUndefined();
		expect(await replica.providers()).toEqual([]);
		expect(existsSync(join(dir, "providers.json"))).toBe(false);
		const id = await primary.add("anthropic", { name: "Test", apiKey: "key" });
		await replica.reload!();
		expect(await replica.providers()).toMatchObject([{ id, name: "Test", stored: "api_key" }]);
		await expect(replica.add("openai", {})).rejects.toThrow(/worker zero/);
		await expect(replica.update(id, { apiKey: "other" })).rejects.toThrow(/worker zero/);
		await expect(replica.models.logout(id)).rejects.toThrow(/worker zero/);
		await expect(replica.setEnabled(id, false)).rejects.toThrow(/worker zero/);
		await expect(replica.remove(id)).rejects.toThrow(/worker zero/);
		expect((await primary.models.getAuth(id))?.auth.apiKey).toBe("key");
		await primary.update(id, { name: "Renamed", apiKey: "new" });
		await replica.reload!();
		expect(await replica.providers()).toMatchObject([{ id, name: "Renamed" }]);
		expect((await replica.models.getAuth(id))?.auth.apiKey).toBe("new");
		await primary.remove(id);
		await replica.reload!();
		expect(replica.models.getProvider(id)).toBeUndefined();
		expect(await replica.providers()).toEqual([]);
	});

	it("rotates an expired OAuth credential once across workers without overwriting unrelated changes", async () => {
		const dir = home();
		const primary = await setupModels({}, dir, 0);
		const id = await primary.add("openai", {});
		const second = await primary.add("anthropic", { apiKey: "old" });
		const file = join(dir, "auth.json");
		const expired = { type: "oauth", access: "old", refresh: "original", expires: 0 } as const;
		writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf8")), [id]: expired }));
		const replica = await setupModels({}, dir, 1);
		const fresh = { ...expired, access: "new", refresh: "rotated", expires: Date.now() + 3600_000 };
		const refresh = vi.fn(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
			return fresh;
		});
		for (const { models } of [primary, replica]) {
			const provider = models.getProvider(id)!;
			models.setProvider({
				...provider,
				auth: {
					oauth: { ...provider.auth.oauth!, refresh, toAuth: async (credential) => ({ apiKey: credential.access }) },
				},
			});
		}
		const [first, other] = await Promise.all([
			replica.models.getAuth(id),
			primary.models.getAuth(id),
			primary.update(second, { apiKey: "replacement" }),
		]);
		expect(refresh).toHaveBeenCalledOnce();
		expect(first?.auth.apiKey).toBe("new");
		expect(other?.auth.apiKey).toBe("new");
		expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
			[id]: fresh,
			[second]: { type: "api_key", key: "replacement" },
		});
	});

	it("lists nothing that was not added, and offers every type to add", async () => {
		const setup = await setupModels({}, home());
		expect(await setup.providers()).toEqual([]);
		const types = setup.types();
		expect(types.find((type) => type.id === "anthropic")).toMatchObject({ generic: false });
		expect(
			types
				.find((type) => type.id === "openai")!
				.methods.map((method) => method.type)
				.sort(),
		).toEqual(["api_key", "oauth"]);
		expect(types.find((type) => type.id === "openai-compatible")).toMatchObject({
			generic: true,
			api: "openai-completions",
		});
		expect(setup.list().map((model) => model.provider)).toEqual(["faux"]);
	});

	it("keeps two providers of one type apart: ids, names, keys, addresses, models", async () => {
		const server = await endpoint();
		try {
			const dir = home();
			const setup = await setupModels({}, dir);
			const first = await setup.add("anthropic", { apiKey: "key-one" });
			const second = await setup.add("anthropic", {
				apiKey: "key-two",
				baseUrl: `${server.address}/`,
				headers: { "x-team": "b" },
			});
			expect(first).toMatch(/^anthropic-[0-9a-f]{4}$/);
			expect(second).not.toBe(first);
			const listed = await setup.providers();
			expect(listed.map((provider) => [provider.id, provider.name, provider.type])).toEqual([
				[first, "Anthropic", "anthropic"],
				[second, "Anthropic 2", "anthropic"],
			]);
			expect(listed.every((provider) => provider.auth.configured && provider.stored === "api_key")).toBe(true);
			expect(JSON.stringify(listed)).not.toContain("key-one");
			// Each offers the type's models under its own id.
			const one = setup.list().filter((model) => model.provider === first);
			const two = setup.list().filter((model) => model.provider === second);
			expect(one.length).toBeGreaterThan(0);
			expect(two.map((model) => model.id)).toEqual(one.map((model) => model.id));

			const model = setup.models.getModel(second, two[0]!.id)!;
			expect(model.baseUrl).toBe(server.address);
			await setup.models.completeSimple(model, say, { maxRetries: 0 } as never).catch(() => undefined);
			expect(server.seen[0]!.headers["x-api-key"]).toBe("key-two");
			expect(server.seen[0]!.headers["x-team"]).toBe("b");

			// A new name is only a name; a cleared address is the type's again; both are kept across a restart.
			await setup.update(second, { name: "Work", baseUrl: "" });
			const again = await setupModels({}, dir);
			const work = (await again.providers()).find((provider) => provider.id === second)!;
			expect(work).toMatchObject({ name: "Work", config: {} });
			expect(again.models.getModel(second, two[0]!.id)!.baseUrl).toBe(
				setup.models.getModel(first, one[0]!.id)!.baseUrl,
			);
		} finally {
			server.close();
		}
	}, 30_000);

	it("turns one off without losing it, and removes one for good", async () => {
		const dir = home();
		const setup = await setupModels({}, dir);
		const id = await setup.add("anthropic", { apiKey: "key" });
		await setup.setEnabled(id, false);
		expect(setup.list().some((model) => model.provider === id)).toBe(false);
		expect((await setup.providers())[0]).toMatchObject({ id, enabled: false, modelCount: 0, stored: "api_key" });
		await setup.setEnabled(id, true);
		expect(setup.list().some((model) => model.provider === id)).toBe(true);

		await setup.remove(id);
		expect(await setup.providers()).toEqual([]);
		expect(setup.list().map((model) => model.provider)).toEqual(["faux"]);
		expect(JSON.parse(readFileSync(join(dir, "auth.json"), "utf8"))).toEqual({});
		expect(kept(dir).retired).toEqual([id]);
		await expect(setup.remove(id)).rejects.toThrow(/No such provider/);
		await expect(setup.add("nope", {})).rejects.toThrow(/No such provider type/);
	});

	it("makes a generic provider from an address, a key and models, and sends its headers", async () => {
		const server = await endpoint();
		try {
			const setup = await setupModels({}, home());
			await expect(setup.add("openai-compatible", { models: [{ id: "m" }] })).rejects.toThrow(/base URL/);
			await expect(setup.add("openai-compatible", { baseUrl: "ftp://x" })).rejects.toThrow(/http/);
			const id = await setup.add("openai-compatible", {
				name: "Local",
				baseUrl: server.address,
				apiKey: "local-key",
				headers: { "x-proxy": "yes" },
				models: [{ id: "some-model", contextWindow: 32_000 }],
			});
			const info = (await setup.providers())[0]!;
			expect(info).toMatchObject({ id, name: "Local", type: "openai-compatible", stored: "api_key", modelCount: 1 });
			expect(info.config).toEqual({
				baseUrl: server.address,
				headers: { "x-proxy": "yes" },
				api: "openai-completions",
				models: [{ id: "some-model", contextWindow: 32_000 }],
			});
			const model = setup.models.getModel(id, "some-model")!;
			await setup.models.completeSimple(model, say, { maxRetries: 0 } as never).catch(() => undefined);
			expect(server.seen[0]!.headers.authorization).toBe("Bearer local-key");
			// Headers used to be set on the provider, where pi does not read them.
			expect(server.seen[0]!.headers["x-proxy"]).toBe("yes");
			// One without a key (a local server) is usable all the same; one whose key is named and missing is not.
			const keyless = await setup.add("openai-compatible", { baseUrl: server.address, models: [{ id: "m" }] });
			const missing = await setup.add("openai-compatible", {
				baseUrl: server.address,
				apiKey: "$NOT_SET",
				models: [{ id: "m" }],
			});
			const now = await setup.providers();
			expect(now.find((provider) => provider.id === keyless)!.auth.configured).toBe(true);
			expect(now.find((provider) => provider.id === missing)!.auth.configured).toBe(false);
			await setup.remove(keyless);
			await setup.remove(missing);
			// An empty key in a change keeps the key.
			await setup.update(id, { apiKey: "", models: [{ id: "other" }] });
			expect((await setup.providers())[0]).toMatchObject({ stored: "api_key", modelCount: 1 });
		} finally {
			server.close();
		}
	}, 30_000);

	it("hides models of the type's catalog and adds ones it lacks", async () => {
		const setup = await setupModels({}, home());
		const id = await setup.add("anthropic", { apiKey: "key" });
		const before = setup.list().filter((model) => model.provider === id);
		await setup.update(id, { hidden: [before[0]!.id], models: [{ id: "claude-next", name: "Next" }] });
		const after = setup.list().filter((model) => model.provider === id);
		expect(after.some((model) => model.id === before[0]!.id)).toBe(false);
		expect(after.find((model) => model.id === "claude-next")).toMatchObject({ name: "Next", provider: id });
		expect(after.length).toBe(before.length);
		expect(setup.models.getModel(id, "claude-next")!.api).toBe("anthropic-messages");
	});

	it("adds what the environment configures once, and does not bring it back when removed", async () => {
		const dir = home();
		const env = {
			ANTHROPIC_API_KEY: "from-env",
			OPENAI_API_KEY: "sk-env",
			OPENAI_BASE_URL: "https://llm.example.test/v1",
			OPENAI_MODEL: "gpt-x",
		};
		const setup = await setupModels(env, dir);
		const listed = await setup.providers();
		expect(listed.map((provider) => [provider.id, provider.type, provider.auth.source])).toEqual([
			["openai", "openai-compatible", "environment"],
			["anthropic", "anthropic", "environment"],
		]);
		expect(listed[0]).toMatchObject({ name: "OpenAI-compatible (llm.example.test)", modelCount: 1 });
		// The key is read where it is: nothing of it is kept.
		expect(readFileSync(join(dir, "providers.json"), "utf8")).not.toContain("sk-env");
		expect(kept(dir).providers.openai.apiKey).toBe("$OPENAI_API_KEY");
		// One of the same type added by hand does not get the environment's key.
		const mine = await setup.add("anthropic", {});
		expect((await setup.providers()).find((provider) => provider.id === mine)!.auth.configured).toBe(false);

		await setup.remove("openai");
		await setup.remove("anthropic");
		const again = await setupModels(env, dir);
		expect((await again.providers()).map((provider) => provider.id)).toEqual([mine]);
		// A variable that appears later is still added, once.
		const later = await setupModels({ ...env, GEMINI_API_KEY: "g" }, dir);
		expect((await later.providers()).map((provider) => provider.type)).toEqual(["anthropic", "google"]);
	});

	it("turns what was kept before into providers under the ids they had", async () => {
		const dir = home();
		writeFileSync(
			join(dir, "providers.json"),
			JSON.stringify({
				lab: { name: "Lab", baseUrl: "http://lab.test/v1", apiKey: "lab-key", models: [{ id: "lab-1" }] },
			}),
		);
		writeFileSync(join(dir, "endpoints.json"), JSON.stringify({ google: { baseUrl: "https://proxy.test" } }));
		writeFileSync(join(dir, "auth.json"), JSON.stringify({ anthropic: { type: "api_key", key: "stored" } }));
		const setup = await setupModels({ GEMINI_API_KEY: "g" }, dir);
		const listed = await setup.providers();
		expect(listed.map((provider) => [provider.id, provider.type, provider.name])).toEqual([
			["lab", "openai-compatible", "Lab"],
			["anthropic", "anthropic", "Anthropic"],
			["google", "google", "Google"],
		]);
		expect(listed.find((provider) => provider.id === "google")).toMatchObject({
			config: { baseUrl: "https://proxy.test" },
			auth: { configured: true, source: "environment" },
		});
		expect(listed.find((provider) => provider.id === "anthropic")).toMatchObject({ stored: "api_key" });
		expect(setup.has({ provider: "lab", modelId: "lab-1" })).toBe(true);
		expect(setup.list().some((model) => model.provider === "anthropic")).toBe(true);
		// The files of before are kept aside.
		expect(existsSync(join(dir, "providers.v1.json"))).toBe(true);
		expect(existsSync(join(dir, "endpoints.v1.json"))).toBe(true);
		expect(existsSync(join(dir, "endpoints.json"))).toBe(false);
		expect(kept(dir).version).toBe(2);
	});
});

describe("a provider's catalog", () => {
	it("is its type's models, and nothing for a generic one", async () => {
		const setup = await setupModels({}, home());
		const id = await setup.add("anthropic", { apiKey: "key" });
		const all = setup.catalog(id);
		await setup.update(id, { hidden: [all[0]!.id] });
		// What it hides is still in the catalog, to be offered again.
		expect(setup.catalog(id)).toEqual(all);
		expect(setup.list().filter((model) => model.provider === id).length).toBe(all.length - 1);
		const generic = await setup.add("openai-compatible", { baseUrl: "http://x.test", models: [{ id: "m" }] });
		expect(setup.catalog(generic)).toEqual([]);
		expect(() => setup.catalog("nope")).toThrow(/No such provider/);
	});
});

describe("model selection by instance", () => {
	it("keeps hidden generic models and their metadata through a restart without publishing missing credentials", async () => {
		const dir = home();
		const setup = await setupModels({}, dir);
		const config = {
			baseUrl: "http://127.0.0.1:12345",
			models: [{ id: "same", contextWindow: 12345 }, { id: "other" }],
		};
		const first = await setup.add("openai-compatible", config);
		const second = await setup.add("openai-compatible", { ...config, apiKey: "$TEST_MODEL_TOKEN" });
		expect(setup.has({ provider: second, modelId: "same" })).toBe(false);
		await setup.update(first, { hidden: ["same"] });
		expect(setup.has({ provider: first, modelId: "same" })).toBe(false);
		const next = await setupModels({ TEST_MODEL_TOKEN: "test" }, dir);
		expect(next.has({ provider: second, modelId: "same" })).toBe(true);
		expect(next.has({ provider: first, modelId: "same" })).toBe(false);
		await next.update(first, { hidden: [] });
		expect(next.info({ provider: first, modelId: "same" })?.contextWindow).toBe(12345);
		await expect(next.update(first, { models: [{ id: "dup" }, { id: "dup" }] })).rejects.toThrow(/unique/);
		expect(next.has({ provider: first, modelId: "same" })).toBe(true);
	});
	it("previews discovery with the correct credentials and never forwards saved keys to another address", async () => {
		const calls: { headers: Record<string, unknown>; url: string }[] = [];
		const server = createServer((req, res) => {
			calls.push({ headers: req.headers, url: req.url ?? "" });
			res.setHeader("content-type", "application/json");
			if (req.url === "/redirect/models") {
				res.writeHead(302, { location: "/models" });
				res.end();
				return;
			}
			res.end(
				JSON.stringify(
					req.headers["x-goog-api-key"]
						? { models: [{ name: "models/gem" }] }
						: { data: [{ id: "one" }, { id: " one " }, { id: "two" }, { id: "" }] },
				),
			);
		});
		await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
		try {
			const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
			const setup = await setupModels({ TEST_MODEL_KEY: "secret" }, home());
			const id = await setup.add("openai-compatible", {
				baseUrl: base,
				apiKey: "$TEST_MODEL_KEY",
				headers: { "x-client": "one" },
			});
			expect(await setup.discover(`${base}/`, undefined, id)).toEqual([{ id: "one" }, { id: "two" }]);
			expect(calls[0]?.headers).toMatchObject({ authorization: "Bearer secret", "x-client": "one" });
			expect(setup.list().some((m) => m.provider === id)).toBe(false);
			await expect(setup.discover(`${base}/other`, undefined, id)).rejects.toThrow(/new address/);
			await expect(
				setup.discover(`${base}/other`, "new-key", id, "openai-completions", { "x-client": "one" }),
			).rejects.toThrow(/headers/);
			await expect(setup.discover(base, "$MISSING", id)).rejects.toThrow(/unavailable/);
			expect(calls).toHaveLength(1);
			await setup.discover(base, "second", id, "anthropic-messages", { "x-client": "two" });
			expect(calls[1]?.headers).toMatchObject({ "x-api-key": "second", "x-client": "two" });
			expect(await setup.discover(base, "third", id, "google-generative-ai")).toEqual([{ id: "gem" }]);
			await expect(setup.discover(`${base}/redirect`, "test")).rejects.toThrow();
			expect(calls).toHaveLength(4);
		} finally {
			server.close();
		}
	});
});

it("orders concurrent provider writes, including deletion during key storage", async () => {
	const dir = home();
	const setup = await setupModels({}, dir);
	const [first, second] = await Promise.all([setup.add("openai", { name: "A" }), setup.add("openai", { name: "A" })]);
	await Promise.all([setup.update(first, { apiKey: "temp" }), setup.remove(first)]);
	expect(kept(dir).providers[first]).toBeUndefined();
	const restarted = await setupModels({}, dir);
	expect((await restarted.providers()).map((p) => [p.id, p.name])).toEqual([[second, "A 2"]]);
});

it("ignores a stale catalog refresh after disabling the provider", async () => {
	const setup = await setupModels({}, home());
	const id = await setup.add("openai", { apiKey: "example" });
	const before = await setup.models.getAvailable();
	expect(setup.list().some((m) => m.provider === id)).toBe(true);
	let release!: () => void;
	const gate = new Promise<void>((resolve) => {
		release = resolve;
	});
	vi.spyOn(setup.models, "getAvailable").mockImplementationOnce(async () => {
		await gate;
		return before;
	});
	const old = setup.refresh();
	await setup.setEnabled(id, false);
	release();
	await old;
	expect(setup.list().some((m) => m.provider === id)).toBe(false);
});
