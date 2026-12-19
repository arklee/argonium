import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { Conversation } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { leadingPrompt, protocol } from "./responses-compact.ts";

const usage = { input_tokens: 100, output_tokens: 7, total_tokens: 107 };
const refusal = { code: "hardened_oauth_rule_missing", type: "rejected_by_hardened_oauth_boundary" };
const item = (n: number) => ({ type: "compaction", encrypted_content: `opaque-${n}` });
const text = (value: string) => ({ role: "user", content: [{ type: "input_text", text: value }] });
function sse(output: unknown, image?: { context_compression: string }) {
	return [
		{ type: "response.output_item.done", item: output, output_index: 0 },
		{ type: "response.completed", response: { status: "completed", output: [output], usage, image } },
	]
		.map((event) => `data: ${JSON.stringify(event)}\n\n`)
		.join("");
}

async function endpoint() {
	const requests: { url: string; auth?: string; body: { input: unknown[]; model: string } }[] = [];
	let n = 0;
	const server = createServer(async (req, res) => {
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		const url = req.url!;
		requests.push({ url, auth: req.headers.authorization, body: JSON.parse(Buffer.concat(chunks).toString()) });
		if (url === "/stall/responses/compact") return;
		if (url.endsWith("/compact")) {
			if (url.startsWith("/denied") || url.startsWith("/other403") || url.startsWith("/busy")) {
				const error = url.startsWith("/other403") ? { ...refusal, code: "other" } : refusal;
				res.writeHead(url.startsWith("/busy") ? 429 : 403, { "content-type": "application/json" });
				res.end(JSON.stringify({ error }));
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({ output: url.startsWith("/bad") ? [item(1), item(2)] : [text("kept"), item(++n)], usage }),
			);
			return;
		}
		res.writeHead(200, { "content-type": "text/event-stream" });
		res.end(
			sse({ type: "message", id: "msg_1", role: "assistant", content: [{ type: "output_text", text: "summary" }] }),
		);
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	return {
		requests,
		base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
		close() {
			server.close();
			server.closeAllConnections();
		},
	};
}

async function append(chat: Conversation, content: string) {
	await chat.submit(
		{
			type: "write",
			entry: { kind: "test.message", model: [{ role: "user", content, timestamp: Date.now() }] },
		},
		context,
	);
}

async function send(chat: Conversation, content: string) {
	const input = await chat.submit({ type: "input", content }, context);
	expect((await input.wait(context)).status).toBe("done");
	await chat.waitForIdle(context);
}

async function fixture() {
	const home = mkdtempSync(join(tmpdir(), "argonium-compact-"));
	const server = await endpoint();
	const config = loadConfig({
		ARGONIUM_HOME: home,
		ARGONIUM_CWD: home,
		ARGONIUM_FAUX: "1",
		ARGONIUM_SANDBOX: "off",
		ARGONIUM_EXTERNAL_AGENTS: "off",
	});
	const engine = await openEngine(config);
	engine.start();
	const add = async (path: string) => ({
		provider: await engine.models.add("openai-compatible", {
			api: "openai-responses",
			apiKey: `key-${path}`,
			baseUrl: `${server.base}/${path}`,
			models: [{ id: "routed", contextWindow: 200_000 }],
		}),
		modelId: "routed",
	});
	const { id } = await engine.createSession(home);
	return {
		config,
		engine,
		add,
		id,
		requests: server.requests,
		close: async (current = engine) => {
			await current.close();
			server.close();
			rmSync(home, { recursive: true, force: true });
		},
	};
}

const tail = "recent".repeat(14000);

it("uses the Responses endpoint, replays only the compacted prefix after restart, and isolates accounts", async () => {
	const test = await fixture();
	const { config, add, id, requests } = test;
	let engine = test.engine;
	try {
		const a = await add("a"),
			b = await add("b");
		await engine.setModel(id, a, "off", "temporary");
		let chat = (await engine.conversation(id))!;
		await append(chat, "old prompt");
		await append(chat, tail);
		await engine.compact(id);
		await chat.waitForIdle(context);
		expect(requests).toHaveLength(1);
		expect(requests[0]).toEqual({
			url: "/a/responses/compact",
			auth: "Bearer key-a",
			body: { model: "routed", input: [text("old prompt")] },
		});
		const view = await chat.context(context);
		expect(view.head?.kind).toBe("pi.compaction");
		expect(JSON.stringify(view.messages)).not.toContain("opaque-");
		expect((await engine.sessionModelUsage(id))?.totalTokens).toBe(107);
		await engine.close();
		engine = await openEngine(config);
		engine.start();
		chat = (await engine.conversation(id))!;
		await send(chat, "continue");
		expect(requests.at(-1)?.body.input.slice(-4)).toEqual([text("kept"), item(1), text(tail), text("continue")]);
		await append(chat, "new".repeat(28000));
		await engine.compact(id);
		await chat.waitForIdle(context);
		expect(requests.at(-1)?.url).toBe("/a/responses/compact");
		expect(requests.at(-1)?.body.input).toContainEqual(item(1));
		await send(chat, "again");
		expect(requests.at(-1)?.body.input).toContainEqual(item(2));
		expect(requests.at(-1)?.body.input).not.toContainEqual(item(1));
		const branch = await chat.fork(view.head!.id, { ownership: { kind: "ownerless" } }, context);
		await send(branch, "forked before the second compaction");
		expect(requests.at(-1)?.body.input).toContainEqual(item(1));
		expect(requests.at(-1)?.body.input).not.toContainEqual(item(2));
		await engine.setModel(id, b, "off", "temporary");
		await send(chat, "other account");
		expect(requests.at(-2)?.url).toBe("/a/responses");
		expect(requests.at(-2)?.body.input).toContainEqual(item(2));
		expect(JSON.stringify(requests.at(-2))).not.toContain("other account");
		expect(requests.at(-1)?.url).toBe("/b/responses");
		expect(JSON.stringify(requests.at(-1))).not.toContain("opaque-");
		expect(JSON.stringify(requests.at(-1))).toContain("Earlier conversation summary");

		// Force an automatic blocking compaction. Reuse the portable summary, never
		// send B's recent messages to A or put A's ciphertext in B's compact request.
		await chat.configure({ compaction: { reserveTokens: 199_999, keepRecentTokens: 3 } }, context);
		await send(chat, "trigger automatic compaction");
		expect(requests.slice(-2).map((r) => r.url)).toEqual(["/b/responses/compact", "/b/responses"]);
		expect(JSON.stringify(requests.at(-2))).toContain("Earlier conversation summary");
		expect(JSON.stringify(requests.at(-2))).not.toContain("opaque-");
		expect(requests.at(-1)?.body.input).toContainEqual(item(3));
		await chat.configure({ compaction: null }, context);
		await append(chat, tail);
		await engine.compact(id, "Preserve exact paths");
		await chat.waitForIdle(context);
		expect(requests.at(-1)?.url).toBe("/b/responses");
		expect(requests.at(-1)?.body.input).toContainEqual(item(3));
		expect(JSON.stringify(requests.at(-1))).toContain("Preserve exact paths");
		expect(JSON.stringify((await chat.context(context)).head)).not.toContain("responses-checkpoint");
	} finally {
		await test.close(engine);
	}
}, 20000);

it("falls back to Pi for malformed output rather than committing ambiguous ciphertext", async () => {
	const { engine, id, add, requests, close } = await fixture();
	try {
		await engine.setModel(id, await add("bad"), "off", "temporary");
		const chat = (await engine.conversation(id))!;
		await append(chat, "summarize me");
		await append(chat, tail);
		await engine.compact(id);
		await chat.waitForIdle(context);
		expect(requests.slice(-2).map((r) => r.url)).toEqual(["/bad/responses/compact", "/bad/responses"]);
		expect(JSON.stringify(requests.at(-1)?.body.input)).toContain("summarize me");
		expect((await chat.context(context)).head?.kind).toBe("pi.compaction");
		expect(JSON.stringify((await chat.context(context)).head)).not.toContain("responses-checkpoint");
	} finally {
		await close();
	}
});

it("cancels an in-flight remote compact without starting a summary or replacing history", async () => {
	const { engine, id, add, requests, close } = await fixture();
	try {
		await engine.setModel(id, await add("stall"), "off", "temporary");
		const chat = (await engine.conversation(id))!;
		await append(chat, "keep this");
		await append(chat, tail);
		const before = await chat.context(context);
		await chat.compact(undefined, context);
		await vi.waitFor(() => expect(requests[0]?.url).toBe("/stall/responses/compact"));
		await chat.abort(context, { background: true });
		expect(requests).toHaveLength(1);
		expect(await chat.context(context)).toEqual(before);
	} finally {
		await close();
	}
});

it("remembers only an explicit OAuth operation refusal, without pausing other accounts or transient failures", async () => {
	const { engine, id, add, requests, close } = await fixture();
	try {
		const chat = (await engine.conversation(id))!;
		for (const path of ["denied", "other403", "busy", "ok"]) {
			await engine.setModel(id, await add(path), "off", "temporary");
			for (let n = 0; n < 2; n++) {
				await chat.reset(undefined, context);
				await append(chat, "earlier context");
				await append(chat, tail);
				await engine.compact(id);
				await chat.waitForIdle(context);
				expect((await chat.context(context)).head?.kind).toBe("pi.compaction");
			}
			expect(requests.filter((r) => r.url === `/${path}/responses/compact`)).toHaveLength(path === "denied" ? 1 : 2);
		}
		expect(requests.filter((r) => r.url === "/denied/responses")).toHaveLength(2);
	} finally {
		await close();
	}
});

it("does not replay a flattened prompt over separate system updates", () => {
	const payload = {
		input: [{ role: "developer", content: "combined" }, text("first"), { role: "developer", content: "tool notice" }],
	};
	expect(
		leadingPrompt(payload, [
			{ role: "system", timestamp: 1, content: "first prompt" },
			{ role: "system", timestamp: 2, content: "new instructions" },
		]),
	).toBeUndefined();
});

async function codexFixture(compressed: boolean, reject = false) {
	const { engine, id, close } = await fixture();
	const provider: Provider = openaiCodexProvider();
	const model = provider.getModels()[0]!;
	const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "local" } };
	const apiKey = `test.${Buffer.from(JSON.stringify(claims)).toString("base64")}.test`;
	const requests: { input: unknown[]; prompt_cache_key: string }[] = [];
	const transports: (string | undefined)[] = [];
	const response = (output: unknown) =>
		new Response(sse(output, { context_compression: compressed ? "enabled" : "disabled" }), {
			headers: { "content-type": "text/event-stream" },
		});
	engine.models.models.setProvider({
		...provider,
		auth: { apiKey: { name: "Test", resolve: async () => ({ auth: { apiKey } }) } },
		streamSimple(m, ctx, opts) {
			return provider.streamSimple(m, ctx, {
				...opts,
				transport: "sse",
				async onPayload(payload, selected) {
					// Simulate a work-only prompt that is not part of the persisted transcript.
					const head = leadingPrompt(payload);
					if (head)
						(payload as { input: { content: string }[] }).input[head.index]!.content += "\nrequest-only instructions";
					const wire = (await opts?.onPayload?.(payload, selected)) ?? payload;
					requests.push(wire as (typeof requests)[number]);
					return wire;
				},
				fetch: async () =>
					response({
						type: "message",
						id: `msg_${requests.length}`,
						role: "assistant",
						content: [{ type: "output_text", text: "ok" }],
					}),
			});
		},
		stream(m, ctx, opts) {
			transports.push(opts?.transport);
			return provider.stream<string>(m, ctx, {
				...opts,
				// Exercise the adapter with a local stream only, never open a real socket.
				transport: "sse",
				async onPayload(payload, selected) {
					const wire = await opts?.onPayload?.(payload, selected);
					requests.push(wire as (typeof requests)[number]);
					return wire;
				},
				fetch: async () =>
					reject
						? new Response(`data: ${JSON.stringify({ type: "response.failed", response: { error: refusal } })}\n\n`, {
								headers: { "content-type": "text/event-stream" },
							})
						: response(item(1)),
			});
		},
	});
	await engine.setModel(id, { provider: model.provider, modelId: model.id }, "off", "temporary");
	const chat = (await engine.conversation(id))!;
	return { engine, id, chat, close, model, provider, requests, transports };
}

