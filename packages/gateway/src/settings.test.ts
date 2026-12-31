import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { loadConfig } from "./config.ts";
import { clientSettings, openSettings, settingsChange } from "./settings.ts";

const homes: string[] = [];
function fixture() {
	const home = mkdtempSync(join(tmpdir(), "argonium-settings-"));
	homes.push(home);
	return { config: loadConfig({ ARGONIUM_HOME: home }), file: join(home, "settings.json") };
}
afterEach(() => {
	for (const home of homes.splice(0)) rmSync(home, { force: true, recursive: true });
});

it("omits retired settings and legacy credentials from reads without erasing unrelated data", () => {
	const { config, file } = fixture();
	writeFileSync(
		file,
		JSON.stringify({
			pi: { enabledModels: ["legacy"], retry: false },
			argon: {
				planMode: true,
				subagents: { maxConcurrent: 3, enableSkills: false },
				proxy: { mode: "manual", url: "http://user:secret@host" },
			},
		}),
	);
	const store = openSettings(config);
	const { pi, argon } = clientSettings(store, "owner", true);
	expect(pi.retry).toBe(false);
	expect(pi).not.toHaveProperty("enabledModels");
	expect(argon).not.toHaveProperty("planMode");
	expect(argon.subagents).toEqual({ maxConcurrent: 3 });
	expect(argon.proxy).toEqual({ mode: "manual" });
	expect(clientSettings(store, "other", false).argon).not.toHaveProperty("proxy");
	expect(settingsChange.safeParse({ pi, argon: { subagents: argon.subagents } }).success).toBe(true);
	store.update({ pi: { retry: true } });
	expect(JSON.parse(readFileSync(file, "utf8")).pi).toEqual({ enabledModels: ["legacy"], retry: true });
});

it("keeps the previous live proxy, settings and prompt revision on a failed write", () => {
	const { config, file } = fixture();
	const store = openSettings(config);
	const proxy = { mode: "manual", url: "http://localhost:9988" } as const;
	store.update({ argon: { proxy } });
	const initial = store.prompt;
	mkdirSync(`${file}.${process.pid}.tmp`);
	expect(() => store.update({ argon: { proxy: { mode: "direct" } }, pi: { retry: false } })).toThrow();
	expect(() => store.savePrompt(initial.revision, { rules: [] })).toThrow();
	expect(store.argon.proxy).toEqual(proxy);
	expect(store.pi.retry).toBe(true);
	expect(store.prompt).toEqual(initial);
	expect(openSettings(config).argon.proxy).toEqual(proxy);
});

it("reconciles orphaned model defaults after an interrupted member removal", () => {
	const { config } = fixture();
	const store = openSettings(config);
	store.saveDefaults("owner", { defaultModel: { provider: "kept", id: "m" } });
	store.saveDefaults("removed", { defaultModel: { provider: "unused", id: "m" } });
	openSettings(config).retainUsers((id) => id === "owner");
	const restored = openSettings(config);
	expect(restored.hasDefault("kept")).toBe(true);
	expect(restored.hasDefault("unused")).toBe(false);
});
