import type { AgentModeInfo, AvailableToolInfo, ModelFeatureInfo, PresetInfo } from "@argonium/shared";
import { Check, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
	type AgentConfigDraft,
	type FeatureState,
	featureDescription,
	featureEffective,
	featureLabel,
	featureState,
	isScriptMode,
	modeDescription,
	modeLabel,
	presetBestFor,
	presetDescription,
	presetLabel,
	shellOptions,
	withFeatureState,
} from "@/components/profiles/meta";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";

/** Small segmented control used by profile choices and three-state overrides. */
export function Segmented<T extends string>({
	value,
	options,
	onChange,
	ariaLabel,
	size = "sm",
}: {
	value: T;
	options: { value: T; label: ReactNode; title?: string; disabled?: boolean; tone?: "on" | "off" }[];
	onChange: (value: T) => void;
	ariaLabel?: string;
	size?: "sm" | "md";
}) {
	return (
		<fieldset
			aria-label={ariaLabel}
			className={cn("flex shrink-0 items-center rounded-md border p-0.5", size === "sm" ? "text-[11px]" : "text-xs")}
		>
			{options.map((option) => (
				<button
					key={option.value}
					type="button"
					aria-pressed={value === option.value}
					title={option.title}
					disabled={option.disabled}
					onClick={() => onChange(option.value)}
					className={cn(
						"grow rounded transition-colors disabled:opacity-40",
						size === "sm" ? "px-2 py-0.5" : "px-2.5 py-1",
						value === option.value
							? option.tone === "on"
								? "bg-primary text-primary-foreground"
								: option.tone === "off"
									? "bg-destructive text-destructive-foreground"
									: "bg-muted font-medium text-foreground"
							: "text-muted-foreground hover:text-foreground",
					)}
				>
					{option.label}
				</button>
			))}
		</fieldset>
	);
}

