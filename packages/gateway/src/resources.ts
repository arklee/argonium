/** Session-scoped Pi extensions. Only metadata is shared on disk; connections, choices and tool lists are not. */
import { createHash } from "node:crypto";
import { existsSync, lstatSync } from "node:fs";
import { dirname, join } from "node:path";
import type { McpExposure, McpStatus, ProjectTrustInfo, SessionSkill } from "@argonium/shared";
import { defineExtension, defineTool, type Registry, section, type ToolRegistration } from "@earendil-works/pi-durable";
import { bool, num, obj, opt, str } from "@earendil-works/pi-schema";
import type { SessionRecord } from "./engine.ts";
import { canonical, within } from "./exec/policy.ts";
import { catalogTtlMs, McpClientPool, type McpTool } from "./mcp-client.ts";
import { McpConfig, type McpEntry } from "./mcp-config.ts";
import { type Candidate, searchMcp } from "./mcp-search.ts";
import { RequestError } from "./server.ts";
import type { SettingsStore } from "./settings.ts";
import { SkillCatalog } from "./skills.ts";
import { scriptModeWraps } from "./tool-prompt.ts";

export type ServerChoice = { enabled?: boolean; exposure?: McpExposure };
type Server = McpEntry & { tools?: McpTool[]; error?: string; loading?: boolean; checked?: number };
type Catalog = { servers: Server[]; projectTrust: ProjectTrustInfo; skills: SessionSkill[]; mcp: McpStatus };
export const resourceExtension = (id: string) => `argonium-mcp-${id}`;
export const isMcp = (name: string) => name === "tool_search" || name.startsWith("mcp__");
const visible = (server: Server) => server.enabled && server.exposure !== "hidden";
const invalid = (message: string) => new RequestError("bad_request", message);

// Keep provider names portable and bind remembered tool approvals to the actual endpoint, not just a display name.
function toolName(server: Server, original: string) {
	const suffix = createHash("sha256").update(server.key).update(original).digest("hex").slice(0, 12);
	const name = `mcp__${server.name.slice(0, 18)}__${original}`.replace(/[^\w-]/g, "_");
	return `${name.slice(0, 51)}_${suffix}`;
}

export class Resources {
	readonly config: McpConfig;
	readonly skills: SkillCatalog;
	private readonly pool: McpClientPool;
	private readonly catalogs = new Map<string, Catalog>();
	onChange?: (id: string) => void;

	constructor(
		private readonly home: string,
		private readonly settings: SettingsStore,
		private readonly registry: Registry,
		private readonly record: (id: string) => SessionRecord | undefined,
		private readonly writable: (id: string) => boolean,
	) {
		this.config = new McpConfig(home);
		this.skills = new SkillCatalog(home);
		this.pool = new McpClientPool(
			home,
			(id) => this.publish(id),
			(id, key) => {
				const server = this.catalogs.get(id)?.servers.find((s) => s.key === key);
				if (server && !server.loading && visible(server))
					void this.discover(id, server).catch(() => {
						if (this.catalogs.has(id)) this.sync(id);
					});
			},
		);
	}

	trust(cwd: string, fingerprint = this.config.projectFingerprint(cwd)): ProjectTrustInfo {
		const decision = this.settings.resourceTrust(cwd, fingerprint);
		if (decision !== undefined) return { status: decision ? "trusted" : "untrusted" };
		const needed =
			fingerprint || [".argonium", ".agents", ".claude"].some((dir) => existsSync(join(cwd, dir, "skills")));
		return { status: needed ? "undecided" : "not_required" };
	}

	private entries(record: SessionRecord) {
		const fingerprint = record.folderless ? "" : this.config.projectFingerprint(record.cwd);
		const projectTrust: ProjectTrustInfo = record.folderless
			? { status: "not_required" }
			: this.trust(record.cwd, fingerprint);
		const trusted = projectTrust.status === "trusted";
		const { entries, errors } = this.config.effective(record.cwd, trusted, fingerprint);
		for (const entry of entries) {
			const choice = record.mcpChoices?.[entry.key];
			entry.enabled = choice?.enabled ?? entry.enabled;
			entry.exposure = choice?.exposure ?? entry.exposure;
			if (entry.exposure === "codemode") entry.exposure = "deferred";
		}
		return { entries, projectTrust, trusted, errors };
	}

	/** Capture defaults once; the header controls a session, settings control new sessions. */
	defaults(record: SessionRecord) {
		const defaults = record.folderless ? undefined : this.settings.mcpDefaults(record.cwd);
		return Object.fromEntries(
			this.entries(record).entries.map((s) => [
				s.key,
				{ enabled: defaults && Object.hasOwn(defaults, s.name) ? defaults[s.name]! : s.enabled },
			]),
		);
	}

