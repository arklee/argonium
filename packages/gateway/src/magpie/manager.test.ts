import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PluginManager } from "./manager.ts";

const name = "@magpie-community/opencode-cursor-auth";
const spec = `${name}@1.0.0`;
const tui = "@magpie-community/opencode-agy-tui-auth";
const blocked = ["antigravity", "agy-cli"].map((id) => `@magpie-community/opencode-${id}-auth`);
let state: string;
let file: string;
let root: string;

const fetcher = vi.fn(async (url: string) => {
	expect(url).toBe(`https://registry.npmjs.org/${encodeURIComponent(name)}`);
	return Response.json({
		name,
		"dist-tags": { latest: "1.1.0" },
		versions: { "1.0.0": {}, "1.1.0": { license: "MIT" } },
		readme: "Usage",
	});
});
const runner = vi.fn(async (bin: string, args: string[], { cwd }: { cwd: string }) => {
	expect(bin).toBe("test-bun");
	expect(args).toEqual(expect.arrayContaining(["add", "--ignore-scripts", "--exact"]));
	expect((await stat(cwd)).mode & 0o777).toBe(0o700);
	const target = join(cwd, "node_modules", name);
	await mkdir(target, { recursive: true });
	await writeFile(join(target, "package.json"), JSON.stringify({ name, version: args.at(-1)?.split("@").at(-1) }));
});
let manager: PluginManager;
beforeEach(async () => {
	state = await mkdtemp(join(process.cwd(), ".magpie-test-"));
	file = join(state, "config.json");
	root = join(state, "managed-plugins");
	manager = new PluginManager(state, "test-bun", { fetcher, runner });
	vi.clearAllMocks();
});
afterEach(async () => {
	await rm(state, { recursive: true, force: true });
});

it("initializes privately, preserves manual fields and defers deletion until cleanup", async () => {
	expect(() => new PluginManager(".", "bun")).toThrow(/absolute/);
	expect(await Promise.all([manager.load(), manager.load()])).toEqual([{ plugins: [] }, { plugins: [] }]);
	expect((await stat(file)).mode & 0o777).toBe(0o600);
	const manual = { spec: "manual", target: state, custom: true };
	const config = { plugins: [manual], opencode: { model: "a" }, custom: 42 };
	await writeFile(file, JSON.stringify(config));
	await manager.mutate("install", "cursor@1.0.0");
	expect(await manager.list()).toEqual([
		{ spec: "manual", managed: false },
		{ spec, managed: true },
	]);
	expect((await manager.checkUpdates()).updates).toEqual([
		{ spec, name, currentVersion: "1.0.0", latestVersion: "1.1.0", hasUpdate: true },
	]);
	await manager.mutate("install", name);
	expect(await readdir(root)).toHaveLength(2);
	await manager.cleanup();
	expect(await readdir(root)).toHaveLength(1);
	expect((await manager.list())[1]?.spec).toBe(`${name}@1.1.0`);
	await manager.mutate("remove", name);
	expect(await readdir(root)).toHaveLength(1);
	await manager.cleanup();
	expect(await readdir(root)).toEqual([]);
	expect(await manager.load()).toMatchObject(config);
});

it("rejects unsafe specs, manual replacements and a busy lock before npm", async () => {
	for (const input of [...blocked, "evil", `${name}@latest`, `${name}@1.0.0-..`, `${name}@^1`, `${name}/..`]) {
		await expect(manager.mutate("install", input)).rejects.toThrow();
	}
	await writeFile(file, JSON.stringify({ plugins: [{ spec, target: state }] }));
	await expect(manager.mutate("install", name)).rejects.toThrow(/manual/);
	await expect(manager.mutate("remove", name)).rejects.toThrow(/manual/);
	await mkdir(join(state, "plugins.lock"));
	await expect(manager.mutate("install", name)).rejects.toThrow(/running/);
	expect(fetcher).not.toHaveBeenCalled();
	expect(runner).not.toHaveBeenCalled();
});

