import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { openEngine } from "./engine.ts";
import { type LoadedSession, SessionRegistry } from "./sessions.ts";
import { openSettings } from "./settings.ts";

it("isolates model and effort by person and provider, pins drafts and finishes a tool loop on its original model", async () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-models-"));
	const config = loadConfig({
		ARGONIUM_HOME: home,
		ARGONIUM_CWD: home,
		ARGONIUM_FAUX: "1",
		ARGONIUM_FAUX_TPS: "1000",
		ARGONIUM_SANDBOX: "off",
		ARGONIUM_PERMISSION: "auto",
	});
	const engine = await openEngine(config);
	const registry = new SessionRegistry(
		engine,
		() => {},
		() => {},
	);
	const sessions: LoadedSession[] = [];
	const create = async (user = "owner") => {
		const session = await registry.create(home, user);
		sessions.push(session);
		return session;
	};
	try {
		const add = async (name: string) => ({
			provider: await engine.models.add("openai-compatible", {
				name,
				baseUrl: "http://127.0.0.1:1/v1",
				models: [
					{ id: "alpha", reasoning: true },
					{ id: "beta", reasoning: false },
				],
			}),
			modelId: "alpha",
		});
		const a = await add("A"),
			b = await add("B");
		const draft = await create(),
			other = await create("guest"),
			pinned = await create(),
			chat = await create();
		const faux = { provider: "faux", modelId: "faux-1" };
		await registry.setModel(pinned.id, faux, "owner", true);
		await registry.setModel(chat.id, b, "owner", false, "low");
		expect((await create()).state.thinkingLevel).toBe("low");
		await vi.waitFor(() => expect(draft.state.thinkingLevel).toBe("low"));
		await registry.setModel(chat.id, b, "owner", true, "high");
		expect((await create()).state.thinkingLevel).toBe("low");
		await registry.setThinkingLevel(chat.id, "high", "owner");
		await vi.waitFor(() => expect(draft.state.model?.provider).toBe(b.provider));
		expect(other.state.model?.provider).toBe(a.provider);
		expect(pinned.state.model?.provider).toBe("faux");
		expect((await create()).state.thinkingLevel).toBe("high");
		await registry.setModel(chat.id, a, "owner", true);
		await registry.setThinkingLevel(chat.id, "low", "owner");
		expect((await create()).state.model?.provider).toBe(b.provider);
		await registry.setModel(chat.id, b, "owner");
		await vi.waitFor(() => expect(chat.state.thinkingLevel).toBe("high"));
		await registry.setModel(chat.id, a, "owner");
		await vi.waitFor(() => expect(chat.state.thinkingLevel).toBe("low"));
		expect(openSettings(config).piFor("owner").defaultModel).toEqual({ provider: a.provider, id: "alpha" });
		expect(openSettings(config).piFor("guest").defaultModel).toBeUndefined();
		await registry.setModel(chat.id, { ...b, modelId: "beta" }, "owner");
		expect((await create()).state.thinkingLevel).toBe("off");
		await registry.prompt(pinned.id, "test", "!sleep 0.5; echo model-test", false);
		await vi.waitFor(() => expect(pinned.running).toBe(true));
		await registry.setModel(pinned.id, b, "owner");
		await vi.waitFor(() => expect(pinned.state.model?.provider).toBe(b.provider));
		expect(pinned.running).toBe(true);
		expect(pinned.view.docs["pi.agent"]).toMatchObject({ model: faux });
		await vi.waitFor(() => expect(pinned.running).toBe(false), { timeout: 4000 });
		expect(pinned.state.lastRunOutcome).toBe("completed");
		expect(pinned.view.docs["pi.agent"]).toMatchObject({ model: b, thinkingLevel: "high" });
		await registry.setModel(chat.id, a, "owner");
		expect(pinned.state.model?.provider).toBe(b.provider);
		await engine.models.setEnabled(a.provider, false);
		await registry.syncDrafts();
		await vi.waitFor(() => expect(draft.state.model?.provider).toBe(b.provider));
		expect(pinned.state.model?.provider).toBe(b.provider);
		await engine.models.setEnabled(a.provider, true);
		await registry.syncDrafts();
		await vi.waitFor(() => expect(draft.state.model?.provider).toBe(a.provider));
		expect(pinned.state.model?.provider).toBe(b.provider);
		expect(await engine.sessionsUsingProvider(b.provider)).toBe(1);
		const interrupted = await create();
		await registry.setModel(interrupted.id, faux, "owner", true);
		await registry.prompt(interrupted.id, "interrupt", "!sleep 1", false);
		await vi.waitFor(() => expect(interrupted.running).toBe(true));
		await registry.setModel(interrupted.id, a, "owner", true);
		await registry.setThinkingLevel(interrupted.id, "high", "owner");
		await registry.abort(interrupted.id);
		await vi.waitFor(() =>
			expect(interrupted.view.docs["pi.agent"]).toMatchObject({ model: a, thinkingLevel: "high" }),
		);
		engine.settings.forgetProvider(b.provider);
		expect(engine.settings.levelFor("owner", { provider: b.provider, id: "alpha" })).toBe("medium");
		expect(engine.settings.piFor("owner").defaultModel?.provider).toBe(a.provider);
	} finally {
		for (const session of sessions) await session.close();
		await engine.close();
		rmSync(home, { recursive: true, force: true });
	}
}, 15000);
