import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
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

it("refreshes shared settings without persisting temporary project trust or losing the engine update hook", () => {
	const { config, file } = fixture();
	openSettings(config).update({ pi: { retry: false } });
	expect(existsSync(`${file}.lock.sqlite`)).toBe(false);
	const open = (slot: number) => openSettings({ ...config, shard: { slot, count: 2, storage: config.home } });
	const a = open(0);
	const b = open(1);
	const update = b.update.bind(b);
	let called = 0;
	b.update = (change) => {
		called++;
		update(change);
	};
	a.setResourceTrust(config.home, "ephemeral", true, true);
	expect(b.resourceTrust(config.home, "ephemeral")).toBeUndefined();
	b.replaceTemporaryTrust!(a.temporaryTrust!());
	a.setMcpDefaults(config.home, { local: true });
	expect(b.mcpDefaults(config.home)).toEqual({ local: true });
	b.update({ argon: { codemode: true } });
	expect(a.argon.codemode).toBe(true);
	expect(called).toBe(1);
	expect(a.pi.retry).toBe(false);
	expect(b.resourceTrust(config.home, "ephemeral")).toBe(true);
	expect(readFileSync(file, "utf8")).not.toContain("ephemeral");
	expect(open(1).resourceTrust(config.home, "ephemeral")).toBeUndefined();
	a.setResourceTrust(config.home, "ephemeral", false, false);
	b.replaceTemporaryTrust!(a.temporaryTrust!());
	expect(b.resourceTrust(config.home, "ephemeral")).toBe(false);
});

it("releases a failed write without exposing the uncommitted grant or replacing a malformed file", () => {
	const { config, file } = fixture();
	const open = (slot: number) => openSettings({ ...config, shard: { slot, count: 2, storage: config.home } });
	const a = open(0);
	const b = open(1);
	const temporary = `${file}.${process.pid}.tmp`;
	mkdirSync(temporary);
	try {
		expect(() => a.changeRule({ tool: "bash" }, true)).toThrow();
		expect(a.argon.permissions.rules).toEqual([]);
	} finally {
		rmSync(temporary, { recursive: true });
	}
	b.changeRule({ tool: "read" }, true);
	expect(a.argon.permissions.rules).toEqual([{ tool: "read" }]);
	writeFileSync(file, "{");
	expect(() => a.update({ pi: { retry: false } })).toThrow();
	expect(readFileSync(file, "utf8")).toBe("{");
});

it("serializes independent processes changing grants, prompt revisions and user preferences", async () => {
	const { config } = fixture();
	const store = openSettings({ ...config, shard: { slot: 0, count: 3, storage: config.home } });
	const module = fileURLToPath(new URL("./settings.ts", import.meta.url));
	const results = await Promise.all(
		[1, 2].map(async (slot) => {
			const script = `
				import { openSettings } from ${JSON.stringify(module)};
				const home = process.cwd();
				const store = openSettings({ home, permission: "ask", shard: { slot: ${slot}, count: 3, storage: home } });
				const saved = store.savePrompt(0, { rules: [] });
				for (let i = 0; i < 20; i++) store.changeRule({ tool: "${slot}-" + i }, true);
				store.saveDefaults("user-${slot}", { defaultModel: { provider: "p${slot}", id: "m" } });
				console.log(saved ? "saved" : "conflict");
			`;
			const child = spawn(process.execPath, ["--no-env-file", "-e", script], {
				cwd: config.home,
				stdio: ["ignore", "pipe", "inherit"],
			});
			let output = "";
			child.stdout.on("data", (data) => {
				output += data;
			});
			const [code] = await once(child, "close");
			return code === 0 ? output.trim() : `exit ${code}`;
		}),
	);
	expect(results.sort()).toEqual(["conflict", "saved"]);
	expect(store.prompt.revision).toBe(1);
	expect(store.argon.permissions.rules).toHaveLength(40);
	expect(store.hasDefault("p1")).toBe(true);
	expect(store.hasDefault("p2")).toBe(true);
});
