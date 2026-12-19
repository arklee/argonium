import { t } from "@/i18n";
/**
 * Settings, provider accounts and plugins. Backend-wide state (not per session), fetched on demand
 * while the settings dialog is open; login flows are owned by the backend and pushed as events.
 */

import type {
	ArgonProjectSettings,
	ArgonSettings,
	AuthFlow,
	AuthType,
	ConnectionState,
	GlobalEvent,
	MethodResult,
	PiSettings,
	PluginDetail,
	PluginInfo,
	PluginMarketItem,
	PluginsStatus,
	PluginUpdateInfo,
	ProviderAccountUsage,
	ProviderCheckinResult,
	ProviderInfo,
	SearchToolsStatus,
	SubagentInfo,
	SubagentPresetInput,
} from "@argonium/shared";
import { toast } from "sonner";
import { create } from "zustand";
import { isPinnedPluginSpec, pluginSearchState, splitPluginSpec } from "@/lib/plugin-update";
import { getClient, useApp } from "@/stores/app";

const PLUGIN_CHANGE_TIMEOUT_MS = 10 * 60_000;
/** Opening settings re-checks plugin updates / the community catalog at most this often. */
const PLUGIN_UPDATES_TTL_MS = 30 * 60_000;
const PLUGIN_CATALOG_TTL_MS = 30 * 60_000;

export type SettingsSection =
	| "general"
	| "appearance"
	| "conversation"
	| "prompt"
	| "accounts"
	| "mcp"
	| "permissions"
	| "plugins"
	| "subagents"
	| "archived"
	| "about"
	// Sections registered through the settings.section slot (decisions D28).
	| (string & {});

interface PluginsData {
	plugins: PluginInfo[];
	errors: string[];
	available: boolean;
	/** Absent when the backend could not be reached. */
	status?: PluginsStatus;
}

export interface ProviderAccountState {
	usage?: ProviderAccountUsage;
	loading?: boolean;
	error?: string;
	checkingIn?: boolean;
	checkin?: ProviderCheckinResult;
	checkinError?: string;
}

interface SettingsState {
	open: boolean;
	dirtySection?: "prompt" | "general";
	scope: "global" | "project";
	setMcpScope(scope: "global" | "project"): void;
	section: SettingsSection;
	/** Until a tab is chosen, show accounts if plugins are installed and the catalog otherwise. */
	pluginsTab: "accounts" | "plugins" | undefined;
	setPluginsTab(tab: "accounts" | "plugins"): void;
	/** Project for MCP settings and subagent discovery. */
	cwd: string | undefined;
	providers: ProviderInfo[] | undefined;
	providerAccounts: Record<string, ProviderAccountState>;
	flows: Record<string, AuthFlow>;
	/** Accounts added with `accounts.add`, by account provider id → base provider id, while their sign-in shows. */
	pendingAccounts: Record<string, string>;
	settings: MethodResult<"settings.get"> | undefined;
	settingsError?: string;
	plugins: PluginsData | undefined;
	/** The community catalog (empty query), kept for the app's lifetime and refreshed in the background. */
	pluginCatalog: { at: number; items: PluginMarketItem[] } | undefined;
	/** The last update check, by package name. */
	pluginUpdates: { at: number; byName: Record<string, PluginUpdateInfo> } | undefined;
	checkingPluginUpdates: boolean;
	updatingAllPlugins: boolean;
	/** Read-only rg / fd availability on the gateway. */
	tools: SearchToolsStatus | undefined;
	subagents: SubagentInfo[] | undefined;
	/** Custom subagents switch as the backend reports it (`subagents.customize`); undefined on older backends. */
	subagentsCustomize: boolean | undefined;
	/** Opaque backend path of the user agents directory (display only). */
	subagentsDir: string | undefined;
	defaultMaxTurns: number | undefined;

	show(section?: SettingsSection, cwd?: string): void;
	close(): void;
	setSection(section: SettingsSection): void;
	onGlobalEvent(event: GlobalEvent): void;
	reset(): void;