it("rolls back failed installs and concurrent edits", async () => {
	runner.mockImplementationOnce(async () => {
		throw new Error("failed");
	});
	await expect(manager.mutate("install", spec)).rejects.toThrow("failed");
	fetcher.mockImplementationOnce(async () => {
		await writeFile(file, '{"plugins":[],"changed":true}');
		return Response.json({ versions: { "1.0.0": {} } });
	});
	await expect(manager.mutate("install", spec)).rejects.toThrow(/changed/);
	expect(await readFile(file, "utf8")).toContain("changed");
	expect(await readdir(root)).toEqual([]);
});

it("keeps withdrawn installations removable without registry requests", async () => {
	const plugins = blocked.map((pkg, i) => ({
		spec: `${pkg}@1.0.0`,
		target: join(root, `pkg-${i}`, "node_modules", pkg),
		magpieManaged: true,
	}));
	await writeFile(file, JSON.stringify({ plugins }));
	expect((await manager.checkUpdates()).updates.every((u) => !u.hasUpdate)).toBe(true);
	for (const plugin of plugins) await manager.mutate("remove", plugin.spec);
	await manager.cleanup();
	expect(await manager.list()).toEqual([]);
	expect(fetcher).not.toHaveBeenCalled();
});

it("merges npm-only hits and keeps agy-tui discoverable without GitHub", async () => {
	const pkg = { name: "@magpie-community/opencode-extra-auth", version: "2.0.0", description: "Extra" };
	const market = new PluginManager(state, "test-bun", {
		fetcher: async (url) =>
			url.includes("registry.json")
				? new Response(null, { status: 503 })
				: Response.json({ objects: [{ package: pkg }] }),
	});
	expect(await market.search("extra")).toMatchObject([pkg]);
	expect(await market.search("antigravity")).toMatchObject([{ name: tui }]);
	expect(await market.search("智谱")).toMatchObject([{ displayName: "ZCode" }]);
	expect(await market.search("middleware")).toEqual([]);
});

it("does not clean referenced, unmarked or linked directories", async () => {
	await manager.mutate("install", spec);
	const [id] = await readdir(root);
	await mkdir(join(root, "pkg-other"));
	await symlink(state, join(root, "pkg-link"), "dir");
	const pendingPluginDeletes = [id, "pkg-other", "pkg-link", ".."].map((id) => ({ id, spec }));
	await writeFile(file, JSON.stringify({ ...(await manager.load()), pendingPluginDeletes }));
	await manager.cleanup();
	expect(await readdir(root)).toHaveLength(3);
	expect((await manager.load()).pendingPluginDeletes).toEqual(pendingPluginDeletes);
});

it("ranks the catalog by weekly downloads and keeps both styles of icon", async () => {
	const prefix = "@magpie-community/opencode-";
	const catalog = {
		plugins: [
			{ package: `${prefix}alpha-probe-auth`, name: "Alpha", icon: "cursor" },
			{ package: `${prefix}beta-probe-auth`, name: "Beta", icon: "https://cdn.example/beta.png" },
			{ package: `${prefix}gamma-probe-auth`, name: "Gamma", icon: "data:image/png;base64,AAAA" },
		],
	};
	const search = async (url: string) =>
		url.includes("registry.json")
			? Response.json(catalog)
			: Response.json({
					objects: [
						{ package: { name: `${prefix}alpha-probe-auth`, version: "1.0.0" }, downloads: { weekly: 10 } },
						{ package: { name: `${prefix}beta-probe-auth`, version: "1.0.0" }, downloads: { weekly: 900 } },
						{ package: { name: `${prefix}gamma-probe-auth`, version: "1.0.0" }, downloads: { weekly: 50 } },
						{ package: { name: `${prefix}delta-probe-auth`, version: "1.0.0" }, downloads: { weekly: 500 } },
					],
				});
	const market = new PluginManager(state, "test-bun", { fetcher: search });
	const results = await market.search("probe");
	expect(results.map((p) => p.name)).toEqual([
		`${prefix}beta-probe-auth`,
		`${prefix}delta-probe-auth`,
		`${prefix}gamma-probe-auth`,
		`${prefix}alpha-probe-auth`,
	]);
	expect(results.find((p) => p.name.includes("beta"))?.iconUrl).toBe("https://cdn.example/beta.png");
	expect(results.find((p) => p.name.includes("gamma"))?.iconUrl).toBe("data:image/png;base64,AAAA");
	expect(results.find((p) => p.name.includes("alpha"))).toMatchObject({ icon: "cursor" });
	expect(results.find((p) => p.name.includes("beta"))?.icon).toBeUndefined();
	expect(results.find((p) => p.name.includes("delta"))?.iconUrl).toBeUndefined();
});

