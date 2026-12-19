/**
 * Gateway-wide settings a client can change: `$ARGONIUM_HOME/settings.json`, holding only what differs from the
 * defaults. Read at every use, so a change applies to the next request, tool call or new session without a restart.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ArgonSettings, ModelRef, PermissionRule, PiSettings, ThinkingLevel } from "@argonium/shared";
import type { GatewayConfig } from "./config.ts";
import { canonical } from "./exec/policy.ts";
import { isPowerShell, windowsShell } from "./exec/windows.ts";
import { changeRules } from "./permissions.ts";

// Key by the gateway's session root. Never load authorizations from project-controlled files.
function projectKey(cwd: string) {
	const path = resolve(cwd);
	return process.platform === "win32" ? path.toLowerCase() : path;
}

export type ModelDefaults = Pick<PiSettings, "defaultModel" | "defaultThinkingLevel">;
type Preferences = ModelDefaults & { levels?: Record<string, ThinkingLevel> };

export interface SettingsStore {
	piFor(user: string): PiSettings;
	levelFor(user: string, model: ModelRef): ThinkingLevel;
	saveDefaults(user: string, patch: ModelDefaults): void;
	rememberLevel(user: string, model: ModelRef, level: ThinkingLevel): void;
	hasDefault(provider: string): boolean;
	forgetProvider(provider: string): void;
	forgetUser(user: string): void;
	readonly pi: PiSettings;
	readonly argon: ArgonSettings;
	update(change: { pi?: Partial<PiSettings>; argon?: Partial<ArgonSettings> }): void;
	projectRules(cwd: string): PermissionRule[];
	changeRule(rule: PermissionRule, add: boolean, cwd?: string): void;
	resourceTrust(cwd: string, fingerprint: string): boolean | undefined;
	setResourceTrust(cwd: string, fingerprint: string, allow: boolean, temporary: boolean): void;
	mcpDefaults(cwd: string): Record<string, boolean> | undefined;
	setMcpDefaults(cwd: string, defaults?: Record<string, boolean>): void;
}

export function openSettings(config: GatewayConfig): SettingsStore {
	const file = join(config.home, "settings.json");
	const stored: {
		projectRules?: Record<string, PermissionRule[]>;
		resourceTrust?: Record<string, { fingerprint: string; allow: boolean }>;
		mcpDefaults?: Record<string, Record<string, boolean>>;
		preferences?: Record<string, Preferences>;
		pi?: Partial<PiSettings>;
		argon?: Partial<ArgonSettings>;
	} = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	const save = () => writeFileSync(file, JSON.stringify(stored, null, "\t"), { mode: 0o600 });
	const piDefaults: PiSettings = {
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
		compaction: true,
		retry: true,
		imageAutoResize: true,
		blockImages: false,
		enableSkillCommands: true,
		defaultProjectTrust: "ask",
	};
	const argonDefaults: ArgonSettings = {
		toolDescriptions: { enabled: true, overrides: [] },
		gptApplyPatch: false,
		openaiFeatures: "off",
		// ARGONIUM_PERMISSION=auto is the starting point; a mode chosen in a client replaces it.
		permissions: { defaultMode: config.permission === "auto" ? "full-access" : "workspace-write", rules: [] },
		sandbox: { allowedDomains: [] },
	};
	stored.preferences ??= {};
	const preferences = stored.preferences;
	const temporaryTrust = new Map<string, { fingerprint: string; allow: boolean }>();
	return {
		resourceTrust(cwd, fingerprint) {
			const key = projectKey(canonical(cwd));
			const decision = temporaryTrust.get(key) ?? stored.resourceTrust?.[key];
			return decision?.fingerprint === fingerprint ? decision.allow : undefined;
		},
		setResourceTrust(cwd, fingerprint, allow, temporary) {
			const key = projectKey(canonical(cwd));
			if (temporary) return void temporaryTrust.set(key, { fingerprint, allow });
			temporaryTrust.delete(key);
			stored.resourceTrust ??= {};
			stored.resourceTrust[key] = { fingerprint, allow };
			save();
		},
		mcpDefaults: (cwd) => stored.mcpDefaults?.[projectKey(canonical(cwd))],
		setMcpDefaults(cwd, defaults) {
			const key = projectKey(canonical(cwd));
			stored.mcpDefaults ??= {};
			if (defaults) stored.mcpDefaults[key] = defaults;
			else delete stored.mcpDefaults[key];
			save();
		},
		piFor(user) {
			const { defaultModel, defaultThinkingLevel } = preferences[user] ?? {};
			const pi = this.pi;
			return {
				...pi,
				defaultModel: defaultModel ?? pi.defaultModel,
				defaultThinkingLevel: defaultThinkingLevel ?? pi.defaultThinkingLevel,
			};
		},
		levelFor(user, model) {
			return (
				preferences[user]?.levels?.[JSON.stringify([model.provider, model.id])] ??
				this.piFor(user).defaultThinkingLevel ??
				"medium"
			);
		},
		saveDefaults(user, patch) {
			preferences[user] ??= {};
			const pref = preferences[user];
			if ("defaultModel" in patch) pref.defaultModel = patch.defaultModel;
			if ("defaultThinkingLevel" in patch) pref.defaultThinkingLevel = patch.defaultThinkingLevel;
			save();
		},
		rememberLevel(user, model, level) {
			preferences[user] ??= {};
			const pref = preferences[user];
			pref.levels ??= {};
			pref.levels[JSON.stringify([model.provider, model.id])] = level;
			save();
		},
		hasDefault(provider) {
			return Object.values(preferences).some((p) => p.defaultModel?.provider === provider);
		},
		forgetProvider(provider) {
			for (const pref of Object.values(preferences)) {
				if (pref.defaultModel?.provider === provider) delete pref.defaultModel;
				if (pref.levels)
					for (const key of Object.keys(pref.levels)) if (JSON.parse(key)[0] === provider) delete pref.levels[key];
			}
			save();
		},
		forgetUser(user) {
			delete preferences[user];
			save();
		},
		get pi() {
			return { ...piDefaults, ...stored.pi };
		},
		get argon() {
			return {
				...argonDefaults,
				...stored.argon,
				...(process.platform === "win32"
					? {
							windowsShell: stored.argon?.windowsShell ?? "auto",
							windowsShellResolved: isPowerShell(windowsShell(this.pi.shellPath?.trim(), stored.argon?.windowsShell))
								? ("powershell" as const)
								: ("bash" as const),
						}
					: {}),
				permissions: { ...argonDefaults.permissions, ...stored.argon?.permissions },
			};
		},
		update(change) {
			// A key sent as null clears the stored value, as JSON has no undefined.
			const merge = <T extends object>(target: Partial<T> | undefined, source: Partial<T>): Partial<T> => {
				const next: Record<string, unknown> = { ...target };
				for (const [key, value] of Object.entries(source)) {
					if (value === null || value === undefined) delete next[key];
					else next[key] = value;
				}
				return next as Partial<T>;
			};
			if (change.pi) stored.pi = merge(stored.pi, change.pi);
			if (change.argon) {
				stored.argon = merge(stored.argon, change.argon);
				delete stored.argon.windowsShellResolved;
			}
			save();
		},
		projectRules(cwd) {
			return stored.projectRules?.[projectKey(cwd)] ?? [];
		},
		changeRule(rule, add, cwd) {
			if (cwd) {
				const key = projectKey(cwd);
				const rules = changeRules(this.projectRules(cwd), rule, add);
				stored.projectRules ??= {};
				if (rules.length) stored.projectRules[key] = rules;
				else delete stored.projectRules[key];
			} else {
				const { permissions } = this.argon;
				stored.argon = {
					...stored.argon,
					permissions: { ...permissions, rules: changeRules(permissions.rules, rule, add) },
				};
			}
			save();
		},
	};
}
