import type {
	ModelRef,
	PermissionMode,
	SubagentInfo,
	SubagentMemoryScope,
	SubagentPresetInput,
	SubagentSettings,
} from "@argonium/shared";
import { ChevronDown, Copy, Pencil, Plus, RotateCcw, Trash2 } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { AgentBadge } from "@/components/AgentBadge";
import { ModelCombobox } from "@/components/ModelCombobox";
import { Choice, Group, Loading, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_COLOR_NAMES, agentColor } from "@/lib/agent-color";
import { thinkingPreferenceLabel } from "@/lib/format";
import { useAsyncSubagents } from "@/lib/subagents";
import { canSaveMax, thinkingOptions } from "@/lib/thinking-options";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

const READ_ONLY_TOOLS = ["read", "bash", "grep", "find", "ls"] as const;
const INHERIT_VALUE = "__inherit__";
const CUSTOM_LIST_VALUE = "__custom__";
const NONE_VALUE = "__none__";

const MEMORY_LABEL = { user: "memoryUser", project: "memoryProject", local: "memoryLocal" } as const;

type ToolsMode = "all" | "readonly" | "custom";
type TriState = typeof INHERIT_VALUE | "true" | "false" | typeof CUSTOM_LIST_VALUE;

function isSameToolList(tools: readonly string[] | undefined, expected: readonly string[]): boolean {
	if (!tools || tools.length !== expected.length) return false;
	const set = new Set(tools.map((tool) => tool.toLowerCase()));
	return expected.every((tool) => set.has(tool));
}

function isDisabled(name: string, disabled: readonly string[] | undefined): boolean {
	if (!disabled?.length) return false;
	const key = name.toLowerCase();
	return disabled.some((entry) => entry.toLowerCase() === key);
}

function toTriState(value: boolean | string[] | undefined): TriState {
	if (value === true) return "true";
	if (value === false) return "false";
	if (Array.isArray(value)) return CUSTOM_LIST_VALUE;
	return INHERIT_VALUE;
}

function fromTriState(state: TriState, original: boolean | string[] | undefined): boolean | string[] | undefined {
	if (state === "true") return true;
	if (state === "false") return false;
	if (state === CUSTOM_LIST_VALUE) return original;
	return undefined;
}

type EditorState = { mode: "create"; seed?: SubagentInfo } | { mode: "edit"; agent: SubagentInfo };

type ConfirmState = { kind: "delete" | "reset"; agent: SubagentInfo };

