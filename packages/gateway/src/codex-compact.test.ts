import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Provider } from "@earendil-works/pi-ai";
import { openaiCodexProvider } from "@earendil-works/pi-ai/providers/openai-codex";
import type { Conversation } from "@earendil-works/pi-durable";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { protocol } from "./responses-compact.ts";

const usage = { input_tokens: 100, output_tokens: 7, total_tokens: 107 };
const item = (n: number) => ({ type: "compaction", encrypted_content: `opaque-${n}` });
const text = (value: string) => ({ role: "user", content: [{ type: "input_text", text: value }] });
function sse(output: unknown) {
	return [
		{ type: "response.output_item.done", item: output, output_index: 0 },
		{ type: "response.completed", response: { status: "completed", output: [output], usage } },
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

it("reuses the Codex work request's cache key and prefix, including a mid-conversation prompt change", async () => {
	const { engine, id, close } = await fixture();
	const provider: Provider = openaiCodexProvider();
	const model = provider.getModels()[0]!;
	const claims = { "https://api.openai.com/auth": { chatgpt_account_id: "local" } };
	const apiKey = `test.${Buffer.from(JSON.stringify(claims)).toString("base64")}.test`;
	const requests: { input: unknown[]; prompt_cache_key: string }[] = [];
	const response = (output: unknown) => new Response(sse(output), { headers: { "content-type": "text/event-stream" } });
	engine.models.models.setProvider({
		...provider,
		auth: { apiKey: { name: "Test", resolve: async () => ({ auth: { apiKey } }) } },
		streamSimple(m, ctx, opts) {
			return provider.streamSimple(m, ctx, {
				...opts,
				transport: "sse",
				async onPayload(payload, selected) {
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
			return provider.stream<string>(m, ctx, {
				...opts,
				async onPayload(payload, selected) {
					const wire = await opts?.onPayload?.(payload, selected);
					requests.push(wire as (typeof requests)[number]);
					return wire;
				},
				fetch: async () => response(item(1)),
			});
		},
	});
	try {
		await engine.setModel(id, { provider: model.provider, modelId: model.id }, "off", "temporary");
		const chat = (await engine.conversation(id))!;
		await send(chat, "task");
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
});
