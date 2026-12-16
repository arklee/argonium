import type {
	AgentConfig,
	AgentConfigInfo,
	AgentModeInfo,
	ModelFeatureInfo,
	PresetEditTool,
	PresetInfo,
	PresetShellTool,
	ScriptEntry,
} from "@argonium/shared";
import type { t as translate } from "@/i18n";

/** Built-in preset ids Argon ships with (D44); unknown ids fall back to the backend's English text. */
const KNOWN_PRESETS = ["standard", "traditional", "codex", "deepseek", "minimal"] as const;
type KnownPreset = (typeof KNOWN_PRESETS)[number];
const isKnownPreset = (id: string): id is KnownPreset => (KNOWN_PRESETS as readonly string[]).includes(id);

export function presetLabel(preset: Pick<PresetInfo, "id" | "label">, t: typeof translate): string {
	return isKnownPreset(preset.id) ? t(`profiles.templates.${preset.id}.label`) : preset.label;
}

export function presetDescription(preset: Pick<PresetInfo, "id" | "description">, t: typeof translate): string {
	return isKnownPreset(preset.id) ? t(`profiles.templates.${preset.id}.description`) : preset.description;
}

export function presetBestFor(preset: Pick<PresetInfo, "id">, t: typeof translate): string | undefined {
	return isKnownPreset(preset.id) ? t(`profiles.templates.${preset.id}.bestFor`) : undefined;
}

const KNOWN_FEATURES = [
	"codex-compact",
	"codex-imagegen",
	"web-search",
	"subagents",
	"todo",
	"plan-mode",
	"ask",
	"browser",
] as const;
type KnownFeature = (typeof KNOWN_FEATURES)[number];
const isKnownFeature = (id: string): id is KnownFeature => (KNOWN_FEATURES as readonly string[]).includes(id);

export function featureLabel(feature: Pick<ModelFeatureInfo, "id" | "label">, t: typeof translate): string {
	return isKnownFeature(feature.id) ? t(`profiles.features.labels.${feature.id}`) : feature.label;
}

export function featureDescription(
	feature: Pick<ModelFeatureInfo, "id" | "description">,
	t: typeof translate,
): string | undefined {
	return isKnownFeature(feature.id) ? t(`profiles.features.descriptions.${feature.id}`) : feature.description;
}

/** The core features shown in onboarding and the switch-preset dialog, in display order. */
export const HEADLINE_FEATURES = ["subagents", "plan-mode", "todo", "browser"] as const;

export function modeLabel(mode: Pick<AgentModeInfo, "id" | "label">, t: typeof translate): string {
	switch (mode.id) {
		case "direct":
		case "script":
		case "script_only":
		case "passthrough":
			return t(`presets.labels.${mode.id}`);
		default:
			return mode.label;
	}
}

export function modeDescription(mode: Pick<AgentModeInfo, "id" | "description">, t: typeof translate): string {
	switch (mode.id) {
		case "direct":
		case "script":
		case "script_only":
		case "passthrough":
			return t(`presets.descriptions.${mode.id}`);
		default:
			return mode.description;
	}
}

export type FeatureState = "auto" | "on" | "off";

export function featureState(overrides: Record<string, boolean> | undefined, id: string): FeatureState {
	if (!overrides || !(id in overrides)) return "auto";
	return overrides[id] ? "on" : "off";
}

export function withFeatureState(
	overrides: Record<string, boolean> | undefined,
	id: string,
	state: FeatureState,
): Record<string, boolean> {
	const next = { ...overrides };
	if (state === "auto") delete next[id];
	else next[id] = state === "on";
	return next;
}

/** Whether a feature ends up on, given its override and the backend's "auto" verdict. */
export function featureEffective(feature: ModelFeatureInfo, overrides: Record<string, boolean> | undefined): boolean {
	const state = featureState(overrides, feature.id);
	if (state !== "auto") return state === "on";
	if (feature.category === "core") return true;
	return feature.inScope ?? false;
}

/** Editable agent configuration draft: everything `presets.save` / `presets.apply` accepts. */
export interface AgentConfigDraft {
	mode: string;
	scriptEntry: ScriptEntry;
	vmStateMode: NonNullable<AgentConfig["vmStateMode"]>;
	shellTool: PresetShellTool;
	editTool: PresetEditTool;
	features: Record<string, boolean>;
	include: string[];
	exclude: string[];
	slots: Record<string, string>;
	presetId?: string;
	presetVersion?: number;
}