/** Preset cards (single-select in onboarding and switch-preset dialog). */
export function PresetCards({
	presets,
	selected,
	onSelect,
	showAdvanced = true,
}: {
	presets: readonly PresetInfo[];
	selected: string | undefined;
	onSelect: (id: string) => void;
	showAdvanced?: boolean;
}) {
	const { t } = useTranslation();
	const main = presets.filter((preset) => !preset.advanced);
	const advanced = presets.filter((preset) => preset.advanced);
	const card = (preset: PresetInfo) => {
		const on = selected === preset.id;
		const bestFor = presetBestFor(preset, t);
		return (
			<button
				key={preset.id}
				type="button"
				aria-pressed={on}
				onClick={() => onSelect(preset.id)}
				className={cn(
					"group relative flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors",
					on ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-foreground/30 hover:bg-muted/40",
				)}
			>
				<span
					className={cn(
						"absolute top-3 right-3 flex size-4 items-center justify-center rounded-full border",
						on ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/40",
					)}
				>
					{on && <Check className="size-3" />}
				</span>
				<span className="pr-6 text-sm font-medium">{presetLabel(preset, t)}</span>
				<span className="text-xs text-muted-foreground">{presetDescription(preset, t)}</span>
				{bestFor && <span className="mt-1 text-[11px] text-muted-foreground/80">{bestFor}</span>}
			</button>
		);
	};
	return (
		<div className="space-y-3">
			<div className={cn("grid grid-cols-1 gap-2", main.length === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2")}>
				{main.map(card)}
			</div>
			{showAdvanced && advanced.length > 0 && (
				<details className="group/adv">
					<summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">
						{t("profiles.advancedTemplates")}
					</summary>
					<div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">{advanced.map(card)}</div>
				</details>
			)}
		</div>
	);
}

function FieldRow({ label, description, children }: { label: string; description?: ReactNode; children: ReactNode }) {
	return (
		<div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
			<div className="min-w-0 flex-1 basis-40">
				<div className="text-sm">{label}</div>
				{description && <div className="text-xs text-muted-foreground">{description}</div>}
			</div>
			{children}
		</div>
	);
}

function ModeSelector({
	modes,
	value,
	onChange,
}: {
	modes: readonly AgentModeInfo[];
	value: string;
	onChange: (id: string) => void;
}) {
	const { t } = useTranslation();
	const option = (mode: AgentModeInfo) => ({
		value: mode.id,
		title: modeDescription(mode, t),
		label: (
			<span className="flex items-center justify-center gap-1">
				{modeLabel(mode, t)}
				{mode.unsandboxed && (
					<span title={t("presets.unsandboxed")}>
						<ShieldAlert className="size-3 text-amber-700 dark:text-amber-400" aria-label={t("presets.unsandboxed")} />
					</span>
				)}
			</span>
		),
	});
	return (
		<fieldset aria-label={t("profiles.fields.mode")} className="flex min-w-0 flex-col gap-1.5">
			<Segmented size="md" value={value} options={modes.map(option)} onChange={onChange} />
		</fieldset>
	);
}

/** Mode, shell tool and edit tool: the "how it works" choices (D35 item 3). */
export function WorkModeFields({
	draft,
	onChange,
	modes,
	tools,
}: {
	draft: AgentConfigDraft;
	onChange: (patch: Partial<AgentConfigDraft>) => void;
	modes: readonly AgentModeInfo[];
	tools: readonly AvailableToolInfo[];
}) {
	const { t } = useTranslation();
	const mode = modes.find((m) => m.id === draft.mode);
	const owns = Boolean(mode?.ownsTools);
	// Windows confines writes but not the network (D15), so say so next to the shell choice.
	const noNetworkIsolation = useApp((s) => s.environment?.sandbox?.networkIsolation === false);
	const hasPatch = tools.some((tool) => tool.name === "apply_patch");
	return (
		<div className="divide-y">
			{modes.length > 1 && (
				<FieldRow label={t("profiles.fields.mode")} description={mode && modeDescription(mode, t)}>
					<ModeSelector modes={modes} value={draft.mode} onChange={(value) => onChange({ mode: value })} />
				</FieldRow>
			)}
			{isScriptMode(draft.mode) && (
				<FieldRow label={t("profiles.fields.scriptEntry")} description={t("profiles.fields.scriptEntryDescription")}>
					<Segmented
						size="md"
						ariaLabel={t("profiles.fields.scriptEntry")}
						value={draft.scriptEntry}
						options={[
							{ value: "run_code", label: "run_code", title: t("profiles.fields.scriptEntryRunCode") },
							{ value: "exec", label: "exec + wait", title: t("profiles.fields.scriptEntryExec") },
						]}
						onChange={(value) => onChange({ scriptEntry: value })}
					/>
				</FieldRow>
			)}
			{isScriptMode(draft.mode) && (
				<FieldRow label={t("profiles.fields.vmStateMode")} description={t("profiles.fields.vmStateModeDescription")}>
					<Segmented
						size="md"
						ariaLabel={t("profiles.fields.vmStateMode")}
						value={draft.vmStateMode}
						options={[
							{ value: "persistent", label: t("profiles.fields.vmStatePersistent") },
							{ value: "per-call", label: t("profiles.fields.vmStatePerCall") },
						]}
						onChange={(value) => onChange({ vmStateMode: value })}
					/>
				</FieldRow>
			)}
			{mode?.unsandboxed && (
				<div className="my-2.5 flex items-start gap-2 rounded-md bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300">
					<ShieldAlert className="mt-0.5 size-4 shrink-0" />
					<span>{t("settings.presets.unsandboxedWarning")}</span>
				</div>
			)}
			{!owns && (
				<>
					<FieldRow
						label={t("profiles.fields.shell")}
						description={
							noNetworkIsolation
								? `${t("profiles.fields.shellDescription")} ${t("profiles.fields.execNoNetworkIsolation")}`
								: t("profiles.fields.shellDescription")
						}
					>
						<Segmented
							size="md"
							ariaLabel={t("profiles.fields.shell")}
							value={draft.shellTool}
							options={shellOptions(draft.shellTool, t("profiles.fields.none"))}
							onChange={(value) => onChange({ shellTool: value })}
						/>
					</FieldRow>
					<FieldRow label={t("profiles.fields.editTool")} description={t("profiles.fields.editToolDescription")}>
						<Segmented
							size="md"
							ariaLabel={t("profiles.fields.editTool")}
							// "auto" is deprecated and means edit + write (D20, 2026-12-09).
							value={draft.editTool === "auto" ? "edit" : draft.editTool}
							options={[
								{ value: "edit", label: "edit + write" },
								{ value: "apply_patch", label: "apply_patch", disabled: !hasPatch && draft.editTool !== "apply_patch" },
								{ value: "none", label: t("profiles.fields.none") },
							]}
							onChange={(value) => onChange({ editTool: value })}
						/>
					</FieldRow>
				</>
			)}
		</div>
	);
}

/** Three-state feature overrides. `only` limits and orders the rows (e.g. the headline core features). */
/** Each model feature comes from the built-in extension of the same name (`subagents` from `builtin:subagent`). */
function featureExtension(id: string): string {
	return `builtin:${id === "subagents" ? "subagent" : id}`;
}

/** Hides features whose extension is turned off globally (e.g. plan-mode, off by default); unknown counts as on. */
function useEnabledFeatures(features: readonly ModelFeatureInfo[]): readonly ModelFeatureInfo[] {
	const globalExtensions = useSlots((s) => s.globalExtensions);
	if (!globalExtensions) return features;
	return features.filter((f) => globalExtensions.find((x) => x.id === featureExtension(f.id))?.enabled !== false);
}

export function FeatureToggles({
	draft,
	onChange,
	features,
	only,
	ownsTools,
	compact,
}: {
	draft: AgentConfigDraft;
	onChange: (patch: Partial<AgentConfigDraft>) => void;
	features: readonly ModelFeatureInfo[];
	only?: readonly string[];
	ownsTools?: boolean;
	compact?: boolean;
}) {
	const { t } = useTranslation();
	const enabled = useEnabledFeatures(features);
	const list = only
		? only.map((id) => enabled.find((f) => f.id === id)).filter((f): f is ModelFeatureInfo => Boolean(f))
		: enabled;
	if (list.length === 0) return null;
	return (
		<div className="divide-y rounded-md border">
			{list.map((feature) => {
				const yielded = Boolean(ownsTools) && feature.kind === "replacement";
				const description = featureDescription(feature, t);
				const state = featureState(draft.features, feature.id);
				const autoHint =
					feature.category === "core"
						? t("profiles.features.autoCore")
						: feature.inScope === undefined
							? t("settings.presets.featureAutoHint")
							: feature.inScope
								? t("settings.presets.featureAutoOn")
								: t("settings.presets.featureAutoOff");
				return (
					<div key={feature.id} className="flex items-center justify-between gap-3 px-3 py-2">
						<div className={cn("min-w-0", yielded && "opacity-60")}>
							<div className="text-xs font-medium">{featureLabel(feature, t)}</div>
							{!compact && description && <p className="text-[11px] text-muted-foreground">{description}</p>}
							{!compact && (
								<p className="text-[11px] text-muted-foreground/80">
									{yielded ? t("settings.presets.featureYielded") : autoHint}
								</p>
							)}
						</div>
						<Segmented<FeatureState>
							ariaLabel={featureLabel(feature, t)}
							value={yielded ? "off" : state}
							onChange={(next) => onChange({ features: withFeatureState(draft.features, feature.id, next) })}
							options={[
								{ value: "auto", label: t("settings.presets.featureState.auto"), disabled: yielded },
								{ value: "on", label: t("settings.presets.featureState.on"), tone: "on", disabled: yielded },
								{ value: "off", label: t("settings.presets.featureState.off"), tone: "off", disabled: yielded },
							]}
						/>
					</div>
				);
			})}
		</div>
	);
}

/** Vertical step indicator shared by onboarding and the profile wizard. */
export function StepList({
	steps,
	current,
	onSelect,
}: {
	steps: { id: string; label: string; done?: boolean }[];
	current: number;
	onSelect?: (index: number) => void;
}) {
	return (
		<ol className="space-y-1">
			{steps.map((step, index) => {
				const active = index === current;
				return (
					<li key={step.id}>
						<button
							type="button"
							disabled={!onSelect || index > current}
							onClick={() => onSelect?.(index)}
							className={cn(
								"flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm transition-colors disabled:cursor-default",
								active ? "bg-muted font-medium text-foreground" : "text-muted-foreground",
								onSelect && index < current && "hover:text-foreground",
							)}
						>
							<span
								className={cn(
									"flex size-5 shrink-0 items-center justify-center rounded-full border text-[10px] tabular-nums",
									step.done || index < current
										? "border-primary bg-primary text-primary-foreground"
										: active
											? "border-foreground"
											: "border-muted-foreground/40",
								)}
							>
								{step.done || index < current ? <Check className="size-3" /> : index + 1}
							</span>
							<span className="truncate">{step.label}</span>
						</button>
					</li>
				);
			})}
		</ol>
	);
}

/** The switches people look for first (D35): each row is one feature or a group of related features. */
const KEY_FEATURES: {
	id: "subagents" | "webSearch" | "imageGen" | "planMode" | "todo" | "browser" | "ask";
	features: string[];
}[] = [
	{ id: "subagents", features: ["subagents"] },
	{ id: "webSearch", features: ["web-search"] },
	{ id: "imageGen", features: ["codex-imagegen"] },
	{ id: "planMode", features: ["plan-mode"] },
	{ id: "todo", features: ["todo"] },
	{ id: "browser", features: ["browser"] },
	{ id: "ask", features: ["ask"] },
];

/** Plain on/off switches for the key features; the Features tab keeps the full three-state list. */
export function KeyFeatureSwitches({
	draft,
	onChange,
	features,
	ownsTools,
	withAsk,
}: {
	draft: AgentConfigDraft;
	onChange: (patch: Partial<AgentConfigDraft>) => void;
	features: readonly ModelFeatureInfo[];
	ownsTools?: boolean;
	/** Also list "ask" (onboarding shows every built-in extension). */
	withAsk?: boolean;
}) {
	const { t } = useTranslation();
	const enabled = useEnabledFeatures(features);
	const rows = KEY_FEATURES.filter((row) => withAsk || row.id !== "ask")
		.map((row) => ({
			...row,
			members: row.features
				.map((id) => enabled.find((f) => f.id === id))
				.filter((f): f is ModelFeatureInfo => Boolean(f) && !(ownsTools && f?.kind === "replacement")),
		}))
		.filter((row) => row.members.length > 0);
	if (rows.length === 0) return null;
	return (
		<div className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
			{rows.map((row) => {
				const on = row.members.some((f) => featureEffective(f, draft.features));
				const id = `key-feature-${row.id}`;
				return (
					<div key={row.id} className="flex items-center justify-between gap-3 py-2">
						<label htmlFor={id} className="min-w-0">
							<div className="text-sm">{t(`profiles.keyFeatures.${row.id}.label`)}</div>
							<div className="text-[11px] text-muted-foreground">{t(`profiles.keyFeatures.${row.id}.description`)}</div>
						</label>
						<Switch
							id={id}
							checked={on}
							onCheckedChange={(next) => {
								const overrides = { ...draft.features };
								for (const f of row.members) overrides[f.id] = next;
								onChange({ features: overrides });
							}}
						/>
					</div>
				);
			})}
		</div>
	);
}
