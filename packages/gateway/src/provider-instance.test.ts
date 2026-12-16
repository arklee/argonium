import { type Credential, type CredentialStore, createModels } from "@earendil-works/pi-ai";
import { anthropicProvider } from "@earendil-works/pi-ai/providers/anthropic";
import { githubCopilotProvider } from "@earendil-works/pi-ai/providers/github-copilot";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { afterEach, describe, expect, it, vi } from "vitest";
import { asInstance } from "./provider-instance.ts";

/** What went out: every request made while `run` runs, answered with an error so nothing is retried or waited for. */
interface Sent {
	url: string;
	headers: Record<string, string>;
	body: unknown;
}
const capture = () => {
	const sent: Sent[] = [];
	vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
		const request = new Request(input as never, init as never);
		const text = await request.text();
		sent.push({
			url: request.url,
			headers: Object.fromEntries([...request.headers.entries()].sort()),
			body: text ? JSON.parse(text) : undefined,
		});
		return new Response(JSON.stringify({ error: { message: "stop here" } }), {
			status: 400,
			headers: { "content-type": "application/json" },
		});
	});
	return sent;
};
afterEach(() => vi.unstubAllGlobals());

const memory = (initial: Record<string, Credential>): CredentialStore & { all: () => Record<string, Credential> } => {
	let all = { ...initial };
	return {
		all: () => all,
		read: async (providerId) => all[providerId],
		list: async () => Object.entries(all).map(([providerId, credential]) => ({ providerId, type: credential.type })),
		modify: async (providerId, change) => {
			const next = await change(all[providerId]);
			if (next !== undefined) all = { ...all, [providerId]: next };
			return all[providerId];
		},
		delete: async (providerId) => {
			const { [providerId]: _removed, ...rest } = all;
			all = rest;
		},
	};
};
const registry = (credentials: Record<string, Credential>, env: Record<string, string> = {}) =>
	createModels({
		credentials: memory(credentials),
		authContext: { env: async (name) => env[name], fileExists: async () => false },
	});

/** Volatile parts of a request that differ between any two runs. */
const steady = (sent: Sent[]) =>
	sent.map((request) => ({
		...request,
		headers: Object.fromEntries(
			Object.entries(request.headers).filter(
				([name]) => !/^(x-stainless-retry-count|x-request-id|session_id|x-client-request-id)$/.test(name),
			),
		),
	}));

const oauth = (access: string): Credential =>
	({ type: "oauth", access, refresh: "refresh", expires: Date.now() + 3_600_000 }) as Credential;
const said = (provider: string, model: string, api: string, extra: object = {}) => ({
	role: "assistant",
	provider,
	model,
	api,
	content: [
		{
			type: "thinking",
			thinking: "thought",
			thinkingSignature: JSON.stringify({
				type: "reasoning",
				id: "rs_1",
				summary: [],
				encrypted_content: "secret-of-this-account",
			}),
		},
		{ type: "text", text: "earlier", textSignature: JSON.stringify({ v: 1, id: "msg_1" }) },
	],
	usage: {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	},
	stopReason: "stop",
	timestamp: 1,
	...extra,
});
const turn = (earlier: object) => ({
	systemPrompt: "be brief",
	messages: [{ role: "user", content: "one", timestamp: 0 }, earlier, { role: "user", content: "two", timestamp: 2 }],
});

/** The same request, once through pi's own provider and once through an instance of it under another id. */
async function both(
	type: () => ReturnType<typeof openaiProvider>,
	credential: Credential,
	pickModel: (models: { id: string; api: string; reasoning?: boolean }[]) => { id: string; api: string },
	options: object = { reasoning: "medium" },
) {
	const run = async (id: string) => {
		const sent = capture();
		const models = registry({ [id]: credential });
		models.setProvider(id === type().id ? type() : (asInstance(type() as never, { id, name: "Second" }) as never));
		const model = pickModel((await models.getAvailable()).filter((candidate) => candidate.provider === id) as never);
		const resolved = models.getModel(id, model.id)!;
		const reply = await models
			.completeSimple(resolved, turn(said(id, model.id, model.api)) as never, { maxRetries: 0, ...options } as never)
			.catch((error) => error);
		vi.unstubAllGlobals();
		return { sent: steady(sent), reply, model: resolved };
	};
	const typeId = type().id;
	return { plain: await run(typeId), instance: await run(`${typeId}-k3f9`) };
}