	refreshProviders(): Promise<void>;
	refreshFlows(): Promise<void>;
	refreshSettings(): Promise<void>;
	refreshPlugins(): Promise<void>;
	refreshSubagents(): Promise<void>;
	saveSubagent(preset: SubagentPresetInput): Promise<boolean>;
	deleteSubagent(name: string): Promise<boolean>;
	setSubagentsCustomize(enabled: boolean): Promise<boolean>;
	updateArgonProject(set: ArgonProjectSettings, unset?: (keyof ArgonProjectSettings)[]): Promise<void>;

	updatePi(patch: Partial<PiSettings>): Promise<void>;
	updateArgon(patch: Partial<ArgonSettings>): Promise<void>;

	login(providerId: string, type: AuthType): Promise<void>;
	respondFlow(flowId: string, promptId: string, value: string): Promise<void>;
	cancelFlow(flowId: string): Promise<void>;
	dismissFlow(flowId: string): void;
	logout(providerId: string): Promise<void>;
	/** Add an account to a provider and start its sign-in (`providers.multiAccount`). */
	addAccount(baseProvider: string, type: AuthType, label?: string): Promise<void>;
	renameAccount(providerId: string, label: string): Promise<void>;
	removeAccount(providerId: string): Promise<boolean>;
	loadAccountUsage(providerId: string): Promise<void>;
	checkinProvider(providerId: string): Promise<ProviderCheckinResult | undefined>;

	searchPlugins(query: string): Promise<PluginMarketItem[]>;
	getPluginDetail(name: string): Promise<PluginDetail | undefined>;
	/** Fetch the community catalog unless a recent copy is kept (or `force`). */
	loadPluginCatalog(force?: boolean): Promise<void>;
	/** Check installed plugins for updates unless checked recently (or `force`); resolves to the number found. */
	refreshPluginUpdates(force?: boolean): Promise<number | undefined>;
	changePlugin(action: "install" | "remove", spec: string, options?: { quiet?: boolean }): Promise<boolean>;
	/** Update every managed plugin the last check found an update for, one after another. */
	updateAllPlugins(): Promise<void>;
	enablePlugins(): Promise<void>;
	disablePlugins(): Promise<void>;

	refreshTools(): Promise<void>;
}

export function canManageProviders(connection: ConnectionState | undefined): boolean {
	return (
		connection?.status === "connected" &&
		(!connection.capabilities.includes("collaboration.roles") ||
			connection.capabilities.includes("collaboration.owner"))
	);
}

export function canManageAiServices(connection: ConnectionState | undefined): boolean {
	return (
		connection?.status === "connected" &&
		connection.capabilities.includes("aiServices") &&
		canManageProviders(connection)
	);
}

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

let settingsRead = 0;
const initial = {
	dirtySection: undefined,
	scope: "global" as const,
	providers: undefined,
	providerAccounts: {},
	flows: {},
	pendingAccounts: {},
	settings: undefined,
	settingsError: undefined,
	plugins: undefined,
	pluginsTab: undefined,
	pluginCatalog: undefined,
	pluginUpdates: undefined,
	checkingPluginUpdates: false,
	updatingAllPlugins: false,
	tools: undefined,
	subagents: undefined,
	subagentsCustomize: undefined,
	subagentsDir: undefined,
	defaultMaxTurns: undefined,
};

function canLeaveDraft({ dirtySection }: SettingsState, next?: string) {
	if (!dirtySection || next === dirtySection) return true;
	return window.confirm(t(dirtySection === "prompt" ? "settings.prompt.discard" : "settings.general.proxyDiscard"));
}