	has(id: string) {
		return this.catalogs.has(id);
	}

	state(id: string) {
		const { projectTrust, skills, mcp } = this.catalogs.get(id) ?? this.sync(id);
		return { projectTrust, skills, mcp };
	}

	/** Re-read policy at the point of use, including after an approval, a cache hit or a script call. */
	private check(id: string, servers: Server[], conversationId?: unknown) {
		const record = this.record(id);
		if (
			!record ||
			record.deleted ||
			record.parent ||
			!this.writable(id) ||
			(conversationId !== undefined && String(record.conversationId) !== String(conversationId))
		)
			throw new Error("MCP requires a writable main session outside Plan Mode.");
		const allowed = new Set(
			this.entries(record)
				.entries.filter(visible)
				.map((s) => s.key),
		);
		if (servers.some((s) => !allowed.has(s.key)))
			throw new Error("MCP server no longer available. Check project trust, mode and server settings.");
		return record.cwd;
	}

	// A skill may live under the otherwise protected gateway home. Never extend this exception to shell or writes.
	canReadSkill(id: string, path: string) {
		const root = join(canonical(this.home), "skills");
		if (!within(path, root) || canonical(path) !== path) return false;
		const stat = lstatSync(path, { throwIfNoEntry: false });
		return (
			stat?.isFile() &&
			stat.nlink === 1 &&
			this.catalogs.get(id)?.skills.some((s) => s.enabled && within(path, dirname(s.path)) && within(s.path, root))
		);
	}

	sync(id: string): Catalog {
		const record = this.record(id);
		if (!record || record.deleted || record.parent) throw invalid("Not a main session.");
		const { entries, projectTrust, trusted, errors } = this.entries(record);
		const previous = this.catalogs.get(id);
		const old = new Map(previous?.servers.map((s) => [s.key, s]));
		let changed = previous?.servers.length !== entries.length;
		const servers = entries.map((entry): Server => {
			const known = old.get(entry.key);
			if (known) {
				if (known.exposure !== entry.exposure || known.enabled !== entry.enabled) changed = true;
				return Object.assign(known, entry);
			}
			changed = true;
			return { ...entry, ...this.pool.cached(entry.key) };
		});
		const catalog = {
			servers,
			projectTrust,
			skills: this.skills.list(record.cwd, trusted, record.skillChoices),
			mcp: { configErrors: errors, overridden: [], servers: [] },
		};
		this.catalogs.set(id, catalog);
		for (const old of previous?.servers ?? []) {
			if (!servers.includes(old) || !visible(old) || !this.writable(id)) void this.pool.close(id, old.key);
		}
		const installed = !!this.registry.snapshot().extension(resourceExtension(id));
		if (changed || installed !== (this.writable(id) && servers.some(visible))) this.install(id, servers);
		this.publish(id);
		return catalog;
	}

	private publish(id: string) {
		const catalog = this.catalogs.get(id);
		if (!catalog) return;
		catalog.mcp = {
			...catalog.mcp,
			servers: catalog.servers.map((s) => ({
				name: s.name,
				source: s.source,
				scope: s.scope,
				enabled: s.enabled,
				exposure: s.exposure,
				transport: s.form.transport === "http" ? new URL(s.form.url).origin : s.form.command,
				state: !s.enabled
					? "disabled"
					: s.loading
						? "connecting"
						: s.error
							? "failed"
							: this.pool.connected(id, s.key)
								? "connected"
								: "disconnected",
				error: s.error,
				oauth: false,
				hasResources: false,
				tools: s.tools?.map(({ name, description }) => ({ name, description: description?.slice(0, 500) })) ?? [],
			})),
		};
		this.onChange?.(id);
	}

	private async discover(id: string, server: Server) {
		const cwd = this.check(id, [server]);
		server.loading = true;
		server.error = undefined;
		this.publish(id);
		try {
			const tools = await this.pool.discover(id, server.key, cwd, server.form);
			this.check(id, [server]);
			server.tools = tools;
			server.checked = Date.now();
		} catch (error) {
			server.error = error instanceof Error ? error.message : "MCP discovery failed.";
		} finally {
			server.loading = false;
			const catalog = this.catalogs.get(id);
			if (catalog?.servers.includes(server)) this.install(id, catalog.servers);
			this.publish(id);
		}
	}

	async reconnect(id: string, name: string) {
		const server = this.sync(id).servers.find((s) => s.name === name);
		if (!server || !visible(server) || !this.writable(id)) throw invalid("MCP server unavailable.");
		await this.pool.close(id, server.key);
		await this.discover(id, server);
		return { error: server.error };
	}

