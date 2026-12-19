import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PluginsStatus, ProviderAccountUsage, ProviderCheckinResult, ProviderInfo } from "@argonium/shared";
import type { Provider } from "@earendil-works/pi-ai";
import type { PluginLogin } from "../auth.ts";
import { Bridge } from "./bridge.ts";
import { PluginManager } from "./manager.ts";
import { pluginProvider, providerId, type Row, signIn } from "./provider.ts";

interface Account {
	row: Row;
	key: string;
	provider: Provider;
	info: ProviderInfo;
}

// As in magpie's provider/asked_only.go: never ask these vendors for models in a background listing.
const askedOnly = ["agy-cli", "agy-tui", "antigravity"];
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Gateway-wide, disabled until the owner opts in. Never implicitly run the user's Pi extensions. */
export class Magpie {
	private readonly prefs: string;
	private readonly state: string;
	readonly manager: PluginManager;
	private enabled = false;
	private labels: Record<string, string> = {};
	private bridge?: Bridge;
	private errors: string[] = [];
	private serial = Promise.resolve();
	private closed = false;
	readonly accounts = new Map<string, Account>();

	constructor(
		home: string,
		private readonly reserved: (id: string) => boolean,
		private readonly refresh: () => Promise<void>,
	) {
		this.prefs = join(home, "magpie.json");
		this.state = resolve(home, "magpie");
		this.manager = new PluginManager(this.state, process.execPath);
		try {
			const prefs = JSON.parse(readFileSync(this.prefs, "utf8"));
			this.enabled = prefs.enabled === true;
			this.labels = prefs.labels ?? {};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.errors.push("Invalid magpie.json");
		}
	}

	get status(): PluginsStatus {
		return { enabled: this.enabled, bunVersion: process.versions.bun! };
	}

	private save(enabled: boolean, labels = this.labels) {
		const tmp = `${this.prefs}.${randomUUID()}`;
		writeFileSync(tmp, JSON.stringify({ enabled, labels }, null, "\t"), { mode: 0o600, flag: "wx" });
		renameSync(tmp, this.prefs);
		this.enabled = enabled;
		this.labels = labels;
	}

	// Only one mutation/reload at a time. Interactive prompts never hold the queue.
	private run<T>(task: () => Promise<T>) {
		const result = this.serial.then(() => {
			if (this.closed) throw new Error("Magpie is shutting down");
			return task();
		});
		this.serial = result.then(
			() => undefined,
			() => undefined,
		);
		return result;
	}

	async list() {
		const errors = [...this.errors];
		for (const { row, key, info } of this.accounts.values()) {
			const failure = row.accounts.find((a) => a.key === key)?.listError;
			if (failure) errors.push(`${info.id}: ${failure}`);
		}
		const plugins = this.enabled
			? await this.manager.list().catch((error) => {
					const message = messageOf(error);
					if (!errors.includes(message)) errors.push(message);
					return [];
				})
			: [];
		return { status: this.status, available: true, errors, plugins };
	}

	setEnabled(enabled: boolean) {
		return this.run(async () => {
			this.save(enabled);
			await this.restart();
			await this.refresh();
			return this.status;
		});
	}

	change(action: "install" | "remove", spec: string) {
		return this.run(async () => {
			if (!this.enabled) throw new Error("Enable Magpie plugins first");
			await this.manager.mutate(action, spec);
			await this.restart();
			await this.refresh();
			// The configuration is committed even if a plugin failed to load. plugins.list
			// reports those errors separately, not as a successful install's toast.
			return { message: "" };
		});
	}

	private async stop() {
		const old = this.bridge;
		this.bridge = undefined;
		this.accounts.clear();
		await old?.close();
	}

	async close() {
		this.closed = true;
		await this.serial;
		await this.stop();
	}

	async restart() {
		await this.stop();
		this.errors = [];
		if (!this.enabled || this.closed) return;
		try {
			await this.manager.cleanup();
			const { plugins, opencode } = await this.manager.load();
			if (!plugins.length || this.closed) return;
			const bridge = new Bridge(this.state, (error) => {
				if (bridge !== this.bridge) return;
				this.errors.push(error.message);
				this.accounts.clear();
				this.bridge = undefined;
				void this.refresh().catch(() => undefined);
			});
			this.bridge = bridge;
			// Desktop waits 20s for the gateway. A faulty plugin must not prevent it starting.
			const signal = AbortSignal.timeout(12_000);
			const init = await bridge.call<{ plugins: { spec: string; error?: string }[] }>(
				"init",
				{
					plugins,
					config: opencode,
					authPath: join(this.state, "plugin-auth.json"),
					directory: this.state,
					loadMillis: 5000,
					listMillis: 5000,
				},
				signal,
			);
			for (const p of init.plugins) if (p.error) this.errors.push(`${p.spec}: ${p.error}`);
			await this.sync(bridge, undefined, signal);
		} catch (error) {
			await this.stop();
			this.errors.push(messageOf(error));
		}
	}

