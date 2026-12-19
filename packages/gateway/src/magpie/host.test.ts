import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AuthFlows } from "../auth.ts";
import { type ModelSetup, setupModels } from "../models.ts";
import { magpieHandlers } from "./handlers.ts";

const base = "magpie-fixture";
const target = fileURLToPath(new URL("./fixture.mjs", import.meta.url));
let home: string;
let setup: ModelSetup;
let auth: AuthFlows;

beforeEach(async () => {
	vi.stubEnv("ARGONIUM_TOKEN", "never-send-to-child");
	home = mkdtempSync(join(tmpdir(), "argonium magpie "));
	mkdirSync(join(home, "magpie"));
	writeFileSync(join(home, "magpie/config.json"), JSON.stringify({ plugins: [{ spec: "fixture", target }] }));
	setup = await setupModels({}, home);
	auth = new AuthFlows(setup.models, () => {}, setup.refresh);
});
afterEach(async () => {
	auth.dispose();
	await setup.magpie?.close();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

async function enable() {
	const host = setup.magpie!;
	await host.setEnabled(true);
	expect((await host.list()).errors).toEqual([]);
	return host;
}
async function login(key: string, label?: string) {
	const login = setup.magpie!.login(base, label ? { label } : undefined);
	await login.run({ notify() {}, prompt: async (p) => (p.type === "select" ? "0" : key) });
	await setup.refresh();
	return login.providerId;
}
function ask(content: string, id = "chat", provider = base, signal?: AbortSignal) {
	return setup.models.completeSimple(
		setup.models.getModel(provider, id)!,
		{ messages: [{ role: "user", content, timestamp: 0 }] },
		{ signal, maxRetries: 0 },
	);
}

test("opt-in and exact-version confirmation precede execution; a bad plugin leaves the rest usable", async () => {
	const host = setup.magpie!;
	const handlers = magpieHandlers(host, auth, () => {});
	expect(host.accounts.size).toBe(0);
	expect(host.status).toEqual({ enabled: false, bunVersion: process.versions.bun });
	expect(() => handlers["plugins.enable"]!({ confirmed: false }, {} as never)).toThrow("Confirm");
	for (const [confirmed, spec] of [
		[false, "cursor@1.0.0"],
		[true, "cursor"],
	] as const) {
		await expect(handlers["plugins.change"]!({ action: "install", confirmed, spec }, {} as never)).rejects.toThrow(
			/confirm/i,
		);
	}
	await expect(host.change("remove", "cursor")).rejects.toThrow("Enable");
	writeFileSync(
		join(home, "magpie/config.json"),
		JSON.stringify({
			plugins: [
				{ spec: "broken", target: join(home, "no.mjs") },
				{ spec: "fixture", target },
			],
		}),
	);
	await host.setEnabled(true);
	expect((await host.list()).errors.join(" ")).toContain("broken");
	expect(await setup.providers()).toMatchObject([{ id: base, auth: { configured: false }, origin: "plugin" }]);
	expect(setup.model.provider).toBe("faux");
});

test("Pi sends requests through the plugin, including tool calls, flow control, aliases and abort", async () => {
	await enable();
	await login("test-api-key");
	expect(setup.model).toEqual({ provider: base, modelId: "chat" });
	expect(setup.list()[0]).toMatchObject({ providerName: "Fixture", contextWindow: 8192 });
	expect(await ask("hi")).toMatchObject({ provider: base, model: "chat", content: [{ text: "first" }] });
	expect(await ask("tool")).toMatchObject({ stopReason: "toolUse", content: [{ type: "toolCall", name: "read" }] });
	expect((await ask("long")).content[0]).toMatchObject({ text: "a".repeat(300_000) });
	const ctl = new AbortController();
	const waiting = ask("wait", "chat", base, ctl.signal);
	setTimeout(() => ctl.abort(), 50);
	expect((await waiting).stopReason).toBe("aborted");
	expect((await ask("hi")).stopReason).toBe("stop");
	for (const id of ["messages", "responses", "gemini"]) {
		const response = await ask("hi", id);
		expect(response, response.errorMessage).toMatchObject({ model: id, stopReason: "stop", content: [{ text: id }] });
	}
});

test("a crashing plugin withdraws its models without taking down the gateway", async () => {
	const host = await enable();
	await login("test-api-key");
	expect((await ask("crash")).stopReason).toBe("error");
	await vi.waitFor(() => expect(setup.model.provider).toBe("faux"));
	expect((await host.list()).errors).not.toHaveLength(0);
	await host.setEnabled(true);
	expect((await ask("hi")).stopReason).toBe("stop");
});

test("disabling plugins cancels unanswered logins, without stale prompts on re-enable", async () => {
	const host = await enable();
	const flowId = auth.start(base, "api_key", host.login(base));
	const flow = () => auth.list().find((f) => f.flowId === flowId)!;
	expect(flow().prompt?.type).toBe("select");
	await host.setEnabled(false);
	expect(flow().status).toBe("cancelled");
	await host.setEnabled(true);
	expect(auth.start(base, "api_key", host.login(base))).not.toBe(flowId);
});

test("host account ids and per-account catalogs survive provider edits and restarts without copying keys", async () => {
	const host = await enable();
	await login("test-api-key");
	const extra = await login("second-key", "Work");
	const providers = await setup.providers();
	expect(providers.map((p) => [p.id, p.modelCount])).toEqual([
		[base, 4],
		[extra, 1],
	]);
	expect(providers[0]?.icon).toBe("https://fixture.invalid/icon.png");
	expect((await ask("hi", "second", extra)).content).toMatchObject([{ text: "second" }]);
	expect(setup.models.getModel(base, "second")).toBeUndefined();
	expect((await host.feature(extra, "usage")).plan).toBe("second");
	expect((await host.feature(base, "checkin")).outcome).toBe("action_required");
	await login("second-key", "Duplicate");
	expect(host.accounts.size).toBe(2);
	await host.rename(extra, "Other");
	const local = await setup.add("openai-compatible", {
		name: "Other provider",
		baseUrl: "http://localhost:1",
		models: [{ id: "local" }],
	});
	expect(setup.list().find((m) => m.provider === extra)?.providerName).toContain("Other");
	await host.close();
	setup = await setupModels({}, home);
	expect(setup.model.provider).toBe(local);
	expect(setup.list().find((m) => m.provider === extra)?.providerName).toContain("Other");
	expect(JSON.stringify(await setup.providers())).not.toContain("second-key");
	expect(existsSync(join(home, "auth.json"))).toBe(false);
	expect(readFileSync(join(home, "magpie/plugin-auth.json"), "utf8")).toContain("second-key");
	const again = setup.magpie!;
	await again.signOut(base);
	expect(setup.list().some((m) => m.provider === base)).toBe(false);
	expect((await ask("hi", "second", extra)).content).toMatchObject([{ text: "second" }]);
	await again.signOut(extra, true);
	await again.setEnabled(false);
	expect(setup.list().map((m) => m.provider)).toEqual([local]);
	expect(readFileSync(join(home, "magpie/plugin-auth.json"), "utf8")).not.toContain("second-key");
});

test("the gateway's login flow validates answers, prompts for OAuth codes and discards cancelled slots", async () => {
	const host = await enable();
	const flowId = auth.start(base, "api_key", host.login(base));
	const flow = () => auth.list().find((entry) => entry.flowId === flowId)!;
	const answer = async (value: string) => {
		await vi.waitFor(() => expect(flow().prompt).toBeDefined());
		expect(auth.respond(flowId, flow().prompt!.id, value)).toBe(true);
	};
	await answer("1");
	await answer("invalid");
	await answer("ok");
	await answer("test");
	await vi.waitFor(() => expect(flow().status).toBe("succeeded"));
	expect(flow().events).toMatchObject([{ type: "info", message: "Try again" }, { type: "auth_url" }]);
	expect((await ask("hi")).content).toMatchObject([{ text: "first" }]);
	const extra = host.login(base, {});
	const id = auth.start(extra.providerId, "api_key", extra);
	auth.cancel(id);
	await vi.waitFor(() => expect(auth.list().find((f) => f.flowId === id)?.status).toBe("cancelled"));
	expect(host.accounts.size).toBe(1);
});