export function SubagentsSection() {
	const { t } = useTranslation();
	const models = useApp((s) => s.models);
	const supportsMax = useApp((s) => canSaveMax(s.connection));
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("subagents"),
	);
	const manageCapable = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("subagents.manage"),
	);
	const customizeCapable = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("subagents.customize"),
	);
	const childLoading = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("subagents.childLoading"),
	);
	const asyncSubagents = useAsyncSubagents();
	const customize = useSettings((s) => s.subagentsCustomize);
	const agentsDir = useSettings((s) => s.subagentsDir);
	const setCustomize = useSettings((s) => s.setSubagentsCustomize);
	const [togglingCustomize, setTogglingCustomize] = useState(false);
	// Backends without the switch keep the old always-editable behavior.
	const locked = customizeCapable && customize !== true;
	const canManage = manageCapable && !locked;
	const settings = useSettings((s) => s.settings);
	const agents = useSettings((s) => s.subagents);
	const subagents = agents?.filter((agent) => !agent.transport);
	const cwd = useSettings((s) => s.cwd);
	const updateArgon = useSettings((s) => s.updateArgon);
	const refreshSubagents = useSettings((s) => s.refreshSubagents);
	const saveSubagent = useSettings((s) => s.saveSubagent);
	const deleteSubagent = useSettings((s) => s.deleteSubagent);

	const [editor, setEditor] = useState<EditorState>();
	const [confirm, setConfirm] = useState<ConfirmState>();
	const [confirming, setConfirming] = useState(false);

	useEffect(() => {
		if (supported) void refreshSubagents();
	}, [supported, refreshSubagents]);

	if (!supported) {
		return <p className="py-8 text-center text-sm text-muted-foreground">{t("settings.subagents.unsupported")}</p>;
	}
	if (!settings) return <Loading />;

	// While locked the backend ignores these settings, so show the defaults it actually uses.
	const current: SubagentSettings = locked ? {} : (settings.argon.subagents ?? {});
	const enableExtensions = current.enableExtensions !== false;
	const enableMcp = current.enableMcp !== false;
	const enableSkills = current.enableSkills !== false;
	const disabledList = current.disabled ?? [];

	const patchSubagents = (patch: Partial<SubagentSettings>) => {
		void updateArgon({ subagents: { ...current, ...patch } });
	};
	// Run settings apply whether or not customization is on, so they patch the stored settings directly.
	const runSettings: SubagentSettings = settings.argon.subagents ?? {};
	const patchRun = (patch: Partial<SubagentSettings>) => {
		void updateArgon({ subagents: { ...runSettings, ...patch } });
	};

	const local = agents?.filter((agent) => agent.transport);
	const setAgentEnabled = (agentName: string, enabled: boolean) => {
		const key = agentName.toLowerCase();
		const filtered = disabledList.filter((entry) => entry.toLowerCase() !== key);
		patchSubagents({ disabled: enabled ? filtered : [...filtered, agentName] });
	};

	const setAgentModel = (agentName: string, model: ModelRef | undefined) => {
		const nextModels = { ...(current.models ?? {}) };
		if (model) nextModels[agentName] = model;
		else delete nextModels[agentName];
		patchSubagents({ models: nextModels });
	};

	const setAgentThinking = (agentName: string, value: string) => {
		const nextThinking = { ...(current.thinking ?? {}) };
		if (value === INHERIT_VALUE) delete nextThinking[agentName];
		else nextThinking[agentName] = value;
		patchSubagents({ thinking: nextThinking });
	};

	const handleConfirm = async () => {
		if (!confirm) return;
		setConfirming(true);
		const ok = await deleteSubagent(confirm.agent.name);
		setConfirming(false);
		if (ok) {
			setConfirm(undefined);
			if (editor?.mode === "edit" && editor.agent.name === confirm.agent.name) {
				setEditor(undefined);
			}
		}
	};

	return (
		<>
			{!!local?.length && (
				<Group title={t("settings.subagents.localTitle")}>
					<p className="py-2 text-xs leading-5 text-muted-foreground">{t("settings.subagents.localHint")}</p>
					{local.map((agent) => {
						const disabled = runSettings.disabledExternal ?? [];
						return (
							<Row
								key={agent.name}
								label={agent.displayName ?? agent.name}
								description={`@${agent.name} · ${agent.transport?.toUpperCase()}`}
							>
								<Switch
									aria-label={t("settings.subagents.toggleEnabled", { name: agent.name })}
									checked={!disabled.includes(agent.name)}
									onCheckedChange={(enabled) =>
										patchRun({
											disabledExternal: enabled
												? disabled.filter((name) => name !== agent.name)
												: [...disabled, agent.name],
										})
									}
								/>
							</Row>
						);
					})}
				</Group>
			)}
			{customizeCapable && (
				<Group title={t("settings.subagents.customizeTitle")}>
					<Row label={t("settings.subagents.customize")} description={t("settings.subagents.customizeDesc")}>
						<Switch
							checked={customize === true}
							disabled={togglingCustomize || customize === undefined}
							onCheckedChange={async (checked) => {
								setTogglingCustomize(true);
								await setCustomize(checked);
								setTogglingCustomize(false);
							}}
						/>
					</Row>
					{customize && agentsDir && (
						<div className="space-y-1 py-3">
							<div className="text-sm">{t("settings.subagents.customizeDir")}</div>
							<code className="block rounded bg-muted px-2 py-1 font-mono text-xs break-all select-all">
								{agentsDir}
							</code>
							<p className="text-xs text-muted-foreground">{t("settings.subagents.customizeDirHint")}</p>
						</div>
					)}
				</Group>
			)}

			{asyncSubagents && (
				<Group title={t("settings.subagents.runTitle")}>
					<Row label={t("settings.subagents.maxConcurrent")} description={t("settings.subagents.maxConcurrentDesc")}>
						<Input
							type="number"
							min={1}
							max={32}
							step={1}
							className="h-8 w-20 text-right tabular-nums"
							aria-label={t("settings.subagents.maxConcurrent")}
							defaultValue={runSettings.maxConcurrent ?? 8}
							key={runSettings.maxConcurrent ?? 8}
							onBlur={(e) => {
								const value = Math.round(Number(e.currentTarget.value));
								if (!Number.isFinite(value) || value < 1 || value > 32) {
									e.currentTarget.value = String(runSettings.maxConcurrent ?? 8);
									return;
								}
								if (value !== (runSettings.maxConcurrent ?? 8)) patchRun({ maxConcurrent: value });
							}}
						/>
					</Row>
					<Row label={t("settings.subagents.inheritContext")} description={t("settings.subagents.inheritContextDesc")}>
						<Choice
							value={runSettings.inheritContext ?? "model"}
							onChange={(value) => patchRun({ inheritContext: value })}
							ariaLabel={t("settings.subagents.inheritContext")}
							options={(["model", "always", "never"] as const).map((value) => ({
								value,
								label: t(`settings.subagents.inheritContextOption.${value}`),
							}))}
						/>
					</Row>
				</Group>
			)}

			{locked && <p className="mb-3 text-xs text-muted-foreground">{t("settings.subagents.customizeOffHint")}</p>}

			<fieldset disabled={locked} className={cn("min-w-0", locked && "opacity-60")}>
				{childLoading && (
					<Group title={t("settings.subagents.defaultsTitle")}>
						<Row
							label={t("settings.subagents.enableExtensions")}
							description={t("settings.subagents.enableExtensionsDesc")}
						>
							<Switch
								checked={enableExtensions}
								onCheckedChange={(checked) => patchSubagents({ enableExtensions: checked })}
							/>
						</Row>
						<Row label={t("settings.subagents.enableMcp")} description={t("settings.subagents.enableMcpDesc")}>
							<Switch checked={enableMcp} onCheckedChange={(checked) => patchSubagents({ enableMcp: checked })} />
						</Row>
						<Row label={t("settings.subagents.enableSkills")} description={t("settings.subagents.enableSkillsDesc")}>
							<Switch checked={enableSkills} onCheckedChange={(checked) => patchSubagents({ enableSkills: checked })} />
						</Row>
					</Group>
				)}

				<section className="mb-6 last:mb-0">
					<div className="mb-2 flex items-center justify-between gap-2">
						<h3 className="text-[13px] font-medium text-muted-foreground">{t("settings.subagents.agentsTitle")}</h3>
						{canManage && (
							<Button type="button" variant="outline" size="sm" onClick={() => setEditor({ mode: "create" })}>
								<Plus className="size-3.5" />
								{t("settings.subagents.newAgent")}
							</Button>
						)}
					</div>

					<div className="divide-y rounded-lg border px-4">
						{subagents === undefined ? (
							<Loading />
						) : subagents.length === 0 ? (
							<p className="py-6 text-center text-sm text-muted-foreground">{t("settings.subagents.empty")}</p>
						) : (
							subagents.map((agent) => {
								const disabled = isDisabled(agent.name, disabledList);
								const isCustomizedBuiltin = Boolean(agent.builtin && agent.source === "user");
								// Backends with the switch export every built-in, so only flag the ones that differ.
								const isModifiedBuiltin = customizeCapable ? Boolean(agent.modified) : isCustomizedBuiltin;
								const isCustomUser = Boolean(!agent.builtin && agent.source === "user");
								const isProject = agent.source === "project";
								const isReadOnlyTools = isSameToolList(agent.tools, READ_ONLY_TOOLS);
								const modelOverride = current.models?.[agent.name];
								const saved = current.thinking?.[agent.name];
								const thinkingOverride = saved ?? INHERIT_VALUE;
								const thinking = thinkingOptions(models, modelOverride ?? agent.model, saved ?? agent.thinking, {
									supportsMax,
								});
								const label = (level: string) => thinkingPreferenceLabel(level, t, supportsMax, thinking.unsupported);
								const inheritThinkingLabel = agent.thinking
									? t("settings.subagents.inheritWith", { value: label(agent.thinking) })
									: t("settings.subagents.inherit");

								return (
									<div
										key={agent.name}
										className={cn("space-y-2.5 py-3.5 transition-opacity", disabled && "opacity-60")}
									>
										<div className="flex items-start justify-between gap-3">
											<div className="min-w-0 flex-1">
												<div className="flex flex-wrap items-center gap-1.5">
													<AgentBadge
														name={agent.name}
														displayName={agent.displayName}
														color={agent.color}
														className="text-sm font-medium"
													/>
													{agent.displayName && (
														<span className="font-mono text-[11px] text-muted-foreground">{agent.name}</span>
													)}
													<span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
														{agent.builtin
															? t("settings.subagents.source.builtin")
															: t(`settings.subagents.source.${agent.source}`)}
													</span>
													{isModifiedBuiltin && (
														<span className="rounded bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">
															{customizeCapable
																? t("settings.subagents.modifiedBadge")
																: t("settings.subagents.customizedBadge")}
														</span>
													)}
													{disabled && (
														<span className="rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">
															{t("settings.subagents.disabledBadge")}
														</span>
													)}
												</div>
												{agent.description && (
													<p className="mt-1 text-xs leading-relaxed text-muted-foreground">{agent.description}</p>
												)}
												<div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] text-muted-foreground">
													<span className="font-mono">
														{!agent.tools
															? t("settings.subagents.allTools")
															: isReadOnlyTools
																? t("settings.subagents.readOnlyTools")
																: agent.tools.join(", ")}
													</span>
													{agent.maxTurns !== undefined && (
														<span>{t("settings.subagents.maxTurnsBadge", { count: agent.maxTurns })}</span>
													)}
													{agent.inheritContext && <span>{t("settings.subagents.inheritContextBadge")}</span>}
													{agent.memory && (
														<span>
															{t("settings.subagents.memoryBadge", {
																scope: t(`settings.subagents.editor.${MEMORY_LABEL[agent.memory]}`),
															})}
														</span>
													)}
													{agent.deny && agent.deny.length > 0 && (
														<span>{t("settings.subagents.denyCountBadge", { count: agent.deny.length })}</span>
													)}
												</div>
												{isProject && canManage && (
													<p className="mt-1 text-[11px] text-muted-foreground">
														{t("settings.subagents.projectReadOnlyHint")}
													</p>
												)}
												{agent.warnings?.map((warning) => (
													<p key={warning} className="mt-1 text-xs text-amber-600 dark:text-amber-400">
														{warning}
													</p>
												))}
											</div>

											<div className="flex shrink-0 items-center gap-1">
												{canManage && !isProject && (
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														title={t("settings.subagents.edit")}
														aria-label={t("settings.subagents.edit")}
														onClick={() => setEditor({ mode: "edit", agent })}
													>
														<Pencil className="size-3.5" />
													</Button>
												)}
												{canManage && (
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														title={t("settings.subagents.duplicate")}
														aria-label={t("settings.subagents.duplicate")}
														onClick={() => setEditor({ mode: "create", seed: agent })}
													>
														<Copy className="size-3.5" />
													</Button>
												)}
												{canManage && isCustomizedBuiltin && (!customizeCapable || agent.modified) && (
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														title={t("settings.subagents.resetBuiltin")}
														aria-label={t("settings.subagents.resetBuiltin")}
														onClick={() => setConfirm({ kind: "reset", agent })}
													>
														<RotateCcw className="size-3.5" />
													</Button>
												)}
												{canManage && isCustomUser && (
													<Button
														type="button"
														variant="ghost"
														size="icon-sm"
														title={t("settings.subagents.delete")}
														aria-label={t("settings.subagents.delete")}
														onClick={() => setConfirm({ kind: "delete", agent })}
													>
														<Trash2 className="size-3.5 text-destructive" />
													</Button>
												)}
												<Switch
													className="ml-1"
													checked={!disabled}
													aria-label={t("settings.subagents.toggleEnabled", { name: agent.name })}
													onCheckedChange={(checked) => setAgentEnabled(agent.name, checked)}
												/>
											</div>
										</div>

										{!disabled && (
											<div className="flex flex-wrap items-center gap-2">
												<div className="flex min-w-0 flex-1 items-center gap-1.5">
													<ModelCombobox
														value={modelOverride}
														onChange={(model) => setAgentModel(agent.name, model)}
														placeholder={
															agent.model
																? t("settings.subagents.inheritWith", { value: agent.model })
																: t("settings.subagents.inheritModel")
														}
														cwd={cwd}
														manageProviders={false}
														align="start"
														className="w-full justify-between"
													/>
													{modelOverride && (
														<Button
															type="button"
															variant="ghost"
															size="icon-sm"
															title={t("settings.subagents.resetOverride")}
															aria-label={t("settings.subagents.resetOverride")}
															onClick={() => setAgentModel(agent.name, undefined)}
														>
															<RotateCcw className="size-3.5" />
														</Button>
													)}
												</div>
												<Choice
													value={thinkingOverride}
													onChange={(value) => setAgentThinking(agent.name, value)}
													ariaLabel={t("settings.subagents.thinkingLabel", { name: agent.name })}
													options={[
														{ value: INHERIT_VALUE, label: inheritThinkingLabel },
														...thinking.levels
															.filter((level) => saved || level !== thinking.unsupported)
															.map((level) => ({
																value: level,
																label: label(level),
																disabled: level === thinking.unsupported,
															})),
													]}
												/>
											</div>
										)}
									</div>
								);
							})
						)}
					</div>
				</section>
			</fieldset>

			{editor && (
				<SubagentEditorDialog
					editor={editor}
					onClose={() => setEditor(undefined)}
					onSave={async (preset) => {
						const ok = await saveSubagent(preset);
						if (ok) setEditor(undefined);
					}}
					onRequestReset={(agent) => setConfirm({ kind: "reset", agent })}
				/>
			)}

			<Dialog open={confirm !== undefined} onOpenChange={(open) => !open && !confirming && setConfirm(undefined)}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>
							{confirm?.kind === "reset"
								? t("settings.subagents.confirmResetTitle", { name: confirm.agent.name })
								: t("settings.subagents.confirmDeleteTitle", { name: confirm?.agent.name ?? "" })}
						</DialogTitle>
						<DialogDescription>
							{confirm?.kind === "reset"
								? t("settings.subagents.confirmResetDesc")
								: t("settings.subagents.confirmDeleteDesc")}
						</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button type="button" variant="outline" disabled={confirming} onClick={() => setConfirm(undefined)}>
							{t("common.cancel")}
						</Button>
						<Button
							type="button"
							variant={confirm?.kind === "delete" ? "destructive" : "default"}
							disabled={confirming}
							onClick={() => void handleConfirm()}
						>
							{confirm?.kind === "reset" ? t("settings.subagents.resetBuiltin") : t("settings.subagents.delete")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

function SubagentEditorDialog({
	editor,
	onClose,
	onSave,
	onRequestReset,
}: {
	editor: EditorState;
	onClose: () => void;
	onSave: (preset: SubagentPresetInput) => Promise<void>;
	onRequestReset: (agent: SubagentInfo) => void;
}) {
	const { t } = useTranslation();
	const source = editor.mode === "edit" ? editor.agent : editor.seed;
	const isBuiltinEdit = editor.mode === "edit" && Boolean(editor.agent.builtin);
	const isCustomizedBuiltin = isBuiltinEdit && editor.agent.source === "user";

	const initialToolsMode: ToolsMode = !source?.tools
		? "all"
		: isSameToolList(source.tools, READ_ONLY_TOOLS)
			? "readonly"
			: "custom";

	const [name, setName] = useState(editor.mode === "edit" ? editor.agent.name : source ? `${source.name}-copy` : "");
	const [description, setDescription] = useState(source?.description ?? "");
	const [displayName, setDisplayName] = useState(source?.displayName ?? "");
	const [color, setColor] = useState(source?.color ?? NONE_VALUE);
	const [memory, setMemory] = useState<string>(source?.memory ?? NONE_VALUE);
	// Keep a color set in the file even when it is not one of the swatches.
	const colorChoices =
		source?.color && !AGENT_COLOR_NAMES.includes(source.color)
			? [...AGENT_COLOR_NAMES, source.color]
			: AGENT_COLOR_NAMES;
	const [systemPrompt, setSystemPrompt] = useState(source?.systemPrompt ?? "");
	const [toolsMode, setToolsMode] = useState<ToolsMode>(initialToolsMode);
	const [customTools, setCustomTools] = useState(
		initialToolsMode === "custom" ? (source?.tools?.join(", ") ?? "") : "",
	);
	const [maxTurns, setMaxTurns] = useState(source?.maxTurns !== undefined ? String(source.maxTurns) : "");
	const [inheritContext, setInheritContext] = useState(Boolean(source?.inheritContext));
	const [permissionMode, setPermissionMode] = useState<string>(source?.permissionMode ?? INHERIT_VALUE);
	const [denyText, setDenyText] = useState(source?.deny?.join("\n") ?? "");
	const [extensionsState, setExtensionsState] = useState<TriState>(toTriState(source?.extensions));
	const [mcpState, setMcpState] = useState<TriState>(toTriState(source?.mcp));
	const [skillsState, setSkillsState] = useState<TriState>(toTriState(source?.skills));
	const [advancedOpen, setAdvancedOpen] = useState(
		Boolean(
			source?.maxTurns !== undefined ||
				source?.inheritContext ||
				source?.permissionMode ||
				source?.deny?.length ||
				source?.extensions !== undefined ||
				source?.mcp !== undefined ||
				source?.skills !== undefined ||
				source?.memory !== undefined,
		),
	);
	const [error, setError] = useState<string>();
	const [saving, setSaving] = useState(false);

	const handleSubmit = async (e: FormEvent) => {
		e.preventDefault();
		const trimmedName = name.trim();
		if (!trimmedName) {
			setError(t("settings.subagents.editor.nameRequired"));
			return;
		}
		let parsedMaxTurns: number | undefined;
		if (maxTurns.trim()) {
			const n = Number(maxTurns.trim());
			if (!Number.isInteger(n) || n <= 0) {
				setError(t("settings.subagents.editor.maxTurnsInvalid"));
				return;
			}
			parsedMaxTurns = n;
		}

		const tools =
			toolsMode === "all"
				? undefined
				: toolsMode === "readonly"
					? [...READ_ONLY_TOOLS]
					: customTools
							.split(",")
							.map((item) => item.trim())
							.filter(Boolean);

		const deny = denyText
			.split(/\r?\n/)
			.map((line) => line.trim())
			.filter(Boolean);

		const preset: SubagentPresetInput = {
			...(editor.mode === "edit" ? { originalName: editor.agent.name } : {}),
			name: trimmedName,
			description: description.trim(),
			...(displayName.trim() ? { displayName: displayName.trim() } : {}),
			...(color !== NONE_VALUE ? { color } : {}),
			...(memory !== NONE_VALUE ? { memory: memory as SubagentMemoryScope } : {}),
			systemPrompt: systemPrompt.trim(),
			...(tools && tools.length > 0 ? { tools } : {}),
			...(deny.length > 0 ? { deny } : {}),
			...(source?.model ? { model: source.model } : {}),
			...(source?.thinking ? { thinking: source.thinking } : {}),
			...(permissionMode === "read-only" || permissionMode === "workspace-write" || permissionMode === "full-access"
				? { permissionMode: permissionMode as PermissionMode }
				: {}),
			...(inheritContext ? { inheritContext: true } : {}),
			...(parsedMaxTurns !== undefined ? { maxTurns: parsedMaxTurns } : {}),
			...(fromTriState(extensionsState, source?.extensions) !== undefined
				? { extensions: fromTriState(extensionsState, source?.extensions) }
				: {}),
			...(mcpState === "true" ? { mcp: true } : mcpState === "false" ? { mcp: false } : {}),
			...(fromTriState(skillsState, source?.skills) !== undefined
				? { skills: fromTriState(skillsState, source?.skills) }
				: {}),
		};

		setError(undefined);
		setSaving(true);
		try {
			await onSave(preset);
		} finally {
			setSaving(false);
		}
	};

	const triStateOptions = (hasCustomList: boolean) => [
		{ value: INHERIT_VALUE, label: t("settings.subagents.editor.overrideInherit") },
		{ value: "true", label: t("settings.subagents.editor.overrideEnable") },
		{ value: "false", label: t("settings.subagents.editor.overrideDisable") },
		...(hasCustomList ? [{ value: CUSTOM_LIST_VALUE, label: t("settings.subagents.editor.toolsCustom") }] : []),
	];

	return (
		<Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
			<DialogContent className="flex max-h-[85vh] flex-col sm:max-w-xl">
				<DialogHeader>
					<DialogTitle>
						{editor.mode === "create"
							? t("settings.subagents.editor.createTitle")
							: t("settings.subagents.editor.editTitle", { name: editor.agent.name })}
					</DialogTitle>
					<DialogDescription>
						{editor.mode === "create"
							? t("settings.subagents.editor.createDesc")
							: isBuiltinEdit
								? t("settings.subagents.editor.editBuiltinDesc")
								: t("settings.subagents.editor.editUserDesc")}
					</DialogDescription>
				</DialogHeader>

				<form onSubmit={(e) => void handleSubmit(e)} className="flex min-h-0 flex-1 flex-col gap-4">
					<div className="min-h-0 flex-1 space-y-4 overflow-y-auto pr-1">
						<div className="space-y-1.5">
							<label htmlFor="subagent-name" className="text-xs font-medium">
								{t("settings.subagents.editor.name")}
							</label>
							<Input
								id="subagent-name"
								value={name}
								disabled={isBuiltinEdit}
								onChange={(e) => setName(e.target.value)}
								placeholder={t("settings.subagents.editor.namePlaceholder")}
								spellCheck={false}
							/>
							{isBuiltinEdit && (
								<p className="text-[11px] text-muted-foreground">{t("settings.subagents.editor.nameBuiltinHint")}</p>
							)}
						</div>

						<div className="space-y-1.5">
							<label htmlFor="subagent-description" className="text-xs font-medium">
								{t("settings.subagents.editor.description")}
							</label>
							<Input
								id="subagent-description"
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								placeholder={t("settings.subagents.editor.descriptionPlaceholder")}
							/>
						</div>

						<div className="grid grid-cols-[1fr_auto] items-end gap-3">
							<div className="space-y-1.5">
								<label htmlFor="subagent-display-name" className="text-xs font-medium">
									{t("settings.subagents.editor.displayName")}
								</label>
								<Input
									id="subagent-display-name"
									value={displayName}
									onChange={(e) => setDisplayName(e.target.value)}
									placeholder={t("settings.subagents.editor.displayNamePlaceholder")}
								/>
							</div>
							<div className="space-y-1.5">
								<span className="text-xs font-medium">{t("settings.subagents.editor.color")}</span>
								<div className="flex h-9 items-center gap-1">
									{[NONE_VALUE, ...colorChoices].map((value) => {
										const bg = value === NONE_VALUE ? undefined : agentColor(value);
										return (
											<button
												key={value}
												type="button"
												title={value === NONE_VALUE ? t("settings.subagents.editor.colorNone") : value}
												aria-label={value === NONE_VALUE ? t("settings.subagents.editor.colorNone") : value}
												aria-pressed={color === value}
												onClick={() => setColor(value)}
												className={cn(
													"size-5 rounded-full border ring-offset-2 ring-offset-background",
													color === value && "ring-2 ring-ring",
													!bg && "bg-[repeating-linear-gradient(135deg,transparent_0_3px,var(--border)_3px_4px)]",
												)}
												style={bg ? { backgroundColor: bg } : undefined}
											/>
										);
									})}
								</div>
							</div>
						</div>

						<div className="space-y-1.5">
							<label htmlFor="subagent-prompt" className="text-xs font-medium">
								{t("settings.subagents.editor.systemPrompt")}
							</label>
							<Textarea
								id="subagent-prompt"
								value={systemPrompt}
								onChange={(e) => setSystemPrompt(e.target.value)}
								placeholder={t("settings.subagents.editor.systemPromptPlaceholder")}
								rows={7}
								className="min-h-36 font-mono text-xs leading-relaxed"
							/>
						</div>

						<div className="space-y-2">
							<div className="flex items-center justify-between gap-4">
								<span className="text-xs font-medium">{t("settings.subagents.editor.toolsMode")}</span>
								<Choice
									value={toolsMode}
									onChange={(value) => setToolsMode(value as ToolsMode)}
									ariaLabel={t("settings.subagents.editor.toolsMode")}
									options={[
										{ value: "all", label: t("settings.subagents.editor.toolsAll") },
										{ value: "readonly", label: t("settings.subagents.editor.toolsReadOnly") },
										{ value: "custom", label: t("settings.subagents.editor.toolsCustom") },
									]}
								/>
							</div>
							{toolsMode === "custom" && (
								<div className="space-y-1">
									<Input
										value={customTools}
										onChange={(e) => setCustomTools(e.target.value)}
										placeholder={t("settings.subagents.editor.toolsCustomPlaceholder")}
										className="font-mono text-xs"
										spellCheck={false}
									/>
									<p className="text-[11px] text-muted-foreground">{t("settings.subagents.editor.toolsCustomHint")}</p>
								</div>
							)}
						</div>

						<Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen}>
							<CollapsibleTrigger asChild>
								<button
									type="button"
									className="flex w-full items-center justify-between rounded-md border px-3 py-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/50 hover:text-foreground"
								>
									<span>{t("settings.subagents.editor.advanced")}</span>
									<ChevronDown className={cn("size-3.5 transition-transform", advancedOpen && "rotate-180")} />
								</button>
							</CollapsibleTrigger>
							<CollapsibleContent className="mt-3 space-y-3 rounded-lg border px-3.5 py-3">
								<div className="flex items-center justify-between gap-4">
									<label htmlFor="subagent-max-turns" className="text-xs font-medium">
										{t("settings.subagents.editor.maxTurns")}
									</label>
									<Input
										id="subagent-max-turns"
										type="number"
										min={1}
										step={1}
										value={maxTurns}
										onChange={(e) => setMaxTurns(e.target.value)}
										placeholder={t("settings.subagents.editor.maxTurnsPlaceholder")}
										className="h-8 w-40 text-xs"
									/>
								</div>

								<div className="flex items-center justify-between gap-4">
									<span className="text-xs font-medium">{t("settings.subagents.editor.permissionMode")}</span>
									<Choice
										value={permissionMode}
										onChange={setPermissionMode}
										ariaLabel={t("settings.subagents.editor.permissionMode")}
										options={[
											{ value: INHERIT_VALUE, label: t("settings.subagents.editor.permissionInherit") },
											{ value: "read-only", label: t("chat.readOnly") },
											{ value: "workspace-write", label: t("chat.workspaceWrite") },
											{ value: "full-access", label: t("chat.fullAccess") },
										]}
									/>
								</div>

								<div className="flex items-center justify-between gap-4">
									<span className="text-xs font-medium">{t("settings.subagents.editor.memory")}</span>
									<Choice
										value={memory}
										onChange={setMemory}
										ariaLabel={t("settings.subagents.editor.memory")}
										options={[
											{ value: NONE_VALUE, label: t("settings.subagents.editor.memoryNone") },
											{ value: "user", label: t("settings.subagents.editor.memoryUser") },
											{ value: "project", label: t("settings.subagents.editor.memoryProject") },
											{ value: "local", label: t("settings.subagents.editor.memoryLocal") },
										]}
									/>
								</div>

								<div className="flex items-center justify-between gap-4">
									<div className="min-w-0">
										<div className="text-xs font-medium">{t("settings.subagents.editor.inheritContext")}</div>
										<div className="text-[11px] text-muted-foreground">
											{t("settings.subagents.editor.inheritContextDesc")}
										</div>
									</div>
									<Switch checked={inheritContext} onCheckedChange={setInheritContext} />
								</div>

								<div className="space-y-1.5">
									<label htmlFor="subagent-deny" className="text-xs font-medium">
										{t("settings.subagents.editor.denyRules")}
									</label>
									<Textarea
										id="subagent-deny"
										value={denyText}
										onChange={(e) => setDenyText(e.target.value)}
										placeholder={t("settings.subagents.editor.denyRulesPlaceholder")}
										rows={3}
										className="font-mono text-xs"
										spellCheck={false}
									/>
									<p className="text-[11px] text-muted-foreground">{t("settings.subagents.editor.denyRulesHint")}</p>
								</div>

								<div className="space-y-2 border-t pt-3">
									<div className="flex items-center justify-between gap-4">
										<span className="text-xs font-medium">{t("settings.subagents.editor.extensionsOverride")}</span>
										<Choice
											value={extensionsState}
											onChange={(v) => setExtensionsState(v as TriState)}
											ariaLabel={t("settings.subagents.editor.extensionsOverride")}
											options={triStateOptions(Array.isArray(source?.extensions))}
										/>
									</div>
									<div className="flex items-center justify-between gap-4">
										<span className="text-xs font-medium">{t("settings.subagents.editor.mcpOverride")}</span>
										<Choice
											value={mcpState}
											onChange={(v) => setMcpState(v as TriState)}
											ariaLabel={t("settings.subagents.editor.mcpOverride")}
											options={triStateOptions(false)}
										/>
									</div>
									<div className="flex items-center justify-between gap-4">
										<span className="text-xs font-medium">{t("settings.subagents.editor.skillsOverride")}</span>
										<Choice
											value={skillsState}
											onChange={(v) => setSkillsState(v as TriState)}
											ariaLabel={t("settings.subagents.editor.skillsOverride")}
											options={triStateOptions(Array.isArray(source?.skills))}
										/>
									</div>
									{(Array.isArray(source?.extensions) || Array.isArray(source?.skills)) && (
										<p className="text-[11px] text-muted-foreground">
											{t("settings.subagents.editor.overrideCustomHint")}
										</p>
									)}
								</div>
							</CollapsibleContent>
						</Collapsible>

						{error && <p className="text-xs text-destructive">{error}</p>}
					</div>

					<DialogFooter className="flex-row items-center justify-between gap-2 border-t pt-3 sm:justify-between">
						<div>
							{isCustomizedBuiltin && editor.mode === "edit" && (
								<Button
									type="button"
									variant="ghost"
									size="sm"
									disabled={saving}
									onClick={() => onRequestReset(editor.agent)}
								>
									<RotateCcw className="size-3.5" />
									{t("settings.subagents.resetBuiltin")}
								</Button>
							)}
						</div>
						<div className="flex items-center gap-2">
							<Button type="button" variant="outline" disabled={saving} onClick={onClose}>
								{t("common.cancel")}
							</Button>
							<Button type="submit" disabled={saving}>
								{saving ? t("settings.subagents.editor.saving") : t("settings.subagents.editor.save")}
							</Button>
						</div>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
