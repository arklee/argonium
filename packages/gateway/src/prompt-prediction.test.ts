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
import { predictionResult } from "./prompt-prediction.ts";
import { SessionRegistry } from "./sessions.ts";

it("accepts only a finished, short user message, never commands or tool calls", () => {
	for (const value of ["/new", "```code```", "one\ntwo", "x".repeat(161)])
		expect(predictionResult(fauxAssistantMessage(value))).toEqual({ reason: "filtered" });
	expect(predictionResult(fauxAssistantMessage("NONE"))).toEqual({ reason: "none" });
	expect(predictionResult(fauxAssistantMessage("Go", { stopReason: "length" }))).toEqual({ reason: "truncated" });
	expect(predictionResult(fauxAssistantMessage([fauxText("Go"), fauxToolCall("bash", {})]))).toEqual({
		reason: "filtered",
	});
	expect(predictionResult(fauxAssistantMessage("  那第二种方案呢？ "))).toEqual({ text: "那第二种方案呢？" });
});

const scenarios = [
	{ api: "faux", level: "off", flagged: false, managed: false, expected: undefined },
	{ api: "openai-codex-responses", level: "high", flagged: true, managed: true, expected: "low" },
	{ api: "openai-responses", level: "medium", flagged: true, managed: true, expected: "low" },
	{ api: "anthropic-messages", level: "high", flagged: true, managed: true, expected: "low" },
	// Sign in with ChatGPT on the OpenAI provider ignores the catalog flag.
	{ api: "openai-responses", level: "high", flagged: true, managed: false, expected: "high" },
	{ api: "anthropic-messages", level: "medium", flagged: false, managed: true, expected: "medium" },
	{ api: "openai-codex-responses", level: "low", flagged: true, managed: true, expected: "low" },
	{ api: "openai-responses", level: "minimal", flagged: true, managed: true, expected: "minimal" },
	{ api: "openai-completions", level: "high", flagged: true, managed: true, expected: "high" },
] as const;

it.each(scenarios)("reuses the $api prefix in isolation ($level → $expected)", checkPrediction, 15000);

async function checkPrediction({ api, level, flagged, managed, expected }: (typeof scenarios)[number]) {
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
		const fake = fauxProvider({
			provider,
			api,
			models: [{ id: modelId, reasoning: level !== "off" }],
			tokensPerSecond: 10000,
		});
		if (api === "openai-codex-responses") fake.models[0].thinkingLevelMap = { off: null };
		if (flagged) Object.assign(fake.models[0], { compat: { supportsMidConvoEffort: true } });
		engine.models.models.setProvider(fake.provider);
		await registry.update(chat.id, (record) => {
			record.name = "No title sampling";
		});
		await engine.setModel(chat.id, { provider, modelId }, level, "temporary");
		const calls: Parameters<FauxResponseFactory>[] = [];
		const record =
			(answer: string): FauxResponseFactory =>
			(...args) => {
				calls.push(args);
				const reply = fauxAssistantMessage(answer);
				if (managed) reply.providerThinkingLevel = args[1]?.reasoning;
				return reply;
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
		const predict = (id: string, signal = new AbortController().signal) => engine.predictions.predict(chat, id, signal);
		const last = await send("second request");
		expect(await predict(first)).toEqual({ reason: "unavailable" });
		expect(calls).toHaveLength(2);
		const before = await chat.conversation.context(context);
		const usage = await engine.sessionModelUsage(chat.id);
		const controller = new AbortController();
		const one = predict(last, controller.signal);
		const two = predict(last);
		controller.abort();
		expect(await one).toEqual({ reason: "unavailable" });
		expect(await two).toEqual({ text: "Show me the tests" });
		expect(await predict(last)).toEqual({ text: "Show me the tests" });
		expect(calls).toHaveLength(3);
		const [main, options, , model] = calls[1]!;
		const [sample, sampling, , sampledModel] = calls[2]!;
		expect(sampledModel).toEqual(model);
		expect(options?.sessionId).toBeTruthy();
		expect(sampling?.sessionId).toBe(options?.sessionId);
		expect(sampling?.cacheRetention).toBe(options?.cacheRetention);
		expect(options?.reasoning).toBe(level === "off" ? undefined : level);
		expect(sampling?.reasoning).toBe(expected);
		expect(sampling).toMatchObject({
			disableContinuation: true,
			transport: "sse",
			maxRetries: 0,
			maxTokens: level === "off" ? 96 : 1024,
		});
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
		expect(calls[3]![1]?.reasoning).toBe(options?.reasoning);
		expect(JSON.stringify(calls[3]![0])).not.toContain("Show me the tests");
		const stop = new AbortController();
		const pending = predict(next, stop.signal);
		stop.abort();
		expect(await pending).toEqual({ reason: "unavailable" });
		expect(await predict(next)).toEqual({ reason: "unavailable" });
		expect(calls.length).toBeLessThanOrEqual(5);
	} finally {
		await chat.close();
		await engine.close();
		rmSync(root, { recursive: true, force: true });
	}
}