it("isolates a request-only prompt across forks and model changes", async () => {
	const { engine, id, chat, close, model, provider, requests } = await codexFixture(true);
	try {
		await send(chat, "task");
		expect(JSON.stringify(requests[0])).toContain("request-only instructions");
		const view = await chat.context(context);
		const fork = await chat.fork(view.entries.at(-1)!.id, { ownership: { kind: "ownerless" } }, context);
		await append(fork, tail);
		await fork.compact(undefined, context);
		await fork.waitForIdle(context);
		const other = provider.getModels().find((m) => m.id !== model.id)!;
		await engine.setModel(id, { provider: model.provider, modelId: other.id }, "off", "temporary");
		await append(chat, tail);
		await engine.compact(id);
		await chat.waitForIdle(context);
		expect(requests).toHaveLength(3);
		for (const compact of requests.slice(1)) {
			expect(compact.input.at(-1)).toEqual({ type: "compaction_trigger" });
			expect(JSON.stringify(compact)).not.toContain("request-only instructions");
		}
	} finally {
		await close();
	}
});

it("also remembers structured Codex stream rejections", async () => {
	const { engine, id, chat, close, transports } = await codexFixture(false, true);
	try {
		for (let n = 0; n < 2; n++) {
			await chat.reset(undefined, context);
			await append(chat, "task");
			await append(chat, tail);
			await engine.compact(id);
			await chat.waitForIdle(context);
			expect((await chat.context(context)).head?.kind).toBe("pi.compaction");
		}
		expect(transports).toEqual(["sse"]);
	} finally {
		await close();
	}
});