	private async sync(bridge: Bridge, changed?: { id: string; login: boolean }, signal?: AbortSignal) {
		// Updating one account must not make every other plugin ask its vendor again.
		const refresh = changed?.login ? [changed.id] : [];
		const rows = await bridge.call<Row[]>(
			"providers",
			{
				local: askedOnly.filter((id) => !refresh.includes(id)),
				...(changed ? { only: [], ask: [changed.id], refresh } : {}),
			},
			signal,
		);
		if (bridge !== this.bridge) throw new Error("Magpie host changed");
		if (changed) {
			for (const [id, account] of this.accounts) if (account.row.id === changed.id) this.accounts.delete(id);
		} else this.accounts.clear();
		for (const row of rows) {
			if (changed && changed.id !== row.id) continue;
			if (!/^[a-zA-Z0-9._-]+$/.test(row.id)) continue;
			const keys = [
				row.id,
				...row.accounts
					.map((a) => a.key)
					.filter((k) => k.startsWith(`${row.id}#`) && /^[a-z0-9]{1,16}$/.test(k.slice(row.id.length + 1))),
			];
			for (const key of keys) {
				const id = providerId(key);
				if (this.reserved(id)) {
					this.errors.push(`Provider id already in use: ${id}`);
					continue;
				}
				this.register(bridge, row, key);
			}
		}
	}

	private register(bridge: Bridge, row: Row, key: string) {
		const id = providerId(key);
		const own = row.accounts.find((a) => a.key === key);
		const extra = key !== row.id;
		const name = row.name || row.id;
		const suffix = this.labels[id] || (extra ? key.slice(row.id.length + 1) : "");
		const provider = pluginProvider(bridge, row, key, suffix ? `${name} · ${suffix}` : name);
		const info: ProviderInfo = {
			id,
			name,
			origin: "plugin",
			icon: row.icon || undefined,
			auth: { configured: !!own },
			stored: own ? "api_key" : undefined,
			methods: row.methods.length ? [{ type: "api_key", name: "Magpie" }] : [],
			modelCount: own ? provider.getModels().length : 0,
			accountLabel: this.labels[id] || own?.accountId || (extra ? key.slice(row.id.length + 1) : undefined),
			accountFeatures: { usage: row.usage, checkin: row.checkin },
			baseProvider: extra ? providerId(row.id) : undefined,
			multiAccount: !extra && !row.single && row.methods.length > 0,
		};
		this.accounts.set(id, { key, row, provider, info });
	}

	private account(id: string) {
		const account = this.accounts.get(id);
		if (!account || !this.bridge) throw new Error(`No such plugin account: ${id}`);
		return { ...account, bridge: this.bridge };
	}

	login(id: string, add?: { label?: string }): PluginLogin & { providerId: string } {
		const { row, key, bridge, info } = this.account(id);
		if (!row.methods.length || (add && !info.multiAccount)) throw new Error("Unsupported plugin sign-in");
		const target = add ? `${row.id}#${randomBytes(6).toString("hex")}` : key;
		const label = add?.label?.trim();
		return {
			providerId: providerId(target),
			name: info.name,
			signal: bridge.signal,
			run: async (interaction) => {
				const result = await signIn(bridge, row, target, interaction);
				await this.run(async () => {
					if (this.bridge !== bridge) throw new Error("Magpie host changed during sign-in");
					// Magpie may have recognized a duplicate and renewed an existing account instead.
					if (label && result.account === target)
						this.save(this.enabled, { ...this.labels, [providerId(target)]: label });
					await this.sync(bridge, { id: result.provider, login: true });
				});
			},
		};
	}

	rename(id: string, label: string) {
		return this.run(async () => {
			const { key, row, bridge } = this.account(id);
			const next = { ...this.labels };
			const trimmed = label.trim();
			if (trimmed) next[id] = trimmed;
			else delete next[id];
			this.save(this.enabled, next);
			this.register(bridge, row, key);
			await this.refresh();
		});
	}

	signOut(id: string, extraOnly = false) {
		return this.run(async () => {
			const { key, row, info, bridge } = this.account(id);
			if (extraOnly && !info.baseProvider) throw new Error("Use sign out for a base account");
			await bridge.call("signOut", { provider: row.id, account: key });
			this.accounts.delete(id);
			try {
				if (this.labels[id]) {
					const { [id]: _removed, ...labels } = this.labels;
					this.save(this.enabled, labels);
				}
				await this.sync(bridge, { id: row.id, login: false });
			} finally {
				await this.refresh();
			}
		});
	}

	feature<F extends "usage" | "checkin">(id: string, feature: F) {
		const { key, row, info, bridge } = this.account(id);
		if (!info.auth.configured || !row[feature]) throw new Error(`Account does not support ${feature}`);
		return bridge.call<F extends "usage" ? ProviderAccountUsage : ProviderCheckinResult>(feature, {
			provider: row.id,
			account: key,
			asked: true,
		});
	}
}