describe("a provider under another id", () => {
	it("sends what OpenAI signed in with ChatGPT sends, and answers under its own id", async () => {
		const { plain, instance } = await both(
			openaiProvider as never,
			oauth("chatgpt-access-token"),
			(models) => models.find((model) => model.api === "openai-responses" && model.reasoning)!,
		);
		expect(plain.sent.length).toBeGreaterThan(0);
		expect(instance.sent).toEqual(plain.sent);
		// Its own earlier reasoning goes back as it would for the type: the proof that replay still sees "same model".
		expect(JSON.stringify(instance.sent[0]!.body)).toContain("secret-of-this-account");
		expect(instance.model.provider).toBe("openai-k3f9");
		expect((instance.reply as { provider?: string }).provider).toBe("openai-k3f9");
		expect((plain.reply as { provider?: string }).provider).toBe("openai");
	});

	it("sends what OpenAI with an API key sends", async () => {
		const { plain, instance } = await both(
			openaiProvider as never,
			{ type: "api_key", key: "sk-test" } as Credential,
			(models) => models.find((model) => model.api === "openai-responses" && model.reasoning)!,
		);
		expect(plain.sent.length).toBeGreaterThan(0);
		expect(instance.sent).toEqual(plain.sent);
		// The two ways of signing in do differ, so the comparison above is not vacuous.
		const chatgpt = await both(
			openaiProvider as never,
			oauth("chatgpt-access-token"),
			(models) => models.find((model) => model.id === plain.model.id)!,
		);
		expect(chatgpt.plain.sent[0]!.body).not.toEqual(plain.sent[0]!.body);
	});

	it("sends what GitHub Copilot sends, its own headers included", async () => {
		const copilot = { ...oauth("copilot-token"), baseUrl: "https://api.individual.githubcopilot.com" } as Credential;
		for (const api of ["openai-completions", "openai-responses", "anthropic-messages"]) {
			const { plain, instance } = await both(
				githubCopilotProvider as never,
				copilot,
				(models) => models.find((model) => model.api === api)!,
				{},
			);
			expect(plain.sent.length, api).toBeGreaterThan(0);
			expect(Object.keys(plain.sent[0]!.headers), api).toContain("x-initiator");
			expect(instance.sent, api).toEqual(plain.sent);
		}
	});

	it("sends what Anthropic sends, with a subscription and with a key", async () => {
		for (const credential of [
			oauth("sk-ant-oat01-test"),
			{ type: "api_key", key: "sk-ant-api03-test" } as Credential,
		]) {
			const { plain, instance } = await both(
				anthropicProvider as never,
				credential,
				(models) => models.find((model) => model.reasoning)!,
			);
			expect(plain.sent.length).toBeGreaterThan(0);
			expect(instance.sent).toEqual(plain.sent);
		}
	});

	it("does not replay another account's reasoning, though both are OpenAI", async () => {
		const sent = capture();
		const models = registry({ openai: oauth("first-account"), "openai-k3f9": oauth("second-account") });
		models.setProvider(openaiProvider() as never);
		models.setProvider(asInstance(openaiProvider() as never, { id: "openai-k3f9", name: "Second" }) as never);
		const model = (await models.getAvailable()).find(
			(candidate) =>
				candidate.provider === "openai-k3f9" && candidate.api === "openai-responses" && candidate.reasoning,
		)!;
		// The earlier reply was the FIRST account's ("openai"); this request is the second's.
		await models
			.completeSimple(
				model,
				turn(said("openai", model.id, model.api)) as never,
				{ maxRetries: 0, reasoning: "medium" } as never,
			)
			.catch(() => undefined);
		expect(sent.length).toBeGreaterThan(0);
		expect(sent[0]!.headers.authorization).toBe("Bearer second-account");
		expect(JSON.stringify(sent[0]!.body)).not.toContain("secret-of-this-account");
		expect(JSON.stringify(sent[0]!.body)).toContain("earlier");
	});

	it("is signed in only with a credential of its own, at its own address, with its own headers", async () => {
		const sent = capture();
		const models = registry(
			{ "anthropic-a1": { type: "api_key", key: "key-a" } as Credential },
			{ ANTHROPIC_API_KEY: "from-environment" },
		);
		models.setProvider(anthropicProvider() as never);
		models.setProvider(
			asInstance(anthropicProvider() as never, {
				id: "anthropic-a1",
				name: "A",
				baseUrl: "https://proxy.test",
				headers: { "x-team": "a" },
			}) as never,
		);
		models.setProvider(asInstance(anthropicProvider() as never, { id: "anthropic-b2", name: "B" }) as never);
		// The type itself still takes the environment's key; an instance without a credential does not.
		expect(await models.checkAuth("anthropic")).toBeDefined();
		expect(await models.checkAuth("anthropic-a1")).toBeDefined();
		expect(await models.checkAuth("anthropic-b2")).toBeUndefined();
		const available = await models.getAvailable();
		expect(available.some((model) => model.provider === "anthropic-b2")).toBe(false);
		const model = available.find((candidate) => candidate.provider === "anthropic-a1")!;
		expect(model.baseUrl).toBe("https://proxy.test");
		await models
			.completeSimple(
				model,
				{ messages: [{ role: "user", content: "hi", timestamp: 0 }] } as never,
				{ maxRetries: 0 } as never,
			)
			.catch(() => undefined);
		expect(sent[0]!.url.startsWith("https://proxy.test/")).toBe(true);
		expect(sent[0]!.headers["x-team"]).toBe("a");
		expect(sent[0]!.headers["x-api-key"]).toBe("key-a");
	});
});
