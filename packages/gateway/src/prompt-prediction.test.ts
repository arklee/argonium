import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type FauxResponseFactory,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxToolCall,
} from "@earendil-works/pi-ai/providers/faux";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { predictionText } from "./prompt-prediction.ts";
import { SessionRegistry } from "./sessions.ts";

it("accepts only a finished, short user message, never commands or tool calls", () => {
	for (const value of ["NONE", "/new", "```code```", "one\ntwo", "x".repeat(161)])
		expect(predictionText(fauxAssistantMessage(value))).toBeUndefined();
	expect(predictionText(fauxAssistantMessage("Go", { stopReason: "length" }))).toBeUndefined();
	expect(predictionText(fauxAssistantMessage([fauxText("Go"), fauxToolCall("bash", {})]))).toBeUndefined();
	expect(predictionText(fauxAssistantMessage("  那第二种方案呢？ "))).toBe("那第二种方案呢？");
});

it("shares the last provider request prefix and cache identity, but not the conversation or continuation", async () => {
	const root = mkdtempSync(join(tmpdir(), "argonium-prediction-"));
	const engine = await openEngine(
		loadConfig({
			ARGONIUM_HOME: join(root, "gateway"),
			ARGONIUM_CWD: root,
			ARGONIUM_FAUX: "1",
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_EXTERNAL_AGENTS: "off",
		}),
	);
	const registry = new SessionRegistry(
		engine,
		() => {},
		() => {},
	);
	const chat = await registry.create(root, "owner");
	try {
		const provider = "test-local";
		const modelId = "demo";
		const fake = fauxProvider({ provider, models: [{ id: modelId }], tokensPerSecond: 10000 });
		engine.models.models.setProvider(fake.provider);
		await registry.update(chat.id, (record) => {
			record.name = "No title sampling";
		});
		await engine.setModel(chat.id, { provider, modelId }, "off", "temporary");
		const calls: Parameters<FauxResponseFactory>[] = [];
		const record =
			(answer: string): FauxResponseFactory =>
			(...args) => {
				calls.push(args);
				return fauxAssistantMessage(answer);
			};
		fake.setResponses([record("First answer"), record("Second answer"), record("Show me the tests")]);
		const send = async (id: string) => {
			const n = calls.length;
			await registry.prompt(chat.id, id, id, false);
			await vi.waitFor(
				() => {
					expect(calls.length).toBe(n + 1);
					expect(chat.running).toBe(false);
				},
				{ timeout: 3000 },
			);
			return chat.state.items.at(-1)!.id;
		};
		const first = await send("first request");
		const last = await send("second request");
		const predict = (id: string, signal = new AbortController().signal) => engine.predictions.predict(chat, id, signal);
		expect(await predict(first)).toBeUndefined();
		expect(calls).toHaveLength(2);
		const before = await chat.conversation.context(context);
		const usage = await engine.sessionModelUsage(chat.id);
		const controller = new AbortController();
		const one = predict(last, controller.signal);
		const two = predict(last);
		controller.abort();
		expect(await one).toBeUndefined();
		expect(await two).toBe("Show me the tests");
		expect(await predict(last)).toBe("Show me the tests");
		expect(calls).toHaveLength(3);
		const [main, options, , model] = calls[1]!;
		const [sample, sampling, , sampledModel] = calls[2]!;
		expect(sampledModel).toEqual(model);
		expect(options?.sessionId).toBeTruthy();
		expect(sampling?.sessionId).toBe(options?.sessionId);
		expect(sampling?.cacheRetention).toBe(options?.cacheRetention);
		expect(sampling).toMatchObject({ disableContinuation: true, transport: "sse", maxRetries: 0, maxTokens: 96 });
		expect(main.messages.some((m) => m.role === "system" && m.toolsAdded?.length)).toBe(true);
		expect(JSON.stringify(main.messages)).toContain("First answer");
		expect(sample.messages.slice(0, -2)).toEqual(main.messages);
		expect(sample.messages.slice(-2)).toMatchObject([{ role: "assistant" }, { role: "user" }]);
		expect(JSON.stringify(sample.messages.at(-2))).toContain("Second answer");
		expect(await chat.conversation.context(context)).toEqual(before);
		const after = await engine.sessionModelUsage(chat.id);
		const mainUsage = chat.state.lastUsage!;
		const prefix = mainUsage.input + mainUsage.cacheRead + mainUsage.cacheWrite;
		expect(prefix).toBeGreaterThan(0);
		expect(after!.cacheRead - usage!.cacheRead).toBe(prefix);
		expect(after!.totalTokens).toBeGreaterThan(usage!.totalTokens);

		fake.appendResponses([record("Third answer"), record("Ignore this one")]);
		const next = await send("third request");
		expect(JSON.stringify(calls[3]![0])).not.toContain("Show me the tests");
		const stop = new AbortController();
		const pending = predict(next, stop.signal);
		stop.abort();
		expect(await pending).toBeUndefined();
		expect(await predict(next)).toBeUndefined();
		expect(calls.length).toBeLessThanOrEqual(5);
	} finally {
		await chat.close();
		await engine.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 15000);