export const useSettings = create<SettingsState>((set, get) => ({
	open: false,
	section: "general",
	cwd: undefined,
	...initial,

	show(section = get().section, cwd) {
		if (section === "prompt" && !useApp.getState().hasCapability("settings.prompt")) section = "general";
		if (!canLeaveDraft(get(), section)) return;
		set({
			open: true,
			dirtySection: section === get().dirtySection ? get().dirtySection : undefined,
			cwd,
			section,
			...(cwd !== get().cwd ? { settings: undefined, settingsError: undefined } : {}),
			scope: cwd && section === "mcp" ? get().scope : "global",
		});
		void get().refreshSettings();
		void get().refreshProviders();
		if (canManageProviders(useApp.getState().connection)) {
			void get().refreshFlows();
			void get().refreshPlugins();
			void get().refreshTools();
		}
		void get().refreshSubagents();
	},
	setMcpScope(scope) {
		set({ scope: get().cwd ? scope : "global" });
	},
	close() {
		if (canLeaveDraft(get())) set({ open: false, dirtySection: undefined });
	},
	setSection(section) {
		if (!canLeaveDraft(get(), section)) return;
		set({
			section,
			dirtySection: section === get().dirtySection ? get().dirtySection : undefined,
			scope: section === "mcp" ? get().scope : "global",
		});
	},
	setPluginsTab(pluginsTab) {
		set({ pluginsTab });
	},
	reset() {
		settingsRead++;
		set({ open: false, ...initial });
	},

	onGlobalEvent(event) {
		if (event.type === "auth_flow") {
			set((s) => ({ flows: { ...s.flows, [event.flow.flowId]: event.flow } }));
			if (event.flow.status === "succeeded")
				toast.success(t("notifications.signedIn", { provider: event.flow.providerName }));
			// An account whose sign-in did not succeed is not kept: list the providers again.
			if (event.flow.status !== "running" && event.flow.providerId in get().pendingAccounts) {
				if (event.flow.status === "succeeded") {
					set((s) => {
						const pendingAccounts = { ...s.pendingAccounts };
						delete pendingAccounts[event.flow.providerId];
						return { pendingAccounts };
					});
				}
				void get().refreshProviders();
			}
		}
		if (event.type === "plugins_status") {
			const plugins = get().plugins;
			if (plugins) set({ plugins: { ...plugins, status: event.status } });
		}
		if (event.type === "mcp_config_changed" && get().open) {
			void get().refreshSettings();
		}
		if (event.type === "model_defaults_changed" && get().open) void get().refreshSettings();
		if (event.type === "providers_changed" && get().open) {
			void get().refreshProviders();
			void get().refreshPlugins();
		}
	},

	async refreshProviders() {
		try {
			const { providers } = await getClient().request("providers.list", {});
			const signedIn = new Set(providers.filter((p) => p.auth.configured).map((p) => p.id));
			set((s) => ({
				providers,
				providerAccounts: Object.fromEntries(Object.entries(s.providerAccounts).filter(([id]) => signedIn.has(id))),
			}));
		} catch (e) {
			toast.error(t("notifications.loadProviders", { error: errorMessage(e) }));
		}
	},
	async refreshFlows() {
		try {
			const { flows } = await getClient().request("auth.flows", {});
			set({ flows: Object.fromEntries(flows.map((f) => [f.flowId, f])) });
		} catch {
			// Older backends / transient errors: flows still arrive as events.
		}
	},
	async refreshSettings() {
		const { cwd } = get();
		const { connection } = useApp.getState();
		const read = ++settingsRead;
		const current = () => read === settingsRead && get().cwd === cwd && useApp.getState().connection === connection;
		try {
			const settings = await getClient().request("settings.get", { cwd });
			if (current()) set({ settings, settingsError: undefined });
		} catch (e) {
			if (!current()) return;
			const message = t("notifications.loadSettings", { error: errorMessage(e) });
			set({ settingsError: message });
			if (get().section !== "mcp") toast.error(message);
		}
	},
	async refreshSubagents() {
		const conn = useApp.getState().connection;
		if (conn?.status !== "connected" || !conn.capabilities.includes("subagents")) {
			set({ subagents: undefined });
			return;
		}
		try {
			const { agents, customize, agentsDir, defaultMaxTurns } = await getClient().request("subagents.list", {
				cwd: get().cwd,
			});
			set({ subagents: agents, subagentsCustomize: customize, subagentsDir: agentsDir, defaultMaxTurns });
		} catch {
			set({ subagents: [] });
		}
	},
	async saveSubagent(preset) {
		try {
			const { agents } = await getClient().request("subagents.save", { preset, cwd: get().cwd });
			set({ subagents: agents });
			await get().refreshSettings();
			return true;
		} catch (e) {
			toast.error(t("notifications.save", { error: errorMessage(e) }));
			return false;
		}
	},
	async deleteSubagent(name) {
		try {
			const { agents } = await getClient().request("subagents.delete", { name, cwd: get().cwd });
			set({ subagents: agents });
			await get().refreshSettings();
			return true;
		} catch (e) {
			toast.error(t("notifications.save", { error: errorMessage(e) }));
			return false;
		}
	},
	async setSubagentsCustomize(enabled) {
		try {
			const { agents, customize, agentsDir } = await getClient().request("subagents.setCustomize", {
				enabled,
				cwd: get().cwd,
			});
			set({ subagents: agents, subagentsCustomize: customize, subagentsDir: agentsDir });
			await get().refreshSettings();
			return true;
		} catch (e) {
			toast.error(t("notifications.save", { error: errorMessage(e) }));
			return false;
		}
	},
	async updateArgonProject(patch, unset) {
		const connection = useApp.getState().connection;
		const cwd = get().cwd;
		if (!cwd) return;
		const current = get().settings;
		if (current) {
			const values = { ...current.argonProject, ...patch };
			for (const key of unset ?? []) delete values[key];
			set({ settings: { ...current, argonProject: values } });
		}
		try {
			await getClient().request("settings.updateArgonProject", { cwd, set: patch, unset });
		} catch (e) {
			if (get().cwd !== cwd || useApp.getState().connection !== connection) return;
			toast.error(t("notifications.save", { error: errorMessage(e) }));
		}
		if (get().cwd === cwd && useApp.getState().connection === connection) await get().refreshSettings();
	},
	async refreshPlugins() {
		try {
			if (!getClient().hasCapability("plugins")) return;
			const plugins = await getClient().request("plugins.list", {});
			const previous = get().plugins?.plugins;
			const changed =
				previous?.length !== plugins.plugins.length ||
				plugins.plugins.some(
					(plugin, i) => previous[i]?.spec !== plugin.spec || previous[i]?.managed !== plugin.managed,
				);
			set(changed ? { plugins, pluginUpdates: undefined } : { plugins });
			if (plugins.available && plugins.status.enabled && plugins.plugins.length > 0 && !get().updatingAllPlugins) {
				void get().refreshPluginUpdates();
			}
		} catch (e) {
			set({ plugins: { plugins: [], errors: [errorMessage(e)], available: false } });
		}
	},

	async updatePi(patch) {
		const current = get().settings;
		if (current) set({ settings: { ...current, pi: { ...current.pi, ...patch } } });
		try {
			if (
				getClient().hasCapability("models.preferences") &&
				Object.keys(patch).every((key) => key === "defaultModel" || key === "defaultThinkingLevel")
			)
				await getClient().request("models.setDefaults", patch);
			else await getClient().request("settings.update", { pi: patch });
		} catch (e) {
			toast.error(t("notifications.save", { error: errorMessage(e) }));
		}
		await get().refreshSettings();
	},
	async updateArgon(patch) {
		const current = get().settings;
		if (current) set({ settings: { ...current, argon: { ...current.argon, ...patch } } });
		try {
			await getClient().request("settings.update", { argon: patch });
		} catch (e) {
			toast.error(t("notifications.save", { error: errorMessage(e) }));
		}
		await get().refreshSettings();
	},

	async login(providerId, type) {
		try {
			await getClient().request("auth.login", { providerId, type });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async respondFlow(flowId, promptId, value) {
		try {
			const { accepted } = await getClient().request("auth.respond", { flowId, promptId, value });
			if (!accepted) toast.warning(t("notifications.stepAnswered"));
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async cancelFlow(flowId) {
		await getClient()
			.request("auth.cancel", { flowId })
			.catch((e) => toast.error(errorMessage(e)));
	},
	dismissFlow(flowId) {
		set((s) => {
			const flows = { ...s.flows };
			const providerId = flows[flowId]?.providerId;
			delete flows[flowId];
			if (providerId === undefined || !(providerId in s.pendingAccounts)) return { flows };
			const pendingAccounts = { ...s.pendingAccounts };
			delete pendingAccounts[providerId];
			return { flows, pendingAccounts };
		});
	},
	async logout(providerId) {
		try {
			await getClient().request("auth.logout", { providerId });
			set((s) => {
				const providerAccounts = { ...s.providerAccounts };
				delete providerAccounts[providerId];
				return { providerAccounts };
			});
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async addAccount(baseProvider, type, label) {
		try {
			const { providerId } = await getClient().request("accounts.add", { baseProvider, type, label });
			set((s) => ({ pendingAccounts: { ...s.pendingAccounts, [providerId]: baseProvider } }));
			await get().refreshProviders();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async renameAccount(providerId, label) {
		try {
			await getClient().request("accounts.rename", { providerId, label });
			await get().refreshProviders();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async removeAccount(providerId) {
		try {
			await getClient().request("accounts.remove", { providerId });
			set((s) => {
				const providerAccounts = { ...s.providerAccounts };
				delete providerAccounts[providerId];
				return { providerAccounts };
			});
			await get().refreshProviders();
			return true;
		} catch (e) {
			toast.error(errorMessage(e));
			return false;
		}
	},
	async loadAccountUsage(providerId) {
		if (!getClient().hasCapability("providers.account")) return;
		set((s) => ({
			providerAccounts: {
				...s.providerAccounts,
				[providerId]: { ...s.providerAccounts[providerId], loading: true, error: undefined },
			},
		}));
		try {
			const { usage } = await getClient().request("providers.accountUsage", { providerId });
			set((s) => ({
				providerAccounts: {
					...s.providerAccounts,
					[providerId]: { ...s.providerAccounts[providerId], usage, loading: false, error: undefined },
				},
			}));
		} catch (e) {
			set((s) => ({
				providerAccounts: {
					...s.providerAccounts,
					[providerId]: { ...s.providerAccounts[providerId], loading: false, error: errorMessage(e) },
				},
			}));
		}
	},
	async checkinProvider(providerId) {
		if (!getClient().hasCapability("providers.account")) return undefined;
		set((s) => ({
			providerAccounts: {
				...s.providerAccounts,
				[providerId]: { ...s.providerAccounts[providerId], checkingIn: true, checkinError: undefined },
			},
		}));
		try {
			const { result } = await getClient().request("providers.checkin", { providerId });
			set((s) => ({
				providerAccounts: {
					...s.providerAccounts,
					[providerId]: { ...s.providerAccounts[providerId], checkingIn: false, checkin: result },
				},
			}));
			const provider = get().providers?.find((p) => p.id === providerId);
			if (result.outcome === "claimed" && provider?.accountFeatures?.usage) {
				void get().loadAccountUsage(providerId);
			}
			return result;
		} catch (e) {
			const message = errorMessage(e);
			toast.error(message);
			set((s) => ({
				providerAccounts: {
					...s.providerAccounts,
					[providerId]: { ...s.providerAccounts[providerId], checkingIn: false, checkinError: message },
				},
			}));
			return undefined;
		}
	},

	async searchPlugins(query) {
		try {
			const { results } = await getClient().request("plugins.search", { query });
			return results;
		} catch (e) {
			toast.error(t("notifications.searchFailed", { error: errorMessage(e) }));
			return [];
		}
	},
	async getPluginDetail(name) {
		try {
			return await getClient().request("plugins.detail", { name });
		} catch (e) {
			toast.error(errorMessage(e));
			return undefined;
		}
	},
	async loadPluginCatalog(force) {
		const kept = get().pluginCatalog;
		if (!force && kept && Date.now() - kept.at < PLUGIN_CATALOG_TTL_MS) return;
		try {
			const { results } = await getClient().request("plugins.search", { query: "" });
			set({ pluginCatalog: { at: Date.now(), items: results } });
		} catch (e) {
			toast.error(t("notifications.searchFailed", { error: errorMessage(e) }));
			if (!kept) set({ pluginCatalog: { at: 0, items: [] } });
		}
	},
	async refreshPluginUpdates(force) {
		const kept = get().pluginUpdates;
		if (get().checkingPluginUpdates) return undefined;
		if (!force && kept && Date.now() - kept.at < PLUGIN_UPDATES_TTL_MS) return undefined;
		set({ checkingPluginUpdates: true });
		try {
			const response = await getClient().request("plugins.checkUpdates", {});
			const installed = get().plugins?.plugins ?? [];
			const updates = response.updates.map((update) => ({
				...update,
				hasUpdate: update.hasUpdate && pluginSearchState(installed, update.name, update.latestVersion) === "update",
			}));
			const invalid = response.updates.find((u) => !isPinnedPluginSpec(`${u.name}@${u.latestVersion}`));
			set({ pluginUpdates: { at: Date.now(), byName: Object.fromEntries(updates.map((u) => [u.name, u])) } });
			if (invalid && force) {
				toast.error(t("settings.plugins.updateUnavailable", { name: invalid.name }));
				return undefined;
			}
			return updates.filter((u) => u.hasUpdate).length;
		} catch (e) {
			if (force) toast.error(errorMessage(e));
			return undefined;
		} finally {
			set({ checkingPluginUpdates: false });
		}
	},
	async changePlugin(action, spec, options) {
		if (action === "install" && !isPinnedPluginSpec(spec)) {
			toast.error(t("settings.plugins.invalidVersion", { name: splitPluginSpec(spec).name }));
			return false;
		}
		try {
			const { message } = await getClient().request(
				"plugins.change",
				{ action, spec, confirmed: true },
				{ timeoutMs: PLUGIN_CHANGE_TIMEOUT_MS },
			);
			if (!options?.quiet)
				toast.success(
					message ||
						(action === "install" ? t("notifications.installed", { spec }) : t("notifications.removed", { spec })),
				);
			// The installed version is now the one asked for: drop its pending update.
			const { name } = splitPluginSpec(spec);
			const updates = get().pluginUpdates;
			if (updates?.byName[name]) {
				const byName = { ...updates.byName };
				delete byName[name];
				set({ pluginUpdates: { ...updates, byName } });
			}
			await get().refreshPlugins();
			return true;
		} catch (e) {
			toast.error(errorMessage(e));
			return false;
		}
	},
	async updateAllPlugins() {
		const installed = get().plugins?.plugins ?? [];
		const byName = get().pluginUpdates?.byName ?? {};
		const pending = installed.flatMap((plugin) => {
			const info = byName[splitPluginSpec(plugin.spec).name];
			return plugin.managed && info?.hasUpdate ? [`${info.name}@${info.latestVersion}`] : [];
		});
		if (pending.length === 0) return;
		set({ updatingAllPlugins: true });
		let updated = 0;
		for (const spec of pending) if (await get().changePlugin("install", spec, { quiet: true })) updated++;
		set({ updatingAllPlugins: false });
		if (updated > 0) toast.success(t("settings.plugins.updatedCount", { count: updated }));
	},
	async enablePlugins() {
		try {
			const { status } = await getClient().request("plugins.enable", { confirmed: true });
			const plugins = get().plugins;
			if (plugins) set({ plugins: { ...plugins, status } });
			await get().refreshPlugins();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async disablePlugins() {
		try {
			const { status } = await getClient().request("plugins.disable", {});
			const plugins = get().plugins;
			if (plugins) set({ plugins: { ...plugins, status } });
			await get().refreshPlugins();
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},

	async refreshTools() {
		const { connection } = useApp.getState();
		try {
			const { status } = await getClient().request("tools.status", {});
			if (connection === useApp.getState().connection) set({ tools: status });
		} catch {
			if (connection === useApp.getState().connection) set({ tools: undefined });
		}
	},
}));

/** Open settings with the active session's project available to MCP. */
export function openSettings(section?: SettingsSection): void {
	const app = useApp.getState();
	const state = app.activeSessionId ? app.sessionStates[app.activeSessionId] : undefined;
	// A folderless session's directory is not a project: no project-level settings for it (D53).
	useSettings.getState().show(section, state?.folderless ? undefined : state?.cwd);
}

/** Flows to show for a provider: running, or finished but not yet dismissed. */
export function latestFlow(flows: Record<string, AuthFlow>, providerId: string): AuthFlow | undefined {
	return Object.values(flows)
		.filter((f) => f.providerId === providerId)
		.sort((a, b) => b.startedAt - a.startedAt)[0];
}
