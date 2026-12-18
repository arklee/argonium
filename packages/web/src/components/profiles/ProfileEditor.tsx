import type { AgentConfigInfo, AvailableToolInfo } from "@argonium/shared";
import { ChevronDown, ChevronRight, Lock, RotateCcw, Search, TriangleAlert } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type AgentConfigDraft,
	draftFields,
	draftFromConfig,
	draftFromDefaults,
	draftToConfig,
	featureLabel,
	presetLabel,
} from "@/components/profiles/meta";
import { FeatureToggles, KeyFeatureSwitches, PresetCards, WorkModeFields } from "@/components/profiles/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";

const TABS = ["workMode", "features", "tools", "prompt"] as const;
export type Tab = (typeof TABS)[number];

/** Tools the shell choice owns (decisions D62), listed under it rather than switched one by one. */
const SHELL_TOOLS = new Set([
	"bash",
	"powershell",
	"job_output",
	"job_input",
	"job_list",
	"job_kill",
	"exec_command",
	"write_stdin",
]);

/** Which draft fields each tab owns, for the "changed from preset" dots and per-tab reset. */
const TAB_FIELDS: Record<Tab, (keyof AgentConfigDraft)[]> = {
	workMode: ["mode", "scriptEntry", "vmStateMode", "shellTool", "editTool"],
	features: ["features"],
	tools: ["include", "exclude"],
	prompt: ["slots"],
};

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Inline single-config editor (D44): tabs, per-tool switches, diff-from-preset markers. */
export function AgentConfigEditor({ config }: { config: AgentConfigInfo }) {
	const { t } = useTranslation();
	const presets = useApp((s) => s.presets);
	const modes = useApp((s) => s.agentModes);
	const tools = useApp((s) => s.availableTools);
	const features = useApp((s) => s.presetFeatures);
	const saveAgentConfig = useApp((s) => s.saveAgentConfig);

	const initial = useMemo(() => draftFromConfig(config), [config]);
	// `base` is the stored config the draft is compared with. Every `presets.get` refresh brings a new `config` object;
	// only a change in content moves `base`, and unsaved edits are kept.
	const [base, setBase] = useState<AgentConfigDraft>(initial);
	const [draft, setDraft] = useState<AgentConfigDraft>(initial);
	const [tab, setTab] = useState<Tab>("workMode");
	const [saving, setSaving] = useState(false);

	useEffect(() => {
		if (same(initial, base)) return;
		setDraft((d) => (same(d, base) ? initial : d));
		setBase(initial);
	}, [initial, base]);

	const patch = (next: Partial<AgentConfigDraft>) => setDraft((d) => ({ ...d, ...next }));

	const basePreset = presets.find((p) => p.id === config.presetId);
	const baseline = useMemo(() => (basePreset ? draftFromDefaults(basePreset.defaults) : undefined), [basePreset]);
	const mode = modes.find((m) => m.id === draft.mode);
	const workModeChanged = TAB_FIELDS.workMode.some((key) => !same(draft[key], base[key]));
	const tabChanged = (key: Tab) =>
		baseline ? TAB_FIELDS[key].some((field) => !same(draft[field], baseline[field])) : false;
	const resetTab = (key: Tab) => {
		if (!baseline) return;
		const next: Partial<AgentConfigDraft> = {};
		for (const field of TAB_FIELDS[key]) Object.assign(next, { [field]: structuredClone(baseline[field]) });
		patch(next);
	};
	const dirty = !same(draft, base);

	const save = async () => {
		setSaving(true);
		try {
			await saveAgentConfig(draftToConfig(draft, mode));
		} finally {
			setSaving(false);
		}
	};

	// Drawn flush inside the settings card (no card of its own): the tab bar and save bar span its full width.
	return (
		<div>
			<div className="flex items-center justify-between gap-4 border-b px-4 pt-3">
				<div className="-mb-px flex gap-4 text-sm" role="tablist">
					{TABS.map((key) => (
						<button
							key={key}
							type="button"
							role="tab"
							aria-selected={tab === key}
							onClick={() => setTab(key)}
							className={cn(
								"relative border-b-2 pb-2 transition-colors",
								tab === key
									? "border-foreground font-medium text-foreground"
									: "border-transparent text-muted-foreground hover:text-foreground",
							)}
						>
							{t(`profiles.editor.tabs.${key}`)}
							{tabChanged(key) && (
								<span
									className="absolute -top-0.5 -right-2 size-1.5 rounded-full bg-primary"
									title={t("profiles.editor.changedFromTemplate")}
								/>
							)}
						</button>
					))}
				</div>
				{tabChanged(tab) && (
					<button
						type="button"
						onClick={() => resetTab(tab)}
						className="mb-1.5 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
					>
						<RotateCcw className="size-3" />
						{t("profiles.editor.resetTab")}
					</button>
				)}
			</div>

			<div className="px-4 py-4">
				{tab === "workMode" && <WorkModeFields draft={draft} onChange={patch} modes={modes} tools={tools} />}
				{tab === "features" && (
					<div className="space-y-4">
						<KeyFeatureSwitches draft={draft} onChange={patch} features={features} ownsTools={mode?.ownsTools} />
						<div className="border-t pt-3 text-xs font-medium text-muted-foreground">
							{t("profiles.keyFeatures.all")}
						</div>
						<FeatureToggles draft={draft} onChange={patch} features={features} ownsTools={mode?.ownsTools} />
					</div>
				)}
				{tab === "tools" && <ToolsTab draft={draft} onChange={patch} tools={tools} onGoTo={(key) => setTab(key)} />}
				{tab === "prompt" && <PromptTab draft={draft} onChange={patch} />}
			</div>

			{dirty && (
				<div className="flex items-center justify-between gap-3 rounded-b-lg border-t bg-muted/40 px-4 py-2.5">
					{/* In the save bar, not above the fields: the warning must not push the control just clicked. */}
					{workModeChanged ? (
						<span className="flex min-w-0 items-start gap-1.5 text-xs text-amber-800 dark:text-amber-300">
							<TriangleAlert className="mt-px size-3.5 shrink-0" />
							{t("profiles.editor.workModeWarning")}
						</span>
					) : (
						<span className="text-xs text-muted-foreground">{t("profiles.editor.unsaved")}</span>
					)}
					<div className="flex shrink-0 gap-2">
						<Button variant="outline" size="sm" disabled={saving} onClick={() => setDraft(base)}>
							{t("common.cancel")}
						</Button>
						<Button size="sm" disabled={saving} onClick={() => void save()}>
							{t("common.save")}
						</Button>
					</div>
				</div>
			)}
		</div>
	);
}

