import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketAgentClient } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "../config.ts";
import { startGateway } from "../gateway.ts";
import { setupModels } from "../models.ts";
import { AiServices } from "./config.ts";
import { generate, search } from "./tools.ts";
import { resampler } from "./voice.ts";

const dirs: string[] = [];
function temporary() {
	const dir = mkdtempSync(join(tmpdir(), "argonium-ai-"));
	dirs.push(dir);
	return dir;
}
afterEach(() => {
	vi.unstubAllGlobals();
	for (const dir of dirs.splice(0)) rmSync(dir, { force: true, recursive: true });
});
const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z0FsAAAAASUVORK5CYII=";
it("reloads AI service credentials and routing on a read-only worker", async () => {
	const home = temporary();
	const primary = new AiServices({ home, providerEnv: {} }, await setupModels({}, home, 0));
	const replica = new AiServices(
		{ home, providerEnv: {}, shard: { slot: 1, count: 2, storage: join(home, "worker-1") } },
		await setupModels({}, home, 1),
	);
	const settings = { kind: "search", enabled: true, source: "tavily", key: "private" };
	await primary.save(settings);
	expect(replica.configFor("search").enabled).toBe(false);
	replica.reload();
	expect((await replica.target("search")).key).toBe("private");
	await expect(replica.save({ ...settings, key: "unexpected" })).rejects.toThrow(/worker zero/);
	await primary.save({ ...settings, enabled: false, key: null });
	replica.reload();
	expect(await replica.route("search")).toBeUndefined();
});
it("binds to an instance, preserves the selection while off and never changes billing source", async () => {
	const home = temporary();
	const models = await setupModels({}, home);
	const a = await models.add("openai", { name: "A", apiKey: "primary-key" });
	const b = await models.add("openai", { name: "B", apiKey: "secondary-key" });
	const services = new AiServices({ home, providerEnv: {} }, models);
	const image = { kind: "image", source: `provider:${b}`, enabled: true, model: "image-model" };
	await services.save(image);
	expect(JSON.stringify(await services.list())).not.toContain("secondary-key");
	const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ data: [{ b64_json: png }] }));
	vi.stubGlobal("fetch", fetch);
	await expect(generate(services, "test", false)).resolves.toMatchObject({ data: png });
	expect(fetch.mock.calls[0]?.[1].headers).toMatchObject({ authorization: "Bearer secondary-key" });
	expect(fetch.mock.calls[0]?.[1].body).toContain("image-model");
	expect(services.references(a)).toEqual([]);
	expect(services.references(b)).toEqual(["image"]);
	await services.save({ ...image, enabled: false });
	const restored = new AiServices({ home, providerEnv: {} }, models);
	expect(restored.configFor("image")).toMatchObject({ source: image.source, model: image.model, enabled: false });
	expect(await restored.route("image")).toBeUndefined();
	await restored.save(image);
	await models.setEnabled(b, false);
	await expect(generate(restored, "test", false)).rejects.toThrow();
	expect(fetch).toHaveBeenCalledTimes(1);
});
it("never sends a saved key to a different speech endpoint", async () => {
	const home = temporary();
	const services = new AiServices({ home, providerEnv: {} }, await setupModels({}, home));
	const base = { kind: "voice", enabled: true, source: "custom", model: "whisper-1" };
	await services.save({ ...base, baseUrl: "http://localhost:8080/v1", key: "private" });
	expect((await services.target("voice")).key).toBe("private");
	await services.save({ ...base, baseUrl: "http://localhost:8081/v1" });
	expect((await services.target("voice")).key).toBe("");
	await expect(services.save({ ...base, baseUrl: "file:///tmp" })).rejects.toThrow();
	await expect(services.save({ ...base, baseUrl: "https://user:pass@localhost" })).rejects.toThrow();
});
it("uses the current instance only when explicitly requested, and lists native routes", async () => {
	const home = temporary();
	const models = await setupModels({}, home);
	const provider = await models.add("google", { name: "Gemini", apiKey: "google-test" });
	const modelsList = models.list();
	const modelId = modelsList.find((m) => m.provider === provider)!.id;
	const services = new AiServices({ home, providerEnv: {} }, models);
	await services.save({ kind: "search", source: "current", enabled: true });
	expect(await services.route("search", { provider, modelId })).toMatchObject({
		fetch: true,
		api: "google-generative-ai",
	});
	expect(await services.route("search", { provider: "unknown", modelId })).toBeUndefined();
	const choice = (await services.list())[0]!.choices.find((c) => c.modelRef?.id === modelId)!;
	await services.save({ kind: "search", source: choice.id, enabled: true });
	expect(services.references(provider)).toEqual(["search"]);
	expect((await services.route("search"))?.choice).toEqual({ provider, modelId });
});
it("rejects unsupported reading, hides request errors and redacts keys", async () => {
	const home = temporary();
	const services = new AiServices({ home, providerEnv: { BRAVE_API_KEY: "private-key" } }, await setupModels({}, home));
	await services.save({ kind: "search", source: "brave", enabled: true });
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(
			Response.json({ web: { results: [{ title: "Doc", url: "https://example.org", description: "private-key" }] } }),
		)
		.mockResolvedValueOnce(new Response("private-key", { status: 403 }));
	vi.stubGlobal("fetch", fetch);
	await expect(search(services, undefined, "", ["https://example.org"])).rejects.toThrow("URL reading");
	expect(fetch).not.toHaveBeenCalled();
	await expect(search(services, undefined, "test")).resolves.toBe("[Doc](https://example.org)\n[redacted]");
	await expect(search(services, undefined, "test")).rejects.toThrow(
		/^Service returned HTTP 403\. Check the selected endpoint, key and quota\.$/,
	);
});
it("reads pages with Tavily and Ollama and formats Bocha results", async () => {
	const home = temporary();
	const services = new AiServices({ home, providerEnv: {} }, await setupModels({}, home));
	const url = "https://example.org/";
	const page = { url, title: "Doc" };
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(Response.json({ results: [{ ...page, raw_content: "first" }] }))
		.mockResolvedValueOnce(Response.json({ title: "Doc", content: "second" }))
		.mockResolvedValueOnce(
			Response.json({ code: 200, data: { webPages: { value: [{ ...page, summary: "third" }] } } }),
		);
	vi.stubGlobal("fetch", fetch);
	for (const [source, content] of [
		["tavily", "first"],
		["ollama", "second"],
		["bocha", "third"],
	] as const) {
		await services.save({ kind: "search", enabled: true, source, key: "test-key" });
		const result = await search(services, undefined, "example", source === "bocha" ? undefined : [url]);
		expect(result).toBe(`[Doc](${url})\n${content}`);
	}
	expect(fetch.mock.calls.map(([url]) => url)).toEqual([
		"https://api.tavily.com/extract",
		"https://ollama.com/api/web_fetch",
		"https://api.bochaai.com/v1/web-search",
	]);
});
it("resamples identically across arbitrary PCM frame boundaries", () => {
	const data = Buffer.from([0, 0, 3, 0, 6, 0, 9, 0, 12, 0, 15, 0]);
	const convert = resampler();
	expect(Buffer.concat([convert(data.subarray(0, 4)), convert(data.subarray(4))])).toEqual(
		Buffer.from([1, 0, 5, 0, 10, 0, 14, 0]),
	);
});
it("runs built-in tools over the gateway and scopes audio to its client", async () => {
	const home = temporary();
	const gateway = await startGateway(
		loadConfig({
			ARGONIUM_HOME: home,
			ARGONIUM_CWD: home,
			ARGONIUM_PORT: "0",
			ARGONIUM_TOKEN: "test",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_PERMISSION: "auto",
			ARGONIUM_EXTERNAL_AGENTS: "off",
			ARGONIUM_FAUX: "1",
			ARGONIUM_FAUX_TPS: "5000",
		}),
	);
	const url = `ws://127.0.0.1:${(gateway.server.http.address() as AddressInfo).port}`;
	const client = new WebSocketAgentClient({ url, token: "test", clientName: "owner" });
	const other = new WebSocketAgentClient({ url, token: "test", clientName: "other" });
	try {
		const fetch = vi.fn(async (url: string, init: RequestInit) => {
			if (url.endsWith("/audio/transcriptions")) {
				const form = init.body as FormData;
				const bytes = Buffer.from(await (form.get("file") as Blob).arrayBuffer());
				expect(bytes.readUInt32LE(24)).toBe(16000);
				expect(bytes.length).toBe(3244);
				return Response.json({ text: " dictation " });
			}
			if (url.endsWith("/images/generations")) return Response.json({ data: [{ b64_json: png }] });
			if (url === "https://api.tavily.com/search")
				return Response.json({ results: [{ title: "Example", url: "https://example.org/", content: "answer" }] });
			throw new Error("Unexpected endpoint");
		});
		vi.stubGlobal("fetch", fetch);
		const { services } = await client.request("aiServices.list", {});
		expect(services.every((s) => !s.enabled)).toBe(true);
		const {
			state: { sessionId },
		} = await client.request("sessions.create", { cwd: home });
		const state = async () => (await gateway.registry.get(sessionId)).snapshot().state;
		let id = 0;
		async function prompt(text: string) {
			const count = (await state()).items.length;
			await client.request("sessions.prompt", { sessionId, text, clientMessageId: `test-${++id}` });
			await vi.waitFor(
				async () => {
					const next = await state();
					expect(next.items.length).toBeGreaterThan(count);
					expect(next.status).toBe("idle");
					expect(next.items.at(-1)?.kind).toBe("assistant");
				},
				{ timeout: 5000 },
			);
			return JSON.stringify((await state()).items.at(-1));
		}
		expect(await prompt("??prompt")).not.toContain("web_search");
		await client.request("aiServices.save", { kind: "search", source: "tavily", key: "tavily-test", enabled: true });
		await client.request("aiServices.check", { kind: "search" });
		expect(fetch).not.toHaveBeenCalled();
		expect(await prompt("??prompt")).toContain("url_context");
		await prompt('!!web_search {"query":"example"}');
		expect(Object.values((await state()).tools)).toContainEqual(
			expect.objectContaining({
				name: "web_search",
				source: "builtin",
				output: "[Example](https://example.org/)\nanswer",
			}),
		);
		const { id: provider } = await client.request("providers.add", {
			type: "openai-compatible",
			provider: { name: "Images", baseUrl: "http://example.test/v1", apiKey: "image-test", models: [] },
		});
		await client.request("aiServices.save", { kind: "image", source: `provider:${provider}`, enabled: true });
		await prompt('!!codex_imagegen {"prompt":"example"}');
		const tool = Object.values((await state()).tools).find((t) => t.name === "codex_imagegen")!;
		expect(tool).toMatchObject({ imageCount: 1, source: "builtin", imageModel: { requested: "gpt-image-2" } });
		expect(
			(await client.request("sessions.getImages", { sessionId, toolCallId: tool.toolCallId })).images[0]?.data,
		).toBe(png);
		await client.request("sessions.setPermissionMode", { sessionId, mode: "read-only" });
		expect(await prompt("??prompt")).not.toMatch(/web_search|url_context|codex_imagegen/);
		await client.request("providers.remove", { id: provider });
		expect((await client.request("aiServices.list", {})).services.find((s) => s.kind === "image")).toMatchObject({
			enabled: false,
			source: "",
		});
		await client.request("aiServices.save", {
			kind: "voice",
			source: "custom",
			enabled: true,
			baseUrl: "http://example.test/v1",
			model: "speech",
		});
		const stream = await client.request("audio.start", {});
		const frame = { ...stream, data: Buffer.alloc(4800).toString("base64") };
		await expect(other.request("audio.append", frame)).rejects.toThrow();
		await client.request("audio.append", frame);
		expect(await client.request("audio.finish", stream)).toEqual({ text: "dictation" });
		await expect(client.request("audio.finish", stream)).rejects.toThrow();
		const cancelled = await client.request("audio.start", {});
		await client.request("audio.cancel", cancelled);
		await expect(client.request("audio.finish", cancelled)).rejects.toThrow();
	} finally {
		client.close();
		other.close();
		await gateway.close();
	}
}, 20000);

