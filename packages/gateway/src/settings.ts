/**
 * Gateway-wide settings a client can change: `$ARGONIUM_HOME/settings.json`, holding only what differs from the
 * defaults. Read at every use, so a change applies to the next request, tool call or new session without a restart.
 */

import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type {
	ArgonSettings,
	ModelRef,
	PermissionRule,
	PiSettings,
	PromptOverrides,
	PromptSettings,
	ThinkingLevel,
} from "@argonium/shared";
import * as z from "zod";
import type { GatewayConfig } from "./config.ts";
import { canonical } from "./exec/policy.ts";
import { isPowerShell, windowsShell } from "./exec/windows.ts";
import { changeRules } from "./permissions.ts";
import { promptSettings, readPrompt } from "./prompt.ts";
import { validateProxy } from "./proxy.ts";

// Only settings with a runtime consumer belong in the RPC. A null patch entry clears an override.
const model = z.strictObject({ provider: z.string(), id: z.string() });
const queue = z.enum(["one-at-a-time", "all"]);
const mode = z.enum(["read-only", "workspace-write", "full-access"]);
const piPatch = z.strictObject({
	defaultModel: model.nullish(),
	defaultThinkingLevel: z.string().nullish(),
	steeringMode: queue.nullish(),
	followUpMode: queue.nullish(),
	compaction: z.boolean().nullish(),
	retry: z.boolean().nullish(),
	blockImages: z.boolean().nullish(),
	enableSkillCommands: z.boolean().nullish(),
	shellPath: z.string().nullish(),
	shellCommandPrefix: z.string().nullish(),
});
const subagents = z.strictObject({
	customize: z.boolean().optional(),
	models: z.record(z.string(), model).optional(),
	thinking: z.record(z.string(), z.string()).optional(),
	disabled: z.array(z.string()).optional(),
	disabledExternal: z.array(z.string()).optional(),
	maxConcurrent: z.int().min(1).max(32).optional(),
	inheritContext: z.enum(["model", "always", "never"]).optional(),
});
const argonPatch = z.strictObject({
	permissions: z
		.strictObject({
			defaultMode: mode,
			rules: z.array(z.strictObject({ tool: z.string(), command: z.string().optional() })),
		})
		.nullish(),
	toolDescriptions: z
		.strictObject({
			enabled: z.boolean(),
			overrides: z.array(model.extend({ enabled: z.boolean() })),
		})
		.nullish(),
	codemode: z.union([z.boolean(), z.literal("only")]).nullish(),
	proxy: z.unknown().optional(), // validateProxy also canonicalizes the URL.
	subagents: subagents.nullish(),
	folderlessRoot: z.string().nullish(),
	windowsShell: z.enum(["auto", "bash", "powershell"]).nullish(),
	windowsShellResolved: z.enum(["bash", "powershell"]).optional(), // ignored on write
});
export const settingsChange = z.strictObject({
	pi: piPatch.optional(),
	argon: argonPatch.optional(),
	defaultPermissionMode: mode.optional(),
});

// Older settings.json files can contain retired options. Don't send them to clients to be resubmitted.
function knownFields<T extends object>(value: T, shape: object): T {
	return Object.fromEntries(Object.entries(value).filter(([key]) => Object.hasOwn(shape, key))) as T;
}

export function clientSettings(store: SettingsStore, user: string, owner: boolean) {
	const pi = knownFields(store.piFor(user), piPatch.shape);
	const argon = knownFields(store.argon, argonPatch.shape);
	if (argon.subagents) argon.subagents = knownFields(argon.subagents, subagents.shape);
	if (!owner) delete argon.proxy;
	else if (argon.proxy) {
		try {
			argon.proxy = validateProxy(argon.proxy);
		} catch {
			// Never echo a legacy proxy URL containing credentials.
			argon.proxy = { mode: "manual" };
		}
	}
	return { pi, argon };
}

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
	retainUsers(known: (id: string) => boolean): void;
	readonly pi: PiSettings;
	readonly argon: ArgonSettings;
	readonly prompt: PromptSettings;
	savePrompt(revision: number, overrides: PromptOverrides): PromptSettings | undefined;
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
		prompt?: PromptOverrides & { revision: number };
	} = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	const save = (next = stored) => {
		const temp = `${file}.${process.pid}.tmp`;
		writeFileSync(temp, JSON.stringify(next, null, "\t"), { mode: 0o600 });
		renameSync(temp, file);
	};
	const piDefaults: PiSettings = {
		steeringMode: "one-at-a-time",
		followUpMode: "one-at-a-time",
		compaction: true,
		retry: true,
		blockImages: false,
		enableSkillCommands: true,
	};
	const argonDefaults: ArgonSettings = {
		toolDescriptions: { enabled: true, overrides: [] },
		// ARGONIUM_PERMISSION=auto is the starting point; a mode chosen in a client replaces it.
		permissions: { defaultMode: config.permission === "auto" ? "full-access" : "workspace-write", rules: [] },
	};
	stored.preferences ??= {};
	const preferences = stored.preferences;
	let prompt = readPrompt(stored.prompt);
	const temporaryTrust = new Map<string, { fingerprint: string; allow: boolean }>();
	return {
		get prompt() {
			return prompt;
		},
		savePrompt(revision, overrides) {
			if (revision !== prompt.revision) return;
			const next = promptSettings({ ...overrides, revision: revision + 1 });
			const record = { revision: next.revision, ...next.overrides };
			save({ ...stored, prompt: record });
			stored.prompt = record;
			prompt = next;
			return prompt;
		},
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
		retainUsers(known) {
			const removed = Object.keys(preferences).filter((id) => !known(id));
			if (!removed.length) return;
			const next = { ...preferences };
			for (const id of removed) delete next[id];
			save({ ...stored, preferences: next });
			for (const id of removed) delete preferences[id];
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
			const next = { ...stored };
			if (change.pi) next.pi = merge(stored.pi, change.pi);
			if (change.argon) {
				next.argon = merge(stored.argon, change.argon);
				delete next.argon.windowsShellResolved;
			}
			// Request-time settings (notably proxy policy) must not change if persistence fails.
			save(next);
			Object.assign(stored, next);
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
