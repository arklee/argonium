import { execFile } from "node:child_process";
import {
	link,
	lstat,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { basename, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import type { PluginInfo } from "@argonium/shared";
import { pluginEnvironment } from "./bridge.ts";
import { type Fetcher, Market, parse } from "./market.ts";

type Plugin = { spec: string; target: string; magpieManaged?: boolean };
type Stage = { id: string; spec: string };
type Config = { plugins: Plugin[]; opencode?: Record<string, unknown>; pendingPluginDeletes?: Stage[] };
type Runner = (
	bin: string,
	args: string[],
	options: { cwd: string; timeout: number; env: NodeJS.ProcessEnv },
) => Promise<unknown>;
const privateFile = { flag: "wx", mode: 0o600 };
const stageId = /^pkg-[a-zA-Z0-9]+$/;
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

function decode(raw: string): Config {
	const config: Config = JSON.parse(raw);
	if (
		!Array.isArray(config?.plugins) ||
		config.plugins.some((p) => typeof p?.spec !== "string" || typeof p.target !== "string") ||
		(config.pendingPluginDeletes !== undefined && !Array.isArray(config.pendingPluginDeletes))
	) {
		throw new Error("Invalid Magpie plugin configuration");
	}
	return config;
}

export class PluginManager {
	private readonly file: string;
	private readonly root: string;
	private readonly lock: string;
	private readonly market: Market;
	private readonly run: Runner;

	constructor(
		private readonly state: string,
		private readonly bun: string,
		options: { fetcher?: Fetcher; runner?: Runner } = {},
	) {
		if (!isAbsolute(state)) throw new Error("Magpie state must be an absolute path");
		this.file = join(state, "config.json");
		this.root = join(state, "managed-plugins");
		this.lock = join(state, "plugins.lock");
		this.market = new Market(options.fetcher ?? fetch);
		this.run = options.runner ?? promisify(execFile);
	}

	async load(): Promise<Config> {
		try {
			return decode(await readFile(this.file, "utf8"));
		} catch (error) {
			if (!missing(error)) throw error;
		}
		await mkdir(this.state, { recursive: true, mode: 0o700 });
		// Publish a complete file without ever replacing a concurrent initial configuration.
		const tmp = await mkdtemp(join(this.state, ".init-"));
		try {
			const file = join(tmp, "config.json");
			await writeFile(file, '{"plugins":[]}\n', privateFile);
			await link(file, this.file).catch((error) => {
				if (error.code !== "EEXIST") throw error;
			});
		} finally {
			await rm(tmp, { recursive: true, force: true });
		}
		return decode(await readFile(this.file, "utf8"));
	}

	private stage(p: Plugin): Stage | undefined {
		if (p.magpieManaged !== true) return;
		try {
			const { name, pin } = parse(p.spec, true);
			const id = relative(this.root, p.target).split(sep)[0]!;
			if (pin && stageId.test(id) && p.target === join(this.root, id, "node_modules", name)) {
				return { id, spec: `${name}@${pin}` };
			}
		} catch {
			// Unsupported or hand-written entries remain read-only.
		}
	}

	async list(): Promise<PluginInfo[]> {
		return (await this.load()).plugins.map((p) => ({ spec: p.spec, managed: !!this.stage(p) }));
	}

	search(query: string) {
		return this.market.search(query);
	}

	detail(name: string) {
		return this.market.detail(name);
	}

	async checkUpdates() {
		return this.market.checkUpdates(await this.list());
	}

	private async safeRoot() {
		if (
			!(await lstat(this.root)).isDirectory() ||
			(await realpath(this.root)) !== join(await realpath(this.state), "managed-plugins")
		) {
			throw new Error("Unsafe managed-plugins directory");
		}
	}

	private async isStaleLock(owner: string, modified: number): Promise<boolean> {
		try {
			const pid = JSON.parse(await readFile(owner, "utf8"))?.pid;
			if (typeof pid === "number" && Number.isInteger(pid) && pid > 0) {
				try {
					process.kill(pid, 0);
					return false;
				} catch (error) {
					return (error as NodeJS.ErrnoException).code === "ESRCH";
				}
			}
		} catch (error) {
			if (!missing(error) && !(error instanceof SyntaxError)) return false;
		}
		// Only an orphan with no usable PID expires by age. A slow install can still have a live owner.
		return Date.now() - modified > 180_000;
	}

	// Never recursively remove plugins.lock: another contender may already have published its own generation.
	private async releaseLock(owner: string) {
		await rm(join(this.lock, owner.replace("owner", "config")), { force: true });
		await rm(join(this.lock, owner), { force: true });
		await rmdir(this.lock).catch((error: NodeJS.ErrnoException) => {
			if (!missing(error) && error.code !== "ENOTEMPTY") throw error;
		});
	}

	private async clearStaleLock(): Promise<boolean> {
		try {
			const stat = await lstat(this.lock);
			if (!stat.isDirectory()) return false;
			const files = await readdir(this.lock);
			const owner = files.find((name) => /^owner-[a-zA-Z0-9]+\.json$/.test(name)) ?? "owner.json";
			if (!(await this.isStaleLock(join(this.lock, owner), stat.mtimeMs))) return false;
			await this.releaseLock(owner);
			return true;
		} catch (error) {
			if (missing(error)) return true;
			throw error;
		}
	}

	private async acquireLock(cleanup: boolean) {
		const busy = () => {
			if (cleanup) return;
			throw new Error("Another Magpie operation is running; check plugins.lock");
		};
		if (!(await this.clearStaleLock())) return busy();
		// Publish a nonempty directory atomically; two contenders cannot rename over each other's owner file.
		const candidate = await mkdtemp(join(this.state, "owner-"));
		const owner = `${basename(candidate)}.json`;
		try {
			await writeFile(join(candidate, owner), JSON.stringify({ pid: process.pid }), privateFile);
			await rename(candidate, this.lock);
			return owner;
		} catch (error) {
			await rm(candidate, { recursive: true, force: true });
			if (["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) return busy();
			throw error;
		}
	}

	private async edit(change: (config: Config, tx: { stage?: string }) => Promise<boolean>, cleanup = false) {
		const initial = await this.load();
		if (cleanup && !initial.pendingPluginDeletes?.length) return;
		const owner = await this.acquireLock(cleanup);
		if (!owner) return;
		const tx: { stage?: string } = {};
		try {
			if (!(await lstat(this.file)).isFile()) throw new Error("Unsafe Magpie config file");
			const before = await readFile(this.file, "utf8");
			const config = decode(before);
			if (!(await change(config, tx))) return;
			const tmp = join(this.lock, owner.replace("owner", "config"));
			await writeFile(tmp, `${JSON.stringify(config, null, 2)}\n`, privateFile);
			if ((await readFile(this.file, "utf8")) !== before) throw new Error("Magpie configuration changed; retry");
			await rename(tmp, this.file);
		} catch (error) {
			if (tx.stage) await rm(tx.stage, { recursive: true, force: true });
			throw error;
		} finally {
			await this.releaseLock(owner);
		}
	}

	async mutate(action: "install" | "remove", spec: string): Promise<void> {
		if (action !== "install" && action !== "remove") throw new Error("Unknown plugin action");
		const { name, pin } = parse(spec, action === "remove");
		await this.edit(async (config, tx) => {
			const matches = config.plugins.filter((p) => p.spec === name || p.spec.startsWith(`${name}@`));
			for (const p of matches) {
				const entry = this.stage(p);
				if (!entry) throw new Error("Refusing to overwrite manual configuration");
				config.pendingPluginDeletes ??= [];
				config.pendingPluginDeletes.push(entry);
			}
			config.plugins = config.plugins.filter((p) => !matches.includes(p));
			if (action === "remove") return matches.length > 0;

			const version = await this.market.resolve(name, pin);
			const exact = `${name}@${version}`;
			await mkdir(this.root, { recursive: true, mode: 0o700 });
			await this.safeRoot();
			const stage = await mkdtemp(join(this.root, "pkg-"));
			tx.stage = stage;
			await writeFile(join(stage, "package.json"), '{"private":true}', privateFile);
			await this.run(
				this.bun,
				[
					"--no-env-file",
					"add",
					"--exact",
					"--ignore-scripts",
					"--linker=hoisted",
					"--no-progress",
					"--registry=https://registry.npmjs.org",
					exact,
				],
				{ cwd: stage, timeout: 120_000, env: pluginEnvironment() },
			);
			const target = join(stage, "node_modules", name);
			if ((await realpath(target)) !== join(await realpath(stage), "node_modules", name)) {
				throw new Error("Unsafe plugin target");
			}
			const installed = JSON.parse(await readFile(join(target, "package.json"), "utf8"));
			if (installed.name !== name || installed.version !== version)
				throw new Error("Installed package metadata mismatch");
			const marker = JSON.stringify({ id: basename(stage), spec: exact });
			await writeFile(join(stage, ".magpie-owned.json"), marker, privateFile);
			config.plugins.push({ spec: exact, target, magpieManaged: true });
			return true;
		});
	}

	// Called only once the old host is closed. Never accept a path from the deletion queue.
	async cleanup(): Promise<void> {
		await this.edit(async (config) => {
			const queue = config.pendingPluginDeletes;
			if (!queue?.length) return false;
			try {
				await this.safeRoot();
			} catch {
				return false; // A missing or replaced installation root must not block host startup.
			}
			const targets = config.plugins.map((p) => resolve(p.target));
			const resolved = await Promise.all(targets.map((target) => realpath(target).catch(() => target)));
			const remaining: Stage[] = [];
			for (const entry of queue) {
				try {
					if (typeof entry?.id !== "string" || !stageId.test(entry.id)) throw new Error("Invalid stage");
					const { name, pin } = parse(entry.spec, true);
					if (!pin) throw new Error("Unpinned stage");
					const dir = join(this.root, entry.id);
					const stat = await lstat(dir).catch((error) => {
						if (!missing(error)) throw error;
					});
					if (!stat) continue;
					if (!stat.isDirectory()) throw new Error("Unsafe stage");
					const canonical = await realpath(dir);
					if (
						targets.some((target) => target === dir || target.startsWith(dir + sep)) ||
						resolved.some((target) => target === canonical || target.startsWith(canonical + sep))
					) {
						throw new Error("Still referenced");
					}
					const file = join(dir, ".magpie-owned.json");
					const expected = JSON.stringify({ id: entry.id, spec: `${name}@${pin}` });
					if (!(await lstat(file)).isFile() || (await readFile(file, "utf8")) !== expected)
						throw new Error("Not owned");
					await rm(dir, { recursive: true, force: true });
				} catch {
					remaining.push(entry);
				}
			}
			config.pendingPluginDeletes = remaining;
			return remaining.length !== queue.length;
		}, true);
	}
}