it.each(["service", "provider"])("discards a pending image request if its %s is disabled during auth", async (kind) => {
	const home = temporary();
	const models = await setupModels({}, home);
	const id = await models.add("openai", { name: "A", apiKey: "test-key" });
	const services = new AiServices({ home, providerEnv: {} }, models);
	const image = { kind: "image", source: `provider:${id}`, enabled: true };
	await services.save(image);
	const auth = models.models.getAuth.bind(models.models);
	vi.spyOn(models.models, "getAuth").mockImplementationOnce(async (...args) => {
		const result = await auth(...args);
		if (kind === "service") await services.save({ ...image, enabled: false });
		else await models.setEnabled(id, false);
		return result;
	});
	const fetch = vi.fn(async () => Response.json({ data: [{ b64_json: png }] }));
	vi.stubGlobal("fetch", fetch);
	await expect(generate(services, "test", false)).rejects.toThrow("settings changed");
	expect(fetch).not.toHaveBeenCalled();
});

it("keeps Codex defaults and distinguishes a requested model from a reported model", async () => {
	const home = temporary();
	const account = Buffer.from(
		JSON.stringify({ "https://api.openai.com/auth": { chatgpt_account_id: "acct" } }),
	).toString("base64url");
	const models = {
		revision: 1,
		providers: async () => [
			{ id: "sub", type: "openai-codex", auth: { configured: true }, enabled: true, name: "ChatGPT" },
		],
		list: () => [],
		models: {
			getAuth: async () => ({ auth: { apiKey: `a.${account}.b`, baseUrl: "https://chatgpt.com/backend-api/codex" } }),
		},
	} as unknown as Parameters<typeof generate>[0]["models"];
	const services = new AiServices({ home, providerEnv: {} }, models);
	const image = { kind: "image", source: "provider:sub", enabled: true };
	await services.save(image);
	const choice = (await services.list()).find((s) => s.kind === "image")!.choices[0]!;
	expect(choice.image?.route).toBe("codex");
	expect(choice.fixedModel).toBeUndefined();
	const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ data: [{ b64_json: png }] }));
	vi.stubGlobal("fetch", fetch);
	await expect(services.imageModels(image.source)).rejects.toThrow();
	expect(fetch).not.toHaveBeenCalled();
	expect((await generate(services, "test", false)).imageModel).toEqual({ requested: "gpt-image-2" });
	const model = "gpt-image-2.6-sunburst";
	await services.save({ ...image, model });
	expect((await generate(services, "test", false)).imageModel).toEqual({ requested: model });
	const [url, init] = fetch.mock.calls[1]!;
	expect(url).toBe("https://chatgpt.com/backend-api/codex/images/generations");
	expect(JSON.parse(String(init.body)).model).toBe(model);
	fetch.mockResolvedValueOnce(Response.json({ model: "gpt-image-2.5", data: [{ b64_json: png }] }));
	expect((await generate(services, "test", false)).imageModel).toEqual({ requested: model, reported: "gpt-image-2.5" });
	fetch.mockResolvedValueOnce(new Response("not supported", { status: 400 }));
	await expect(generate(services, "test", false)).rejects.toThrow("400");
	expect(fetch).toHaveBeenCalledTimes(4);
	await services.save(image);
	expect((await services.route("image"))?.model).toBeUndefined();
});
it("stores image preferences by source and filters official image model listings", async () => {
	const home = temporary();
	const models = await setupModels({}, home);
	const id = await models.add("openai", { name: "A", apiKey: "key123" });
	const other = await models.add("openai", { name: "B", apiKey: "key456" });
	const services = new AiServices({ home, providerEnv: {} }, models);
	const a = { kind: "image", source: `provider:${id}`, enabled: true, model: "gpt-image-2.5-flare" };
	const b = { ...a, source: `provider:${other}`, model: "my/custom-image" };
	await services.save(a);
	await services.save(b);
	const choices = (await new AiServices({ home, providerEnv: {} }, models).list()).find(
		(s) => s.kind === "image",
	)!.choices;
	for (const item of [a, b])
		expect(choices.find((x) => x.id === item.source)?.image).toEqual({ route: "openai", savedModel: item.model });
	const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
		Response.json({ data: ["gpt-6", "gpt-image-new", "gpt-image-new", "whisper-1"].map((id) => ({ id })) }),
	);
	vi.stubGlobal("fetch", fetch);
	expect(await services.imageModels(a.source)).toEqual(["gpt-image-new"]);
	expect(fetch).toHaveBeenCalledWith(
		"https://api.openai.com/v1/models",
		expect.objectContaining({ method: "GET", headers: expect.objectContaining({ authorization: "Bearer key123" }) }),
	);
	expect((await services.route("image"))?.model).toBe(b.model);
});
