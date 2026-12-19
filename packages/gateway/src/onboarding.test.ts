import { mkdtempSync, rmSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketAgentClient } from "@argonium/shared";
import { expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { startGateway } from "./gateway.ts";
import { ONBOARDING_VERSION, onboardingState } from "./onboarding.ts";

it("shows the guide to a fresh owner, but leaves installations predating onboarding alone", () => {
	expect(onboardingState(undefined, true).done).toBe(false);
	expect(onboardingState(undefined, false).done).toBe(true);
});
it("retains both finished and dismissed states across upgrades", () => {
	for (const completedSteps of [[], ["appearance", "permissions", "models"]])
		expect(onboardingState({ version: 1, completedSteps, done: true }, false).done).toBe(true);
});
it("keeps an unfinished setup without reviving obsolete steps", () => {
	const partial = onboardingState({ version: 1, completedSteps: ["presets", "models"], done: false }, false);
	expect(partial).toEqual({ version: ONBOARDING_VERSION, completedSteps: ["models"], done: false });
	expect(onboardingState(partial, false)).toEqual(partial);
	expect(onboardingState({ version: 1, completedSteps: ["models", "project"], done: false }, false).done).toBe(true);
});
it("preserves a newer gateway's state", () => {
	const future = { version: ONBOARDING_VERSION + 1, completedSteps: ["other"], done: true };
	expect(onboardingState(future, false)).toEqual(future);
});

it("shares completion across clients and keeps an unfinished guide through restart", async () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-onboarding-"));
	const config = loadConfig({
		ARGONIUM_HOME: home,
		ARGONIUM_CWD: home,
		ARGONIUM_PORT: "0",
		ARGONIUM_EXTERNAL_AGENTS: "off",
		ARGONIUM_FAUX: "1",
	});
	async function visit(fn: (client: WebSocketAgentClient) => Promise<void>) {
		const gateway = await startGateway(config);
		const url = `ws://127.0.0.1:${(gateway.server.http.address() as AddressInfo).port}`;
		const client = new WebSocketAgentClient({ url, token: config.token, clientName: "setup" });
		try {
			await fn(client);
		} finally {
			client.close();
			await gateway.close();
		}
	}
	try {
		await visit(async (client) => {
			expect((await client.request("onboarding.get", {})).state.done).toBe(false);
			await client.request("users.rename", { userId: "owner", name: "Demo" });
		});
		await visit(async (client) => {
			expect((await client.request("onboarding.get", {})).state.done).toBe(false);
			await client.request("onboarding.update", { done: true });
		});
		await visit(async (client) => {
			expect((await client.request("onboarding.get", {})).state.done).toBe(true);
		});
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
}, 20000);