/** Dialog to switch/reset the single global config by applying a built-in preset (D44). */
export function ApplyPresetDialog({
	open,
	currentPresetId,
	onOpenChange,
}: {
	open: boolean;
	currentPresetId?: string;
	onOpenChange: (open: boolean) => void;
}) {
	const { t } = useTranslation();
	const presets = useApp((s) => s.presets);
	const modes = useApp((s) => s.agentModes);
	const tools = useApp((s) => s.availableTools);
	const features = useApp((s) => s.presetFeatures);
	const applyPreset = useApp((s) => s.applyPreset);

	const initialId = currentPresetId ?? presets.find((p) => !p.advanced)?.id ?? presets[0]?.id;
	const [presetId, setPresetId] = useState<string | undefined>(initialId);
	const selected = presets.find((p) => p.id === presetId);
	const [draft, setDraft] = useState<AgentConfigDraft | undefined>(() =>
		selected ? draftFromDefaults(selected.defaults) : undefined,
	);
	const [busy, setBusy] = useState(false);

	useEffect(() => {
		if (!open) return;
		const id = currentPresetId ?? presets.find((p) => !p.advanced)?.id ?? presets[0]?.id;
		const next = presets.find((p) => p.id === id);
		setPresetId(id);
		setDraft(next ? draftFromDefaults(next.defaults) : undefined);
	}, [open, currentPresetId, presets]);

	const pick = (id: string) => {
		const preset = presets.find((p) => p.id === id);
		if (!preset) return;
		setPresetId(id);
		setDraft(draftFromDefaults(preset.defaults));
	};
	const patch = (next: Partial<AgentConfigDraft>) => setDraft((d) => (d ? { ...d, ...next } : d));
	const mode = modes.find((m) => m.id === draft?.mode);

	const apply = async () => {
		if (!selected || !draft) return;
		setBusy(true);
		try {
			const overrides = draftFields(draft, mode);
			if (await applyPreset({ presetId: selected.id, overrides })) onOpenChange(false);
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[85vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
				<header className="border-b px-6 py-4">
					<DialogTitle className="text-base">{t("presets.switch.title")}</DialogTitle>
					<DialogDescription className="mt-1 text-xs">{t("presets.switch.description")}</DialogDescription>
				</header>
				<div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 py-4">
					<PresetCards presets={presets} selected={presetId} onSelect={pick} />
					{selected && draft && (
						<div className="space-y-4 rounded-lg border p-4">
							<div className="text-xs font-medium text-muted-foreground">
								{t("presets.switch.customize", { preset: presetLabel(selected, t) })}
							</div>
							<WorkModeFields draft={draft} onChange={patch} modes={modes} tools={tools} />
							<KeyFeatureSwitches draft={draft} onChange={patch} features={features} ownsTools={mode?.ownsTools} />
						</div>
					)}
				</div>
				<footer className="flex items-center justify-between gap-3 border-t px-6 py-3">
					<span className="text-xs text-muted-foreground">{t("presets.switch.warning")}</span>
					<div className="flex gap-2">
						<Button variant="outline" size="sm" disabled={busy} onClick={() => onOpenChange(false)}>
							{t("common.cancel")}
						</Button>
						<Button size="sm" disabled={!selected || !draft || busy} onClick={() => void apply()}>
							{t("presets.switch.apply")}
						</Button>
					</div>
				</footer>
			</DialogContent>
		</Dialog>
	);
}

export function ToolsTab({
	draft,
	onChange,
	tools,
	onGoTo,
}: {
	draft: AgentConfigDraft;
	onChange: (patch: Partial<AgentConfigDraft>) => void;
	tools: readonly AvailableToolInfo[];
	onGoTo: (tab: Tab) => void;
}) {
	const { t } = useTranslation();
	const modes = useApp((s) => s.agentModes);
	const features = useApp((s) => s.presetFeatures);
	const [query, setQuery] = useState("");
	const [changedOnly, setChangedOnly] = useState(false);
	const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
	const mode = modes.find((m) => m.id === draft.mode);
	const required = new Set(mode?.requiredTools ?? []);

	if (mode?.ownsTools) return <p className="text-sm text-muted-foreground">{t("profiles.editor.toolsOwned")}</p>;

	const known = new Set(tools.map((tool) => tool.name));
	const unloaded = [...new Set([...draft.include, ...draft.exclude])]
		.filter((name) => !known.has(name))
		.map((name): AvailableToolInfo => ({ name, description: "", source: "__unloaded__" }));
	const all = [...tools, ...unloaded];

	const changed = (name: string) => draft.include.includes(name) || draft.exclude.includes(name);
	const enabled = (tool: AvailableToolInfo) =>
		draft.include.includes(tool.name) || (tool.defaultActive !== false && !draft.exclude.includes(tool.name));
	const toggle = (tool: AvailableToolInfo, on: boolean) => {
		const byDefault = tool.defaultActive !== false;
		const include = draft.include.filter((x) => x !== tool.name);
		const exclude = draft.exclude.filter((x) => x !== tool.name);
		if (on && !byDefault) include.push(tool.name);
		if (!on && byDefault) exclude.push(tool.name);
		onChange({ include, exclude });
	};

	const q = query.trim().toLowerCase();
	const visible = all.filter(
		(tool) =>
			(!q || tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q)) &&
			(!changedOnly || changed(tool.name)),
	);
	const groups = new Map<string, AvailableToolInfo[]>();
	for (const tool of visible) {
		const key = tool.source || "extension";
		groups.set(key, [...(groups.get(key) ?? []), tool]);
	}
	const groupLabel = (source: string) =>
		source === "__unloaded__"
			? t("settings.presets.unloadedTools")
			: source === "builtin"
				? t("settings.presets.sourceBuiltin")
				: source === "mcp"
					? t("settings.presets.sourceMcp")
					: source;

	return (
		<div className="space-y-3">
			<p className="text-xs text-muted-foreground">{t("profiles.editor.toolsHint")}</p>
			<div className="flex items-center gap-2">
				<div className="relative flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
					<Input
						aria-label={t("profiles.editor.searchTools")}
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("profiles.editor.searchTools")}
						className="h-8 pl-8 text-xs"
					/>
				</div>
				<div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
					<Switch id="pf-changed-only" checked={changedOnly} onCheckedChange={setChangedOnly} />
					<label htmlFor="pf-changed-only">{t("profiles.editor.changedOnly")}</label>
				</div>
			</div>
			{[...groups.entries()].map(([source, list]) => (
				<div key={source}>
					<button
						type="button"
						onClick={() => setCollapsed((c) => ({ ...c, [source]: !c[source] }))}
						className="mb-1.5 flex items-center gap-1 text-[11px] font-medium uppercase tracking-wide text-muted-foreground hover:text-foreground"
					>
						{collapsed[source] ? <ChevronRight className="size-3" /> : <ChevronDown className="size-3" />}
						{groupLabel(source)}
						<span className="font-normal normal-case">({list.length})</span>
					</button>
					{!collapsed[source] && (
						<div className="divide-y rounded-md border">
							{list.map((tool) => {
								const ownerFeature =
									tool.feature && tool.feature !== "edit" ? features.find((f) => f.id === tool.feature) : undefined;
								const controlledBy: { label: string; tab: Tab } | undefined = required.has(tool.name)
									? undefined
									: tool.feature === "edit"
										? { label: t("profiles.fields.editTool"), tab: "workMode" }
										: source === "builtin" && SHELL_TOOLS.has(tool.name)
											? { label: t("profiles.fields.shell"), tab: "workMode" }
											: ownerFeature
												? { label: featureLabel(ownerFeature, t), tab: "features" }
												: undefined;
								return (
									<div key={tool.name} className="flex items-center justify-between gap-3 px-3 py-2">
										<div className="min-w-0">
											<div className="flex items-center gap-1.5">
												<code className="text-xs font-medium">{tool.name}</code>
												{source === "__unloaded__" && (
													<Badge variant="outline" className="text-[10px]">
														{t("settings.presets.notLoaded")}
													</Badge>
												)}
												{changed(tool.name) && <span className="size-1.5 rounded-full bg-primary" />}
											</div>
											{tool.description && (
												<p className="truncate text-[11px] text-muted-foreground">{tool.description}</p>
											)}
										</div>
										{required.has(tool.name) ? (
											<span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
												<Lock className="size-3" />
												{t("settings.presets.requiredByMode")}
											</span>
										) : controlledBy ? (
											<button
												type="button"
												onClick={() => onGoTo(controlledBy.tab)}
												className="shrink-0 text-[11px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
											>
												{t("profiles.editor.controlledBy", { name: controlledBy.label })}
											</button>
										) : (
											<Switch
												aria-label={tool.name}
												checked={enabled(tool)}
												onCheckedChange={(on) => toggle(tool, on)}
											/>
										)}
									</div>
								);
							})}
						</div>
					)}
				</div>
			))}
			{groups.size === 0 && (
				<p className="py-6 text-center text-xs text-muted-foreground">{t("profiles.editor.noTools")}</p>
			)}
		</div>
	);
}