it("shares catalog requests, filters unsupported hits and fetches details on demand", async () => {
	const names = [name, tui, ...blocked, "@other/opencode-fake-auth"];
	const search = vi.fn(async (url: string) => {
		if (url.includes("registry.json")) {
			return Response.json({ plugins: names.map((pkg) => ({ package: pkg, summary: { zh: "订阅" } })) });
		}
		if (url.includes("/search?")) {
			return Response.json({ objects: names.map((name) => ({ package: { name, version: "1.1.0" } })) });
		}
		return fetcher(url);
	});
	const market = new PluginManager(state, "test-bun", { fetcher: search });
	const [all, matches] = await Promise.all([market.search("订阅"), market.search("agy")]);
	expect(all.map((p) => p.name)).toEqual([tui, name]);
	expect(matches).toMatchObject([{ name: tui, version: "1.1.0" }]);
	expect(search).toHaveBeenCalledTimes(2);
	expect(await market.detail(name)).toMatchObject({ name, summaryZh: "订阅", license: "MIT", readme: "Usage" });
	expect(search).toHaveBeenCalledTimes(3);
});

it("keeps fresh incomplete locks and never expires a live process by age", async () => {
	const lock = join(state, "plugins.lock");
	const owner = join(lock, "owner.json");
	const old = new Date(Date.now() - 300_000);
	await mkdir(lock);
	await writeFile(owner, '{"pid":');
	await expect(manager.mutate("install", name)).rejects.toThrow(/running/);
	await writeFile(owner, JSON.stringify({ pid: process.pid, at: old.getTime() }));
	await utimes(lock, old, old);
	await expect(manager.mutate("install", name)).rejects.toThrow(/running/);
	expect(fetcher).not.toHaveBeenCalled();
	await writeFile(owner, "");
	await utimes(lock, old, old);
	await manager.mutate("install", name);
	expect(runner).toHaveBeenCalledTimes(1);
});

it("allows only one contender to recover a dead owner's lock and holds it during installation", async () => {
	const lock = join(state, "plugins.lock");
	await mkdir(lock);
	await writeFile(join(lock, "owner-stale.json"), JSON.stringify({ pid: 99999999 }));
	await writeFile(join(lock, "config-stale.json"), "partial");
	let finish!: () => void;
	const pending = new Promise<void>((resolve) => {
		finish = resolve;
	});
	const install = runner.getMockImplementation()!;
	runner.mockImplementationOnce(async (...args) => {
		await pending;
		return install(...args);
	});
	const other = new PluginManager(state, "test-bun", { fetcher, runner });
	const attempts = [manager, other].map((m) => m.mutate("install", name));
	try {
		await expect(Promise.race(attempts)).rejects.toThrow(/running/);
		await vi.waitFor(() => expect(runner).toHaveBeenCalledTimes(1));
		await expect(other.mutate("remove", name)).rejects.toThrow(/running/);
	} finally {
		finish();
		await Promise.allSettled(attempts);
	}
	expect(await manager.list()).toEqual([{ spec: `${name}@1.1.0`, managed: true }]);
	expect(await readdir(state)).not.toContain("plugins.lock");
});
