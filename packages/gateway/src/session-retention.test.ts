import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { context, openEngine } from "./engine.ts";
import { SessionRegistry } from "./sessions.ts";

async function fixture() {
	const cwd = mkdtempSync(join(tmpdir(), "argonium-idle-"));
	const config = loadConfig({
		ARGONIUM_HOME: join(cwd, "home"),
		ARGONIUM_CWD: cwd,
		ARGONIUM_FAUX: "1",
		ARGONIUM_FAUX_TPS: "10000",
		ARGONIUM_SANDBOX: "off",
		ARGONIUM_EXTERNAL_AGENTS: "off",
	});
	const start = async () => {
		const engine = await openEngine(config);
		const registry = new SessionRegistry(
			engine,
			() => {},
			() => {},
		);
		await registry.resumePending();
		engine.start();
		return { engine, registry };
	};
	let current = await start();
	const stop = async () => {
		await current.registry.flush();
		await current.engine.close();
	};
	onTestFinished(async () => {
		await stop();
		rmSync(cwd, { recursive: true, force: true });
	});
	async function restart() {
		await stop();
		current = await start();
		return current;
	}
	const complete = async () => {
		const { registry } = current;
		const session = await registry.create(cwd);
		await registry.prompt(session.id, "first", "test", false);
		await session.conversation.waitForIdle(context);
		await vi.waitFor(() => expect(session.state.lastRunOutcome).toBe("completed"));
		await registry.flush();
		return session;
	};
	return { ...current, cwd, restart, complete };
}

const expired = () => Date.now() + 6 * 60_000;

it("pages a restarted branch, preserves live updates and supports a concurrent full reader and early edit", async () => {
	const { registry, cwd, restart } = await fixture();
	const session = await registry.create(cwd);
	const { id } = session;
	for (let n = 0; n < 165; n++) {
		await registry.prompt(id, `turn-${n}`, `question ${n}`, false);
		await session.conversation.waitForIdle(context);
	}
	await vi.waitFor(() => expect(session.userMessages().count).toBe(165));
	const { registry: cold } = await restart();
	const loaded = await cold.open(id, true);
	const { state, seq } = loaded.snapshot(true);
	expect(state.history?.remaining).toBe(85);
	expect(loaded.view.entries.length).toBeLessThanOrEqual(160);
	expect(loaded.userMessages()).toEqual({ count: 165, first: "question 0" });
	await expect(loaded.earlier({ before: state.history!.before, remaining: 5 })).rejects.toThrow();
	const mid = await loaded.earlier(state.history!);
	expect(mid.history?.remaining).toBe(5);
	expect(loaded.seq).toBe(seq);
	await cold.prompt(id, "later", "another", false);
	await loaded.conversation.waitForIdle(context);
	await vi.waitFor(() => expect(loaded.userMessages().count).toBe(166));
	const oldest = await loaded.earlier(mid.history!);
	expect(oldest.history).toBeUndefined();
	expect([...oldest.items, ...mid.items, ...state.items]).toEqual(session.state.items);
	const liveSeq = loaded.seq;
	const full = (await cold.complete(id)).snapshot();
	expect(full.state.history).toBeUndefined();
	expect(full.seq).toBe(liveSeq);
	expect(full.state.items.filter((i) => i.kind === "user")).toHaveLength(166);
	const early = oldest.items.filter((item) => item.kind === "user")[1]!;
	await cold.editMessage(id, early.id, "replacement", "edit");
	await loaded.conversation.waitForIdle(context);
	await vi.waitFor(() => expect(loaded.userMessages().count).toBe(2));
	await expect(loaded.earlier(mid.history!)).rejects.toThrow();
	const last = loaded.state.items.findLast((item) => item.kind === "user")!;
	await cold.switchBranch(id, last.id, -1);
	expect(loaded.userMessages().count).toBe(166);
	expect(loaded.snapshot(true).state.history?.remaining).toBe(86);
}, 30_000);

it("keeps summaries cold across restart, including existing indexes without result metadata", async () => {
	const { engine, registry, restart, complete } = await fixture();
	const a = await complete();
	const b = await complete();
	await engine.updateSession(b.id, (record) => {
		delete record.result;
	});
	const before = await registry.list();
	const cold = await restart();
	expect(await cold.registry.list()).toEqual(before.map((s) => ({ ...s, loaded: false })));
	expect(cold.engine.sessions()[b.id]?.result).toBe("completed");
	expect(cold.engine.resources.has(a.id)).toBe(false);
	const hot = await cold.registry.open(a.id);
	expect(hot.state.items).toEqual(a.state.items);
	expect(cold.engine.resources.has(a.id)).toBe(true);
	expect(cold.engine.resources.has(b.id)).toBe(false);
});