	/** Opening a transcript (including recovery on startup) must never launch a process. */
	async prepare(id: string) {
		const { servers } = this.sync(id);
		if (!this.writable(id)) return;
		const cold = servers.filter((s) => visible(s) && s.exposure === "direct" && this.needsRefresh(s));
		for (let i = 0; i < cold.length; i += 3) await Promise.all(cold.slice(i, i + 3).map((s) => this.discover(id, s)));
	}

	private needsRefresh(s: Server) {
		return !s.tools || !!s.error || Date.now() - (s.checked ?? 0) > catalogTtlMs;
	}

	private install(id: string, servers: Server[]) {
		const name = resourceExtension(id);
		const active = this.writable(id) ? servers.filter(visible) : [];
		if (!active.length) {
			const extension = this.registry.snapshot().extension(name);
			if (extension) this.registry.uninstall(extension);
			return;
		}
		const tools: ToolRegistration[] = [];
		for (const server of active) {
			const deferred = server.exposure === "deferred";
			for (const tool of server.tools ?? []) {
				const name = toolName(server, tool.name);
				const description = (tool.description || tool.name).slice(0, 4096);
				tools.push(
					defineTool({
						name,
						description,
						parameters: tool.inputSchema,
						deferred: deferred || undefined,
						execute: async (args, api, ctx) => {
							const cwd = this.check(id, [server], api.conversationId);
							if (!server.tools?.some((t) => t.name === tool.name))
								throw new Error("MCP tool no longer available. Search again.");
							const text = await this.pool.call(
								id,
								server.key,
								cwd,
								server.form,
								tool.name,
								args as Record<string, unknown>,
								ctx.abortSignal,
							);
							return { output: [{ type: "text", text }] };
						},
					}),
				);
			}
		}
		const dynamic = active.filter((s) => s.exposure === "deferred");
		if (dynamic.length)
			tools.push(
				defineTool({
					name: "tool_search",
					callers: ["model"],
					description:
						"Find MCP tools by English keywords or exact name. Prefer specifying server. Omit query to browse names, then search a full name to load it. Use offset for more results. If a tool is missing, retry with server and refresh=true. Loaded tools are callable next turn.",
					parameters: obj({
						query: opt(str()),
						server: opt(str()),
						offset: opt(num()),
						limit: opt(num()),
						refresh: opt(bool()),
					}),
					execute: async (args, api) => {
						const target = args.server?.trim();
						const selected = dynamic.filter((s) => !target || s.name === target);
						if (args.refresh && !target) throw new Error("Specify one MCP server to refresh.");
						const cold = selected.filter((s) => args.refresh || this.needsRefresh(s));
						const targets =
							cold.length <= 3
								? cold
								: cold.filter((s) => args.query?.toLowerCase().includes(s.name.toLowerCase())).slice(0, 3);
						await Promise.all(targets.map((s) => this.discover(id, s)));
						this.check(id, selected, api.conversationId);
						const pending = selected.filter((s) => !s.tools || s.error);
						const hints = pending.map((s) => `${s.name}: ${s.error ?? "not indexed; specify server to discover"}`);
						if (!selected.length) hints.push(`Choose server: ${dynamic.map((s) => s.name).join(", ")}`);
						const result = searchMcp(this.candidates(id), args);
						const text = [result.text, ...hints].join("\n");
						return { output: [{ type: "text", text }], control: { addTools: result.loaded } };
					},
				}),
			);
		this.registry.install(
			defineExtension({
				name,
				tools,
				wraps: scriptModeWraps(tools, () => this.settings.argon.codemode === "only"),
				sections: [
					section("mcp-servers", () => {
						const lines = active
							.filter((s) => s.exposure === "deferred" || s.error)
							.map((s) => {
								const sample = s.tools
									?.slice(0, 3)
									.map((t) => t.name)
									.join(", ");
								const hint = s.error || s.description || sample || "MCP; browse with tool_search";
								return `${s.name}: ${hint.replace(/\s+/g, " ").slice(0, 140)}`;
							});
						return lines.length ? lines.join("\n") : undefined;
					}),
				],
			}),
		);
	}

	private candidates(id: string): Candidate[] {
		return (this.catalogs.get(id)?.servers ?? [])
			.filter((s) => visible(s) && s.exposure === "deferred")
			.flatMap((s) =>
				(s.tools ?? []).map((t) => ({
					name: toolName(s, t.name),
					original: t.name,
					server: s.name,
					description: (t.description || t.name).slice(0, 4096),
					inputSchema: t.inputSchema,
				})),
			);
	}

	async close(id?: string) {
		if (id) {
			this.catalogs.delete(id);
			this.install(id, []);
		} else this.catalogs.clear();
		await this.pool.close(id);
	}
}
