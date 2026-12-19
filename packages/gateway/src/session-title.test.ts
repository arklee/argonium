import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai/providers/faux";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { type Engine, openEngine } from "./engine.ts";
import { generateSessionTitle } from "./session-title.ts";
import { SessionRegistry } from "./sessions.ts";

const model = { provider: "test-local", modelId: "demo" };

async function setup() {
	const home = mkdtempSync(join(tmpdir(), "argonium-title-"));
	const engine = await openEngine(
		loadConfig({ ARGONIUM_HOME: home, ARGONIUM_CWD: home, ARGONIUM_FAUX: "1", ARGONIUM_SANDBOX: "off" }),
	);
	const registry = new SessionRegistry(
		engine,
		() => {},
		() => {},
	);
	const chat = await registry.create(home, "owner");
	onTestFinished(async () => {
		await chat.close();
		await engine.close();
		rmSync(home, { recursive: true, force: true });
	});
	const fake = fauxProvider({ provider: model.provider, models: [{ id: model.modelId }], tokensPerSecond: 10000 });
	engine.models.models.setProvider(fake.provider);
	await engine.setModel(chat.id, model, "off", "temporary");
	return { engine, registry, chat, fake };
}

it("publishes a title from just the first prompt while the main response is still blocked", async () => {
	const { registry, chat, fake, engine } = await setup();
	let release!: () => void;
	const blocked = new Promise<void>((resolve) => {
		release = resolve;
	});
	fake.setResponses([
		async () => {
			await blocked;
			return fauxAssistantMessage("done");
		},
		fauxAssistantMessage("follow-up"),
	]);
	const ask = vi.spyOn(engine, "ask").mockResolvedValue("标题：“修复登录跳转循环”。\n其他内容");
	const text = `${"我想问一下，".repeat(45)}怎么修复登录跳转循环？`;
	try {
		await registry.prompt(chat.id, "first", text, false);
		await vi.waitFor(() => expect(chat.state.name).toBe("修复登录跳转循环"));
		expect((await registry.list())[0]).toMatchObject({ name: "修复登录跳转循环", running: true });
		expect(ask).toHaveBeenCalledWith(model, expect.any(String), text, expect.objectContaining({ maxRetries: 0 }));
	} finally {
		release();
	}
	await vi.waitFor(() => expect(chat.state.lastRunOutcome).toBe("completed"));
	await registry.prompt(chat.id, "second", "再检查一次", false);
	await vi.waitFor(() => expect(chat.userMessages().count).toBe(2));
	await vi.waitFor(() => expect(chat.running).toBe(false));
	expect(ask).toHaveBeenCalledTimes(1);
});

it("does not overwrite a manual rename while the title is pending", async () => {
	const { registry, chat, fake, engine } = await setup();
	fake.setResponses([fauxAssistantMessage("done")]);
	const ask = vi.spyOn(engine, "ask").mockImplementation(async () => {
		await registry.update(chat.id, (record) => {
			record.name = "自己写的标题";
			record.autoNamed = true;
		});
		return "自动生成的标题";
	});
	await registry.prompt(chat.id, "first", "帮我查一下登录问题", false);
	await vi.waitFor(() => expect(chat.state.lastRunOutcome).toBe("completed"));
	expect(ask).toHaveBeenCalledTimes(1);
	expect(chat.state.name).toBe("自己写的标题");
});

it("bounds long input and shortens titles without splitting words", async () => {
	const ask = vi.fn<Engine["ask"]>().mockResolvedValue("Fix OAuth redirect loop after refreshing credentials");
	const title = await generateSessionTitle(ask, model, `start${"a".repeat(3000)}end`);
	expect(ask.mock.calls[0]?.[2]).toBe(`start${"a".repeat(795)}\n…\n${"a".repeat(397)}end`);
	expect(title).toBe("Fix OAuth redirect loop after…");
	ask.mockResolvedValue("修".repeat(40));
	expect(await generateSessionTitle(ask, model, "test")).toMatch(/^修{1,17}…$/);
	ask.mockResolvedValue("a".repeat(50));
	expect(await generateSessionTitle(ask, model, "test")).toBe(`${"a".repeat(35)}…`);
	ask.mockResolvedValue(undefined);
	expect(await generateSessionTitle(ask, model, "test")).toBeUndefined();
});