it("preserves failures in the cold list without reopening their transcript", async () => {
	const { engine, registry, cwd, restart } = await fixture();
	const chat = await registry.create(cwd);
	await engine.setModel(chat.id, { provider: "test-missing", modelId: "missing" }, "off", "temporary");
	await registry.prompt(chat.id, "missing-model", "test", false);
	await vi.waitFor(() => expect(chat.state.lastRunOutcome).toBe("error"));
	const cold = await restart();
	expect(await cold.registry.list()).toMatchObject([{ loaded: false, lastRunOutcome: "error" }]);
});

it("protects subscribers and outstanding requests, invalidates the old cursor, and serializes reopen", async () => {
	const { registry, engine, complete } = await fixture();
	const session = await complete();
	const { id, seq } = session;
	const close = vi.spyOn(session, "close");
	await registry.trim(new Set([id]), expired());
	const release = registry.hold(id);
	await registry.trim(new Set(), expired());
	expect(close).not.toHaveBeenCalled();
	release();
	const trim = registry.trim(new Set(), expired());
	expect(await registry.list()).toMatchObject([{ loaded: false, lastRunOutcome: "completed" }]);
	expect(engine.resources.has(id)).toBe(false);
	const first = registry.open(id);
	const second = registry.open(id);
	await trim;
	const next = await first;
	expect(await second).toBe(next);
	expect(close).toHaveBeenCalledTimes(1);
	expect(next).not.toBe(session);
	expect(next.replay(seq)).toBeUndefined();
	expect(next.replay(next.seq)).toEqual([]);
	expect(next.state.items).toEqual(session.state.items);
	await registry.prompt(id, "second", "more", false);
	await next.conversation.waitForIdle(context);
	await vi.waitFor(() => expect(next.userMessages().count).toBe(2));
	expect(session.userMessages().count).toBe(1);
});

it("does not evict approval gates and recovers them without reopening unrelated history", async () => {
	const { registry, cwd, restart, complete } = await fixture();
	const done = await complete();
	const pending = await registry.create(cwd);
	await registry.prompt(pending.id, "ask", '!!ask {"prompts":[{"title":"Which target?"}]}', false);
	await vi.waitFor(() => expect(pending.state.pendingInteractions).toHaveLength(1));
	await registry.flush();
	await registry.trim(new Set(), expired());
	expect(await registry.open(pending.id)).toBe(pending);
	const restored = await restart();
	await vi.waitFor(async () => {
		const rows = await restored.registry.list();
		expect(rows.find((s) => s.sessionId === pending.id)).toMatchObject({ loaded: true, awaitingInput: true });
		expect(rows.find((s) => s.sessionId === done.id)).toMatchObject({ loaded: false, lastRunOutcome: "completed" });
	});
	await restored.registry.abort(pending.id);
	await vi.waitFor(async () => expect((await restored.registry.open(pending.id)).running).toBe(false));
	await restored.registry.flush();
	await restored.registry.trim(new Set(), expired());
	expect((await restored.registry.list()).find((s) => s.sessionId === pending.id)).toMatchObject({
		loaded: false,
		stopped: true,
	});
});

it("restores unsent steering after abort and never evicts the pending queue", async () => {
	const { registry, cwd, restart } = await fixture();
	const chat = await registry.create(cwd);
	await registry.prompt(chat.id, "ask", '!!ask {"prompts":[{"title":"Which target?"}]}', false);
	await vi.waitFor(() => expect(chat.state.pendingInteractions).toHaveLength(1));
	await registry.prompt(chat.id, "later", "steer me", true);
	await registry.abort(chat.id);
	await vi.waitFor(() => expect(chat.state.queue.pending?.runId).toBeNull());
	const { registry: restored } = await restart();
	await restored.flush();
	await restored.trim(new Set(), expired());
	expect(await restored.list()).toMatchObject([{ loaded: true, running: false, waiting: true }]);
	expect((await restored.open(chat.id)).state.queue.steering).toEqual(["steer me"]);
});

it("bounds recently used idle sessions by count and estimated bytes, independent of TTL", async () => {
	const { registry, cwd } = await fixture();
	const sessions = [];
	for (let i = 0; i < 12; i++) {
		const session = await registry.create(cwd);
		session.lastUsed = Date.now() + i * 100;
		sessions.push(session);
	}
	const closed = sessions.map((s) => vi.spyOn(s, "close"));
	await registry.trim(new Set());
	expect(closed.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
	vi.spyOn(sessions[11]!, "idleBytes").mockReturnValue(128 * 1024 * 1024 + 1);
	await registry.trim(new Set());
	expect(closed.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
	vi.spyOn(sessions[10]!, "idleBytes").mockReturnValue(128 * 1024 * 1024);
	await registry.trim(new Set());
	expect(closed.map((spy) => spy.mock.calls.length)).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 1]);
});