/** Whether the mode has a script entry (decisions D62), so the entry and VM state choices apply. */
export function isScriptMode(mode: string): boolean {
	return mode === "script" || mode === "script_only";
}

/** Shell tiers (decisions D62): bash + jobs (guided) and exec_command / write_stdin (lean). */
export function shellOptions(current: PresetShellTool, noneLabel: string) {
	const options: { value: string; label: string; disabled?: boolean }[] = [
		{ value: "bash", label: "bash" },
		{ value: "exec_command", label: "exec_command" },
		{ value: "none", label: noneLabel },
	];
	// Show a saved choice the backend no longer offers, without offering it for new selections.
	if (!options.some((option) => option.value === current)) {
		options.push({ value: current, label: current, disabled: true });
	}
	return options;
}

export function draftFromDefaults(
	defaults: Omit<AgentConfig, "presetId" | "presetVersion">,
	extra: Partial<AgentConfigDraft> = {},
): AgentConfigDraft {
	return {
		mode: defaults.mode,
		scriptEntry: defaults.scriptEntry ?? "run_code",
		vmStateMode: defaults.vmStateMode ?? "persistent",
		shellTool: defaults.shellTool ?? "bash",
		editTool: defaults.editTool && defaults.editTool !== "auto" ? defaults.editTool : "edit",
		features: { ...defaults.features },
		include: [...(defaults.tools?.include ?? [])],
		exclude: [...(defaults.tools?.exclude ?? [])],
		slots: { ...defaults.prompt?.slots },
		...extra,
	};
}

export function draftFromConfig(config: AgentConfigInfo): AgentConfigDraft {
	return draftFromDefaults(
		{
			mode: config.mode ?? "direct",
			...(config.scriptEntry ? { scriptEntry: config.scriptEntry } : {}),
			vmStateMode: config.vmStateMode,
			shellTool: config.shellTool,
			...(config.editTool ? { editTool: config.editTool } : {}),
			...(config.features ? { features: config.features } : {}),
			...(config.tools ? { tools: config.tools } : {}),
			...(config.prompt ? { prompt: config.prompt } : {}),
		},
		{
			...(config.presetId ? { presetId: config.presetId } : {}),
			...(config.presetVersion !== undefined ? { presetVersion: config.presetVersion } : {}),
		},
	);
}

/** Fields shared by save and applyPreset. Every choice is sent explicitly: `presets.save` replaces the whole config. */
export function draftFields(
	draft: AgentConfigDraft,
	mode: AgentModeInfo | undefined,
): Omit<AgentConfig, "presetId" | "presetVersion"> {
	const defaultBySlot = new Map(mode?.promptSlots.map((s) => [s.id, (s.defaultText ?? "").trim()]) ?? []);
	const slots: Record<string, string> = {};
	for (const [key, value] of Object.entries(draft.slots)) {
		const trimmed = value.trim();
		const defaultText = defaultBySlot.get(key) ?? "";
		// Text equal to the default stays unset so it follows the default. A slot cleared while it has a default is
		// kept as "" so the backend leaves the default out.
		if (trimmed === defaultText) continue;
		slots[key] = trimmed ? value : "";
	}
	const hasSlots = Object.keys(slots).length > 0;
	return {
		mode: draft.mode,
		scriptEntry: draft.scriptEntry,
		vmStateMode: draft.vmStateMode,
		shellTool: draft.shellTool,
		editTool: draft.editTool,
		features: draft.features,
		...(hasSlots ? { prompt: { slots } } : {}),
		...(draft.include.length || draft.exclude.length
			? {
					tools: {
						...(draft.include.length ? { include: draft.include } : {}),
						...(draft.exclude.length ? { exclude: draft.exclude } : {}),
					},
				}
			: {}),
	};
}

export function draftToConfig(draft: AgentConfigDraft, mode: AgentModeInfo | undefined): AgentConfig {
	return {
		...draftFields(draft, mode),
		...(draft.presetId ? { presetId: draft.presetId } : {}),
		...(draft.presetVersion !== undefined ? { presetVersion: draft.presetVersion } : {}),
	};
}