export function PromptTab({
	draft,
	onChange,
}: {
	draft: AgentConfigDraft;
	onChange: (patch: Partial<AgentConfigDraft>) => void;
}) {
	const { t } = useTranslation();
	const modes = useApp((s) => s.agentModes);
	const mode = modes.find((m) => m.id === draft.mode);
	if (!mode || mode.promptSlots.length === 0)
		return <p className="text-sm text-muted-foreground">{t("settings.presets.modeOwnsPrompt")}</p>;
	return (
		<div className="space-y-4">
			{mode.promptSlots.map((slot) => {
				const defaultText = slot.defaultText ?? "";
				const value = draft.slots[slot.id] ?? defaultText;
				const modified = value.trim() !== defaultText.trim();
				const builtinText =
					slot.id === "preamble"
						? [t("settings.presets.slotPreamble"), t("settings.presets.slotPreambleDescription")]
						: slot.id === "rules"
							? [t("settings.presets.slotRules"), t("settings.presets.slotRulesDescription")]
							: slot.id === "append"
								? [t("settings.presets.slotAppend"), t("settings.presets.slotAppendDescription")]
								: undefined;
				const label = builtinText?.[0] ?? slot.label;
				const description = builtinText?.[1] ?? slot.description;
				// Clearing the preamble falls back to the default; clearing any other slot leaves it out.
				const placeholder =
					slot.target === "customPrompt"
						? t("settings.presets.slotPlaceholder")
						: t("settings.presets.slotPlaceholderNone");
				return (
					<div key={slot.id} className="space-y-1">
						<div className="flex items-center justify-between gap-2">
							<span className="text-xs font-medium">{label}</span>
							{modified && (
								<button
									type="button"
									onClick={() => {
										const slots = { ...draft.slots };
										delete slots[slot.id];
										onChange({ slots });
									}}
									className="text-[11px] text-muted-foreground hover:text-foreground"
								>
									{t("settings.presets.resetSlot")}
								</button>
							)}
						</div>
						{description && <p className="text-xs text-muted-foreground">{description}</p>}
						<Textarea
							aria-label={label}
							rows={slot.target === "customPrompt" && defaultText ? 8 : 3}
							value={value}
							onChange={(e) => onChange({ slots: { ...draft.slots, [slot.id]: e.target.value } })}
							placeholder={placeholder}
							className="font-mono text-xs"
						/>
					</div>
				);
			})}
		</div>
	);
}