it.each([
	{ images: false, compressed: true, transport: "sse" },
	{ images: true, compressed: false, transport: "sse" },
	{ images: true, compressed: true, transport: "websocket" },
])(
	"reuses the actual Codex prompt and selects $transport for images=$images, compressed=$compressed",
	async ({ images, compressed, transport }) => {
		const { engine, id, chat, close, model, requests, transports } = await codexFixture(compressed);
		try {
			await send(chat, "task");
			if (images) {
				const call = fauxToolCall("read", { path: "image.png" });
				await chat.submit(
					{
						type: "write",
						entry: {
							kind: "test.image",
							model: [
								fauxAssistantMessage(call, { stopReason: "toolUse" }),
								{
									role: "toolResult",
									toolCallId: call.id,
									toolName: "read",
									content: [{ type: "image", data: "AA==", mimeType: "image/png" }],
									timestamp: Date.now(),
									isError: false,
								},
							],
						},
					},
					context,
				);
			}
			await chat.configure({ instructions: "updated instructions" }, context);
			await send(chat, "next step");
			await append(chat, tail);
			await engine.compact(id);
			await chat.waitForIdle(context);
			const work = requests[1]!,
				compact = requests[2]!;
			expect(work.prompt_cache_key).toBeTruthy();
			expect(compact.prompt_cache_key).toBe(work.prompt_cache_key);
			expect(JSON.stringify(work.input)).toContain("updated instructions");
			expect(JSON.stringify(work.input)).toContain("request-only instructions");
			expect(transports).toEqual([transport]);
			expect(compact.input.slice(0, work.input.length)).toEqual(work.input);
			expect(compact.input.at(-1)).toEqual({ type: "compaction_trigger" });
			await send(chat, "continue");
			expect(requests.at(-1)?.input.slice(-5)).toEqual([
				text("task"),
				text("next step"),
				item(1),
				text(tail),
				text("continue"),
			]);
			expect(protocol({ ...model, api: "openai-completions" })).toBeUndefined();
		} finally {
			await close();
		}
	},
);
