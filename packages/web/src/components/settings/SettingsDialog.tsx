import type {
	Capability,
	ModelRef,
	PermissionRule,
	PiSettings,
	ProjectPiSettings,
	ProxySetting,
	ProxyStatus,
	SettingsConfigTarget,
	WindowsShellSetting,
} from "@argonium/shared";
import {
	Archive,
	Blocks,
	FileJson,
	FolderInput,
	FolderTree,
	Info,
	KeyRound,
	type LucideIcon,
	MessageSquareText,
	MonitorSmartphone,
	Palette,
	Puzzle,
	RotateCcw,
	Search,
	ShieldCheck,
	SlidersHorizontal,
	Sparkles,
	Store,
	Trash2,
	Users,
	X,
} from "lucide-react";
import { type ComponentType, type ReactNode, useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ModelCombobox } from "@/components/ModelCombobox";
import { showSetupGuide } from "@/components/Onboarding";
import { AgentEnvironmentRows } from "@/components/settings/AgentEnvironmentRows";
import { AiServicesSection } from "@/components/settings/AiServicesSection";
import { ArchivedSection } from "@/components/settings/ArchivedSection";
import { BrowserSettingsGroup } from "@/components/settings/BrowserSettingsGroup";
import { CodemodeSwitch } from "@/components/settings/CodemodeSwitch";
import { ColorSchemeGroup } from "@/components/settings/ColorSchemePicker";
import { DesktopUpdatesGroup } from "@/components/settings/DesktopUpdatesGroup";
import { DevicesSection } from "@/components/settings/DevicesSection";
import { EnabledModelsEditor, enabledModelsSummary } from "@/components/settings/EnabledModelsEditor";
import { ExtensionsSection } from "@/components/settings/ExtensionsSection";
import { FontInput } from "@/components/settings/FontPicker";
import { SettingsJsonEditor } from "@/components/settings/ModelsJsonEditor";
import { NotificationSettingsGroup } from "@/components/settings/NotificationSettingsGroup";
import { OverlaySettingsGroup } from "@/components/settings/OverlaySettingsGroup";
import { PeopleSection } from "@/components/settings/PeopleSection";
import { PluginsSection, usePluginUpdateCount } from "@/components/settings/PluginsSection";
import { PresetsSection } from "@/components/settings/PresetsSection";
import { ProvidersSection } from "@/components/settings/ProvidersSection";
import { Choice, Group, Loading, Row, ScopeSwitch } from "@/components/settings/parts";
import { ResourcesSection } from "@/components/settings/ResourcesSection";
import { SearchToolsSection } from "@/components/settings/SearchToolsSection";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getLanguagePreference, type LanguagePreference, setLanguagePreference, t } from "@/i18n";
import { desktopWindowBridge, useDesktopWindow } from "@/lib/desktop-window";
import { FONT_ROLES } from "@/lib/fonts";
import { basename, displayPath, thinkingPreferenceLabel } from "@/lib/format";
import { usePredictionSetting } from "@/lib/prompt-prediction";
import { setThemePreference, type ThemePreference, useThemePreference } from "@/lib/theme";
import { canSaveMax, thinkingOptions } from "@/lib/thinking-options";
import { levels, setToolLevel, useToolLevel } from "@/lib/transcript/tool-level";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import type { SlotIcon } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { useIsCreator } from "@/stores/users";
import { PermissionSettings } from "./PermissionSettings";

/**
 * The dialog's own sections. Slot sections (decisions D28) sort among them by `order`, which also
 * picks their group in the sidebar (see `groupOf`).
 */
type FixedSectionId =
	| "aiServices"
	| "general"
	| "presets"
	| "appearance"
	| "conversation"
	| "accounts"
	| "plugins"
	| "permissions"
	| "extensions"
	| "resources"
	| "archived"
	| "people"
	| "devices"
	| "about";
/** `requires`: shown only when the backend advertises this capability (a gateway without the feature has no page). */
const FIXED_SECTIONS: {
	id: FixedSectionId;
	order: number;
	icon: LucideIcon;
	component: ComponentType;
	requires?: string;
}[] = [
	{ id: "general", order: 10, icon: SlidersHorizontal, component: GeneralSection },
	{ id: "appearance", order: 20, icon: Palette, component: AppearanceSection },
	{ id: "conversation", order: 25, icon: MessageSquareText, component: ConversationSettings },
	{ id: "aiServices", order: 28, icon: Sparkles, component: AiServicesSection, requires: "aiServices" },
	{ id: "accounts", order: 30, icon: KeyRound, component: ProvidersSection },
	{ id: "plugins", order: 40, icon: Store, component: PluginsSection, requires: "plugins" },
	{ id: "presets", order: 50, icon: Blocks, component: PresetsSection, requires: "presets" },
	{ id: "permissions", order: 60, icon: ShieldCheck, component: PermissionsSection },
	{ id: "extensions", order: 70, icon: Puzzle, component: ExtensionsSection, requires: "extensions" },
	{ id: "resources", order: 80, icon: FolderTree, component: ResourcesSection, requires: "resources" },
	{ id: "archived", order: 90, icon: Archive, component: ArchivedSection },
	{ id: "people", order: 94, icon: Users, component: PeopleSection, requires: "users" },
	{ id: "devices", order: 95, icon: MonitorSmartphone, component: DevicesSection },
	{ id: "about", order: 100, icon: Info, component: AboutSection },
];

type SectionGroup = "app" | "models" | "agent" | "capabilities" | "other";
const GROUPS: SectionGroup[] = ["app", "models", "agent", "capabilities", "other"];

/**
 * Sidebar group by `order`: app < 30 ≤ models < 50 ≤ agent < 70 ≤ capabilities < 90 ≤ other < 1000.
 * Extension sections (1000 and up) end the capabilities group.
 */
function groupOf(order: number): SectionGroup {
	if (order >= 1000) return "capabilities";
	if (order < 30) return "app";
	if (order < 50) return "models";
	if (order < 70) return "agent";
	if (order < 90) return "capabilities";
	return "other";
}

interface ShownSection {
	id: string;
	group: SectionGroup;
	icon: SlotIcon;
	title: string;
	description: string;
	component: ComponentType;
}

function useSections(): ShownSection[] {
	const { t } = useTranslation();
	const slots = useSlot("settings.section", "global");
	const capabilities = useApp((s) => (s.connection?.status === "connected" ? s.connection.capabilities : undefined));
	const restricted = capabilities?.includes("collaboration.roles") && !capabilities.includes("collaboration.owner");
	const fixed = FIXED_SECTIONS.filter(
		(x) => !restricted || ["appearance", "permissions", "archived", "people", "devices", "about"].includes(x.id),
	)
		.filter((x) => !x.requires || capabilities?.includes(x.requires))
		.map((x) => ({
			order: x.order,
			group: groupOf(x.order),
			id: x.id,
			icon: x.icon,
			title: t(`settings.${x.id}.title`),
			description: t(`settings.${x.id}.description`),
			component: x.component,
		}));
	const added = (restricted ? [] : slots)
		.filter((x) => !FIXED_SECTIONS.some((f) => f.id === (x.id as FixedSectionId)))
		.filter((x) => x.id !== "mcp" || capabilities?.includes("mcp"))
		.map((x) => ({
			order: x.order ?? 1000,
			group: groupOf(x.order ?? 1000),
			id: x.id,
			icon: x.icon,
			title: x.title(t),
			description: x.description(t),
			component: x.component,
		}));
	return [...fixed, ...added].sort((a, b) => GROUPS.indexOf(a.group) - GROUPS.indexOf(b.group) || a.order - b.order);
}

const SECTION_KEYWORDS: Readonly<Record<string, string>> = {
	general:
		"default model thinking proxy network shell bash notification compact retry images codemode script 代理 网络 通知 压缩 思考 默认模型 脚本",
	appearance: "language theme dark light font color scheme 主题 深色 浅色 字体 配色 语言",
	conversation: "tool detail compact description predictions 工具 详略 对话 说明 预测 补全",
	accounts: "provider openai anthropic google api key oauth base url 供应商 兼容接口 账号 密钥 登录 模型",
	aiServices: "search voice dictation image tts live skydive 联网搜索 语音 听写 图像生成 屏幕",
	plugins: "plugin marketplace account checkin 插件 商店 账号 登录 签到",
	presets: "preset system prompt 预设 提示词",
	permissions: "permission sandbox rule domain allow deny 权限 沙箱 规则 域名",
	subagents: "subagent agent prompt concurrent 子代理 并发",
	mcp: "mcp server stdio http 服务器",
	extensions: "extension package npm git 扩展 插件包",
	resources: "skill prompt template AGENTS.md 技能 模板",
	archived: "archive session 归档 会话",
	people: "member invite role 成员 邀请 权限",
	devices: "device token pair 设备 配对",
	about: "version update onboarding gateway 版本 更新 引导",
};

export function SettingsContent() {
	const { t } = useTranslation();
	const section = useSettings((s) => s.section);
	const setSection = useSettings((s) => s.setSection);
	const [filter, setFilter] = useState("");
	const sections = useSections();
	const needle = filter.trim().toLowerCase();
	const visibleSections = needle
		? sections.filter((s) =>
				[s.title, s.description, s.id, SECTION_KEYWORDS[s.id] ?? ""].some((text) =>
					text.toLowerCase().includes(needle),
				),
			)
		: sections;
	const current =
		visibleSections.find((x) => x.id === section) ??
		visibleSections[0] ??
		sections.find((x) => x.id === section) ??
		sections[0];
	const Content = current?.component;
	const pluginUpdates = usePluginUpdateCount();

	return (
		<>
			<nav className="flex w-13 shrink-0 flex-col overflow-y-auto border-r border-border/70 bg-sidebar/85 px-2 py-3.5 sm:w-[224px] sm:px-3">
				<div className="max-sm:sr-only px-2.5 pt-0.5 pb-2 text-[14px] font-semibold tracking-tight text-foreground">
					{t("settings.title")}
				</div>
				<div className="relative mb-2 px-1 max-sm:hidden">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground/75" />
					<input
						type="text"
						value={filter}
						onChange={(e) => setFilter(e.target.value)}
						onKeyDown={(e) => {
							if (!e.nativeEvent.isComposing && e.key === "Escape" && filter) {
								e.preventDefault();
								e.stopPropagation();
								setFilter("");
							} else if (!e.nativeEvent.isComposing && e.key === "Enter" && visibleSections[0]) {
								setSection(visibleSections[0].id);
							}
						}}
						placeholder={t("settings.filterPlaceholder")}
						aria-label={t("settings.filterPlaceholder")}
						className="h-7.5 w-full rounded-lg bg-foreground/[0.045] pr-6 pl-7 text-[12.5px] text-foreground ring-1 ring-inset ring-foreground/[0.06] outline-none transition-colors placeholder:text-muted-foreground/70 hover:bg-foreground/[0.065] focus:bg-background focus:ring-foreground/20"
					/>
					{filter && (
						<button
							type="button"
							aria-label={t("settings.clearFilter")}
							onClick={() => setFilter("")}
							className="absolute top-1/2 right-2 flex size-4.5 -translate-y-1/2 items-center justify-center rounded text-muted-foreground/70 hover:bg-foreground/[0.08] hover:text-foreground"
						>
							<X className="size-3" />
						</button>
					)}
				</div>
				{visibleSections.length === 0 && (
					<p className="max-sm:hidden px-2.5 py-6 text-center text-xs text-muted-foreground">
						{t("settings.noMatchingSections")}
					</p>
				)}
				{GROUPS.map((group) => ({ group, items: visibleSections.filter((x) => x.group === group) }))
					.filter((g) => g.items.length > 0)
					.map(({ group, items }, groupIndex) => (
						<div key={group} className={cn("flex flex-col gap-0.5", groupIndex === 0 ? "mt-1" : "mt-3.5")}>
							{groupIndex > 0 && <div className="mx-2 my-1 border-t border-border/60 sm:hidden" />}
							<div className="max-sm:hidden px-2.5 pb-1 text-[11px] font-medium tracking-wide text-muted-foreground/75">
								{t(`settings.groups.${group}`)}
							</div>
							{items.map(({ id, icon: Icon, title }) => {
								const active = id === current?.id;
								return (
									<button
										key={id}
										type="button"
										title={title}
										onClick={() => setSection(id)}
										aria-current={active ? "page" : undefined}
										className={cn(
											"group/nav flex h-8 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50",
											active
												? "bg-foreground/[0.08] font-medium text-foreground hover:bg-foreground/[0.08] dark:bg-white/[0.1]"
												: "text-muted-foreground hover:bg-foreground/[0.05] hover:text-foreground",
										)}
									>
										<Icon
											className={cn(
												"size-4 shrink-0 transition-colors",
												active ? "text-foreground" : "text-muted-foreground/80 group-hover/nav:text-foreground",
											)}
										/>
										<span className="flex-1 truncate max-sm:sr-only">{title}</span>
										{id === "plugins" && pluginUpdates > 0 && (
											<span
												className="size-1.5 rounded-full bg-primary"
												title={t("settings.plugins.updatesFound", { count: pluginUpdates })}
											/>
										)}
									</button>
								);
							})}
						</div>
					))}
			</nav>
			<div className="flex min-w-0 flex-1 flex-col">
				<div className="min-h-0 flex-1 overflow-y-auto">
					<div className="mx-auto max-w-[660px] px-5 pt-8 pb-12 sm:px-9">
						<header className="mb-6 border-b border-border/60 pr-8 pb-4">
							<h2 className="text-[19px] leading-6 font-semibold tracking-tight">{current?.title}</h2>
							<DialogDescription className="mt-1 text-[13px] leading-5">{current?.description}</DialogDescription>
						</header>
						{Content && <Content key={current.id} />}
					</div>
				</div>
			</div>
		</>
	);
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

/** The pi settings of the scope the dialog edits: global, or the project's file over the global values. */
function useScopedPi() {
	const scope = useSettings((s) => s.scope);
	const settings = useSettings((s) => s.settings);
	const updatePi = useSettings((s) => s.updatePi);
	const updateProject = useSettings((s) => s.updateProject);
	const project = scope === "project" ? settings?.project : undefined;
	const values: PiSettings | undefined = settings && (project ? { ...settings.pi, ...project.values } : settings.pi);
	return {
		project,
		values,
		overridden: (key: keyof ProjectPiSettings) => project !== undefined && key in project.values,
		update: (patch: Partial<ProjectPiSettings>) => (project ? updateProject(patch) : updatePi(patch)),
		reset: (key: keyof ProjectPiSettings) => updateProject({}, [key]),
	};
}

/** A pi settings row that, in project scope, marks project overrides and can reset them to the global value. */
function ScopedRow({
	settingKey,
	label,
	description,
	children,
}: {
	settingKey: keyof ProjectPiSettings;
	label: string;
	description?: string;
	children: ReactNode;
}) {
	const { overridden, reset } = useScopedPi();
	return (
		<OverrideRow
			label={label}
			description={description}
			isSet={overridden(settingKey)}
			onReset={() => void reset(settingKey)}
		>
			{children}
		</OverrideRow>
	);
}

/** A row whose value may be set for the project (marked, with a button back to the global value). */
export function OverrideRow({
	label,
	description,
	isSet,
	onReset,
	children,
}: {
	label: string;
	description?: string;
	isSet: boolean;
	onReset(): void;
	children: ReactNode;
}) {
	const { t } = useTranslation();
	return (
		<Row
			label={label}
			description={
				isSet ? (
					<>
						{description}
						<span className="mt-0.5 flex items-center gap-1 text-primary">
							<span className="size-1.5 rounded-full bg-primary" />
							{t("settings.general.setForProject")}
						</span>
					</>
				) : (
					description
				)
			}
		>
			{children}
			{isSet && (
				<Button
					variant="ghost"
					size="icon-xs"
					className="ml-1 text-muted-foreground"
					aria-label={t("settings.general.useGlobal")}
					title={t("settings.general.useGlobal")}
					onClick={onReset}
				>
					<RotateCcw />
				</Button>
			)}
		</Row>
	);
}

type BooleanSetting = "compaction" | "retry" | "enableSkillCommands" | "imageAutoResize" | "blockImages";

function Toggle({ settingKey }: { settingKey: BooleanSetting }) {
	const { values, update } = useScopedPi();
	return (
		<Switch
			checked={values?.[settingKey] === true}
			onCheckedChange={(checked) => void update({ [settingKey]: checked })}
		/>
	);
}

/** A text setting saved on blur or Enter. */
function TextSetting({
	value,
	placeholder,
	onSave,
	disabled,
}: {
	value: string | undefined;
	placeholder?: string;
	onSave: (value: string) => void;
	disabled?: boolean;
}) {
	const [draft, setDraft] = useState(value ?? "");
	useEffect(() => setDraft(value ?? ""), [value]);
	const commit = () => {
		if (draft.trim() !== (value ?? "")) onSave(draft.trim());
	};
	return (
		<Input
			value={draft}
			placeholder={placeholder}
			disabled={disabled}
			onChange={(e) => setDraft(e.target.value)}
			onBlur={commit}
			onKeyDown={(e) => {
				if (e.key === "Enter" && !e.nativeEvent.isComposing) commit();
			}}
			className="h-8 w-64 font-mono text-xs"
		/>
	);
}

// ---------------------------------------------------------------------------
// General
// ---------------------------------------------------------------------------

/** Where folderless sessions' folders go (decisions D53); a backend path, validated by the backend. */
function FolderlessRootRow() {
	const { t } = useTranslation();
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("sessions.folderless"),
	);
	const defaultRoot = useApp((s) => s.environment?.folderlessDefaultRoot);
	const value = useSettings((s) => s.settings?.argon.folderlessRoot);
	const updateArgon = useSettings((s) => s.updateArgon);
	if (!supported) return null;
	return (
		<Row label={t("settings.general.folderlessRoot")} description={t("settings.general.folderlessRootDescription")}>
			<TextSetting
				value={value}
				placeholder={defaultRoot}
				onSave={(folderlessRoot) => void updateArgon({ folderlessRoot })}
			/>
		</Row>
	);
}

/** The backend's Windows shell choice, or undefined when the backend is not Windows or predates the setting. */
function useWindowsShell() {
	const windows = useApp((s) => s.environment?.platform === "win32");
	const argon = useSettings((s) => s.settings?.argon);
	if (!windows || argon?.windowsShell === undefined) return undefined;
	return { choice: argon.windowsShell, resolved: argon.windowsShellResolved };
}

/** Which shell runs the model's commands on a Windows backend (global only). */
function WindowsShellRow() {
	const { t } = useTranslation();
	const shell = useWindowsShell();
	const updateArgon = useSettings((s) => s.updateArgon);
	if (!shell) return null;
	const name = (kind: "bash" | "powershell") =>
		kind === "bash" ? t("settings.general.windowsShellBash") : t("settings.general.windowsShellPowerShell");
	const options: { value: WindowsShellSetting; label: string }[] = [
		{
			value: "auto",
			label: shell.resolved
				? t("settings.general.windowsShellAutoResolved", { shell: name(shell.resolved) })
				: t("settings.general.windowsShellAuto"),
		},
		{ value: "bash", label: name("bash") },
		{ value: "powershell", label: name("powershell") },
	];
	return (
		<Row label={t("settings.general.windowsShell")} description={t("settings.general.windowsShellDescription")}>
			<Choice value={shell.choice} options={options} onChange={(windowsShell) => void updateArgon({ windowsShell })} />
		</Row>
	);
}

/** Global Plan Mode toggle (decisions D50); only shown when the backend advertises the capability. */
function PlanModeRow() {
	const { t } = useTranslation();
	const planModeSupported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("planMode"),
	);
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	if (!planModeSupported || !argon) return null;
	return (
		<Row label={t("settings.planMode.enable")} description={t("settings.planMode.enableDescription")}>
			<Switch
				checked={argon.planMode?.enabled !== false}
				onCheckedChange={(checked) => void updateArgon({ planMode: { enabled: checked } })}
			/>
		</Row>
	);
}

function DefaultModel() {
	const { t } = useTranslation();
	const models = useApp((s) => s.models);
	const value = useSettings((s) => s.settings?.pi.defaultModel);
	const updatePi = useSettings((s) => s.updatePi);
	const show = useSettings((s) => s.setSection);
	if (models.length === 0) {
		return (
			<Button variant="outline" size="sm" onClick={() => show("accounts")}>
				{t("settings.general.connectProvider")}
			</Button>
		);
	}
	return (
		<ModelCombobox
			value={value}
			placeholder={t("settings.general.notSet")}
			onChange={(defaultModel) => void updatePi({ defaultModel })}
			manageProviders={false}
			className="max-w-64 rounded-lg text-[13.5px] hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06]"
		/>
	);
}

function EnabledModels() {
	const { t } = useTranslation();
	const { values, update } = useScopedPi();
	const [editing, setEditing] = useState(false);
	const patterns = values?.enabledModels ?? [];
	return (
		<>
			<Button variant="outline" size="sm" onClick={() => setEditing(true)}>
				{enabledModelsSummary(patterns, t)}
			</Button>
			<EnabledModelsEditor
				open={editing}
				onOpenChange={setEditing}
				patterns={patterns}
				onChange={(enabledModels) => void update({ enabledModels })}
			/>
		</>
	);
}

/** Where project settings are saved, and why they might not apply. */
function ProjectScopeNote() {
	const { t } = useTranslation();
	const homeDir = useApp((s) => s.environment?.homeDir);
	const { project } = useScopedPi();
	if (!project) return null;
	return (
		<div className="mb-5 space-y-2 text-xs text-muted-foreground">
			<p>
				<Trans
					t={t}
					i18nKey="settings.general.projectFile"
					shouldUnescape
					tOptions={{ interpolation: { escapeValue: true } }}
					values={{ path: displayPath(project.path, homeDir) }}
					components={{ path: <code className="font-mono break-all" /> }}
				/>
			</p>
			<p>{t("settings.general.projectPrivate")}</p>
			{!project.trusted && (
				<p className="rounded-md bg-amber-500/10 px-3 py-2 text-amber-800 dark:text-amber-300">
					{t("settings.general.projectUntrusted")}
				</p>
			)}
			{project.error && (
				<p className="rounded-md bg-destructive/10 px-3 py-2 text-destructive">
					{t("settings.general.projectInvalid", { error: project.error })}
				</p>
			)}
		</div>
	);
}

function ProjectAliasGroup({ cwd }: { cwd: string }) {
	const { t } = useTranslation();
	const alias = useApp((s) => s.projects.find((p) => p.cwd === cwd)?.name);
	const updateProject = useApp((s) => s.updateProject);
	return (
		<Group title={t("settings.general.scopeProject")}>
			<Row label={t("settings.general.projectName")} description={t("settings.general.projectNameDescription")}>
				<TextSetting
					value={alias}
					placeholder={basename(cwd) || cwd}
					onSave={(name) => void updateProject({ cwd, name })}
				/>
			</Row>
		</Group>
	);
}

function GeneralSection() {
	const { t } = useTranslation();
	const scope = useSettings((s) => s.scope);
	const cwd = useSettings((s) => s.cwd);
	const [jsonOpen, setJsonOpen] = useState(false);
	const rawEditor = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("config.text"),
	);
	const target: SettingsConfigTarget = scope === "project" && cwd ? { scope: "project", cwd } : { scope: "global" };
	return (
		<>
			<ScopeSwitch />
			{rawEditor && (
				<div className="mb-4 flex justify-end">
					<Button
						variant="ghost"
						size="sm"
						onClick={() => setJsonOpen(true)}
						title={t("settings.general.editJsonHint")}
					>
						<FileJson />
						settings.json
					</Button>
				</div>
			)}
			{scope === "project" && cwd && <ProjectAliasGroup cwd={cwd} />}
			{scope === "project" && <ProjectScopeNote />}
			<GeneralDefaults />
			{scope === "global" && <NotificationSettingsGroup />}
			{scope === "global" && <OverlaySettingsGroup />}
			<SettingsJsonEditor
				open={jsonOpen}
				onOpenChange={setJsonOpen}
				target={target}
				onSaved={() => void useSettings.getState().refreshSettings()}
			/>
		</>
	);
}

function AppearanceSection() {
	const { t } = useTranslation();
	const [preference, setPreference] = useState(getLanguagePreference);
	const theme = useThemePreference();

	return (
		<>
			<Group title={t("settings.general.appearance")}>
				<Row label={t("settings.general.language")}>
					<Choice<LanguagePreference>
						ariaLabel={t("settings.general.language")}
						value={preference}
						options={[
							{ value: "system", label: t("settings.general.systemLanguage") },
							{ value: "en", label: t("settings.general.english") },
							{ value: "zh-CN", label: t("settings.general.simplifiedChinese") },
						]}
						onChange={(value) => {
							setPreference(value);
							void setLanguagePreference(value);
						}}
					/>
				</Row>
				<Row label={t("settings.general.theme")}>
					<Choice<ThemePreference>
						ariaLabel={t("settings.general.theme")}
						value={theme}
						options={[
							{ value: "system", label: t("settings.general.themeSystem") },
							{ value: "light", label: t("settings.general.themeLight") },
							{ value: "dark", label: t("settings.general.themeDark") },
						]}
						onChange={setThemePreference}
					/>
				</Row>
				{FONT_ROLES.map((role) => (
					<Row
						key={role}
						label={t(`settings.general.font.${role}`)}
						description={t(`settings.general.fontDescription.${role}`)}
					>
						<FontInput role={role} />
					</Row>
				))}
			</Group>
			<LinuxWindowGroup />
			<ColorSchemeGroup />
		</>
	);
}

/** Linux-only window chrome and background behaviour (decisions D40). */
function LinuxWindowGroup() {
	const { t } = useTranslation();
	const state = useDesktopWindow();
	const bridge = desktopWindowBridge();
	const [saving, setSaving] = useState(false);
	if (!bridge || !state) return null;
	const keep = state.keepInBackgroundExplicit ? (state.keepInBackground ? "on" : "off") : "auto";
	return (
		<Group title={t("settings.general.windowGroup")}>
			<Row label={t("settings.general.systemTitleBar")} description={t("settings.general.systemTitleBarDescription")}>
				<Switch
					aria-label={t("settings.general.systemTitleBar")}
					checked={state.systemTitleBar}
					disabled={saving}
					onCheckedChange={async (checked) => {
						setSaving(true);
						try {
							await bridge.setPreferences({ systemTitleBar: checked });
						} catch (error) {
							toast.error(String(error));
						} finally {
							setSaving(false);
						}
					}}
				/>
			</Row>
			{state.keepInBackground !== undefined && (
				<Row
					label={t("settings.general.keepInBackground")}
					description={
						state.keepInBackground && !state.trayAvailable
							? t("settings.general.keepInBackgroundNoTray")
							: state.trayAvailable
								? t("settings.general.keepInBackgroundTray")
								: undefined
					}
				>
					<Choice<"auto" | "on" | "off">
						ariaLabel={t("settings.general.keepInBackground")}
						value={keep}
						options={[
							{ value: "auto", label: t("settings.general.keepInBackgroundFollow") },
							{ value: "on", label: t("settings.general.keepInBackgroundOn") },
							{ value: "off", label: t("settings.general.keepInBackgroundOff") },
						]}
						onChange={(value) =>
							void bridge.setPreferences({ keepInBackground: value === "auto" ? null : value === "on" })
						}
					/>
				</Row>
			)}
		</Group>
	);
}

function ConversationSettings() {
	const { t } = useTranslation();
	const { enabled, setEnabled } = usePredictionSetting();
	return (
		<>
			<Group title={t("composer.input")}>
				<Row label={t("composer.predict")} description={t("composer.predictHint")}>
					<Switch checked={enabled} aria-label={t("composer.predict")} onCheckedChange={setEnabled} />
				</Row>
			</Group>
			<ToolSettings />
		</>
	);
}

function ToolSettings() {
	const { t } = useTranslation();
	const level = useToolLevel();
	const policy = useSettings((s) => s.settings?.argon.toolDescriptions);
	const update = useSettings((s) => s.updateArgon);
	const active = useApp((s) => (s.activeSessionId ? s.sessionStates[s.activeSessionId]?.model : undefined));
	const fallback = useSettings((s) => s.settings?.pi.defaultModel);
	const [selected, setSelected] = useState<ModelRef>();
	const model = selected ?? active ?? fallback;
	const overrides = policy?.overrides ?? [];
	const matching = (item: ModelRef) => item.provider === model?.provider && item.id === model?.id;
	const override = overrides.find(matching);
	const change = (value: "inherit" | "always" | "never") => {
		if (!model) return;
		const filtered = overrides.filter((item) => !matching(item));
		if (value !== "inherit") filtered.push({ provider: model.provider, id: model.id, enabled: value === "always" });
		void update({ toolDescriptions: { enabled: policy?.enabled ?? true, overrides: filtered } });
	};
	return (
		<Group title={t("tools.preferences")}>
			<Row label={t("tools.detailLevel")} description={t("tools.detailHint")}>
				<Choice
					ariaLabel={t("tools.detailLevel")}
					value={level}
					options={levels.map((value) => ({ value, label: t(`tools.${value}`) }))}
					onChange={setToolLevel}
				/>
			</Row>
			{policy && (
				<>
					<Row label={t("tools.descriptionSetting")} description={t("tools.descriptionHelp")}>
						<Switch
							checked={policy.enabled}
							aria-label={t("tools.descriptionSetting")}
							onCheckedChange={(enabled) => void update({ toolDescriptions: { enabled, overrides } })}
						/>
					</Row>
					<Row label={t("tools.modelSetting")} description={t("tools.modelHint")}>
						<div className="flex flex-col items-end gap-1.5">
							<ModelCombobox
								value={model}
								onChange={setSelected}
								placeholder={t("tools.chooseModel")}
								manageProviders={false}
								className="max-w-56"
							/>
							{model && (
								<Choice
									value={!override ? "inherit" : override.enabled ? "always" : "never"}
									ariaLabel={t("tools.modelSetting")}
									options={[
										{ value: "inherit", label: t("tools.inherit") },
										{ value: "always", label: t("tools.always") },
										{ value: "never", label: t("tools.never") },
									]}
									onChange={change}
								/>
							)}
						</div>
					</Row>
				</>
			)}
		</Group>
	);
}

function GeneralDefaults() {
	const { t } = useTranslation();
	const creator = useIsCreator();
	const scopedPermissions = useApp((s) => s.hasCapability("permissions.scopes"));
	const models = useApp((s) => s.models);
	const supportsMax = useApp((s) => canSaveMax(s.connection));
	const { project, values: pi, update } = useScopedPi();
	const updatePi = useSettings((s) => s.updatePi);
	const argon = useSettings((s) => s.settings?.argon);
	const windowsShell = useWindowsShell();
	const capabilities = useApp((s) => (s.connection?.status === "connected" ? s.connection.capabilities : undefined));
	const has = (capability: Capability) => capabilities?.includes(capability) ?? false;
	if (!pi || !argon) return <Loading />;
	const global = project === undefined;
	const thinking = thinkingOptions(models, pi.defaultModel, pi.defaultThinkingLevel, { global: true, supportsMax });
	const queueModes = [
		{ value: "one-at-a-time", label: t("settings.general.oneAtATime") },
		{ value: "all", label: t("settings.general.allAtOnce") },
	] satisfies { value: NonNullable<PiSettings["steeringMode"]>; label: string }[];
	return (
		<>
			<Group title={t("settings.general.model")}>
				{/* Global only (decisions D49). */}
				{global && (
					<>
						<Row label={t("settings.general.defaultModel")} description={t("settings.general.defaultModelDescription")}>
							<DefaultModel />
						</Row>
						<Row
							label={t("settings.general.defaultThinking")}
							description={t("settings.general.defaultThinkingDescription")}
						>
							<Choice
								value={pi.defaultThinkingLevel}
								placeholder={t("settings.general.notSet")}
								options={thinking.levels.map((level) => ({
									value: level,
									label: thinkingPreferenceLabel(level, t, supportsMax, thinking.unsupported),
									disabled: !supportsMax && level === "max",
								}))}
								onChange={(defaultThinkingLevel) => void updatePi({ defaultThinkingLevel })}
							/>
						</Row>
					</>
				)}
				<ScopedRow
					settingKey="enabledModels"
					label={t("settings.general.enabledModels")}
					description={t("settings.general.enabledModelsDescription")}
				>
					<EnabledModels />
				</ScopedRow>
			</Group>
			{global && (creator || !scopedPermissions) && (
				<Group title={t("settings.general.modelCapabilities")}>
					<Row label={t("settings.general.codemode")} description={t("settings.general.codemodeDescription")}>
						<CodemodeSwitch />
					</Row>
				</Group>
			)}
			<Group title={t("settings.general.conversation")}>
				<ScopedRow
					settingKey="steeringMode"
					label={t("settings.general.steering")}
					description={t("settings.general.steeringDescription")}
				>
					<Choice
						value={pi.steeringMode}
						options={queueModes}
						onChange={(steeringMode) => void update({ steeringMode })}
					/>
				</ScopedRow>
				<ScopedRow
					settingKey="followUpMode"
					label={t("settings.general.followUp")}
					description={t("settings.general.followUpDescription")}
				>
					<Choice
						value={pi.followUpMode}
						options={queueModes}
						onChange={(followUpMode) => void update({ followUpMode })}
					/>
				</ScopedRow>
				<ScopedRow
					settingKey="compaction"
					label={t("settings.general.autoCompact")}
					description={t("settings.general.autoCompactDescription")}
				>
					<Toggle settingKey="compaction" />
				</ScopedRow>
				<ScopedRow
					settingKey="retry"
					label={t("settings.general.autoRetry")}
					description={t("settings.general.autoRetryDescription")}
				>
					<Toggle settingKey="retry" />
				</ScopedRow>
				{has("sessions.skills") && (
					<ScopedRow
						settingKey="enableSkillCommands"
						label={t("settings.general.skillCommands")}
						description={t("settings.general.skillCommandsDescription")}
					>
						<Toggle settingKey="enableSkillCommands" />
					</ScopedRow>
				)}
				{global && <PlanModeRow />}
			</Group>
			{has("settings.images") && (
				<Group title={t("settings.general.images")}>
					<ScopedRow
						settingKey="imageAutoResize"
						label={t("settings.general.resize")}
						description={t("settings.general.resizeDescription")}
					>
						<Toggle settingKey="imageAutoResize" />
					</ScopedRow>
					<ScopedRow
						settingKey="blockImages"
						label={t("settings.general.blockImages")}
						description={t("settings.general.blockImagesDescription")}
					>
						<Toggle settingKey="blockImages" />
					</ScopedRow>
				</Group>
			)}
			<Group title={t("settings.general.shell")}>
				{global && <WindowsShellRow />}
				<ScopedRow
					settingKey="shellPath"
					label={windowsShell ? t("settings.general.gitBashPath") : t("settings.general.shell")}
					description={
						windowsShell?.choice === "powershell"
							? t("settings.general.gitBashPathUnused")
							: windowsShell
								? t("settings.general.gitBashPathDescription")
								: t("settings.general.shellDescription")
					}
				>
					<TextSetting
						value={pi.shellPath}
						placeholder={windowsShell ? "C:\\Program Files\\Git\\bin\\bash.exe" : "/bin/bash"}
						disabled={windowsShell?.choice === "powershell"}
						onSave={(shellPath) => void update({ shellPath })}
					/>
				</ScopedRow>
				<ScopedRow
					settingKey="shellCommandPrefix"
					label={t("settings.general.commandPrefix")}
					description={t("settings.general.commandPrefixDescription")}
				>
					<TextSetting
						value={pi.shellCommandPrefix}
						placeholder="source ~/.profile &&"
						onSave={(shellCommandPrefix) => void update({ shellCommandPrefix })}
					/>
				</ScopedRow>
				{global && <FolderlessRootRow />}
				{global && <AgentEnvironmentRows />}
			</Group>
			{global && <SearchToolsSection />}
			{global && has("browser.modes") && <BrowserSettingsGroup />}
			{global && has("network.proxy") && <ProxySettingsGroup />}
		</>
	);
}

const DEFAULT_PROXY: ProxySetting = { mode: "auto" };

function ProxySettingsGroup() {
	const { t } = useTranslation();
	const saved = useSettings((s) => s.settings?.argon.proxy);
	const status = useSettings((s) => s.settings?.proxyStatus);
	const updateArgon = useSettings((s) => s.updateArgon);
	const proxy = saved ?? DEFAULT_PROXY;
	const save = (next: ProxySetting) => void updateArgon({ proxy: next });
	return (
		<Group title={t("settings.general.network")}>
			<Row label={t("settings.general.proxy")} description={<ProxyStatusDescription proxy={proxy} status={status} />}>
				<Choice<ProxySetting["mode"]>
					ariaLabel={t("settings.general.proxy")}
					value={proxy.mode}
					options={[
						{ value: "auto", label: t("settings.general.proxyAuto") },
						{ value: "manual", label: t("settings.general.proxyManual") },
						{ value: "direct", label: t("settings.general.proxyDirect") },
					]}
					onChange={(mode) => save({ ...proxy, mode })}
				/>
			</Row>
			{proxy.mode === "manual" && (
				<>
					<Row label={t("settings.general.proxyUrl")} description={t("settings.general.proxyUrlDescription")}>
						<TextSetting
							value={proxy.url}
							placeholder="http://127.0.0.1:7890"
							onSave={(url) => {
								const next: ProxySetting = { mode: "manual" };
								if (url) next.url = url;
								if (proxy.noProxy) next.noProxy = proxy.noProxy;
								save(next);
							}}
						/>
					</Row>
					<Row label={t("settings.general.proxyNoProxy")} description={t("settings.general.proxyNoProxyDescription")}>
						<TextSetting
							value={proxy.noProxy}
							placeholder="localhost, 127.0.0.1"
							onSave={(noProxy) => {
								const next: ProxySetting = { mode: "manual" };
								if (proxy.url) next.url = proxy.url;
								if (noProxy) next.noProxy = noProxy;
								save(next);
							}}
						/>
					</Row>
				</>
			)}
		</Group>
	);
}

function ProxyStatusDescription({ proxy, status }: { proxy: ProxySetting; status: ProxyStatus | undefined }) {
	const { t } = useTranslation();
	if (proxy.mode === "direct") return t("settings.general.proxyDescriptionDirect");
	if (proxy.mode === "manual") {
		const url = status?.effectiveUrl ?? proxy.url;
		return url ? t("settings.general.proxyStatusManual", { url }) : t("settings.general.proxyStatusManualEmpty");
	}
	if (status?.source === "environment" && status.effectiveUrl) {
		return t("settings.general.proxyStatusEnvironment", { url: status.effectiveUrl });
	}
	if (status?.source === "host" && status.effectiveUrl) {
		return t("settings.general.proxyStatusHost", { url: status.effectiveUrl });
	}
	return t("settings.general.proxyStatusDirect");
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

export function describeRule(rule: PermissionRule): string {
	if (rule.command !== undefined) return rule.command;
	return rule.tool === "bash" ? t("settings.permissions.anyBash") : rule.tool;
}

function RuleList({
	rules,
	empty,
	onRemove,
	onMove,
}: {
	rules: PermissionRule[];
	empty?: string;
	onRemove?: (rule: PermissionRule) => void;
	onMove?: (rule: PermissionRule) => void;
}) {
	const { t } = useTranslation();
	if (rules.length === 0)
		return <p className="py-4 text-sm text-muted-foreground">{empty ?? t("settings.permissions.noRules")}</p>;
	return rules.map((rule) => (
		<div key={`${rule.tool}\0${rule.command ?? ""}`} className="flex items-center gap-3 py-2.5">
			<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{rule.tool}</span>
			<span className="min-w-0 flex-1 truncate font-mono text-sm" title={describeRule(rule)}>
				{rule.command !== undefined ? (
					<>
						{rule.command}
						<span className="text-muted-foreground"> …</span>
					</>
				) : (
					<span className="font-sans text-muted-foreground">{t("settings.permissions.everyCall")}</span>
				)}
			</span>
			{onMove && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("settings.permissions.moveToProject")}
					title={t("settings.permissions.moveToProject")}
					onClick={() => onMove(rule)}
				>
					<FolderInput />
				</Button>
			)}
			{onRemove && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("settings.permissions.remove", { rule: describeRule(rule) })}
					onClick={() => onRemove(rule)}
				>
					<Trash2 />
				</Button>
			)}
		</div>
	));
}

function HostList({
	hosts,
	empty,
	onRemove,
	onMove,
}: {
	hosts: string[];
	empty?: string;
	onRemove?: (host: string) => void;
	onMove?: (host: string) => void;
}) {
	const { t } = useTranslation();
	if (hosts.length === 0)
		return <p className="py-4 text-sm text-muted-foreground">{empty ?? t("settings.permissions.noHosts")}</p>;
	return hosts.map((host) => (
		<div key={host} className="flex items-center gap-3 py-2.5">
			<span className="min-w-0 flex-1 truncate font-mono text-sm" title={host}>
				{host}
			</span>
			{onMove && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("settings.permissions.moveToProject")}
					title={t("settings.permissions.moveToProject")}
					onClick={() => onMove(host)}
				>
					<FolderInput />
				</Button>
			)}
			{onRemove && (
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("settings.permissions.removeHost", { host })}
					onClick={() => onRemove(host)}
				>
					<Trash2 />
				</Button>
			)}
		</div>
	));
}

const sameRule = (a: PermissionRule, b: PermissionRule) => a.tool === b.tool && a.command === b.command;

function PermissionsSection() {
	const scoped = useApp((s) => s.hasCapability("permissions.scopes"));
	return scoped ? <PermissionSettings /> : <LegacyPermissionsSection />;
}

function LegacyPermissionsSection() {
	const { t } = useTranslation();
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	const scope = useSettings((s) => s.scope);
	const argonProject = useSettings((s) => s.settings?.argonProject);
	const updateArgonProject = useSettings((s) => s.updateArgonProject);
	const sandbox = useApp((s) => s.environment?.sandbox);
	if (!argon) return <Loading />;
	const project = scope === "project";
	const { permissions } = argon;
	// Older backends do not report sandbox support (or the policy); assume support as before.
	const sandboxSupported = sandbox?.supported !== false;
	// Allowed hosts mean something only where the sandbox keeps commands off the network.
	const networkIsolated = sandboxSupported && sandbox?.networkIsolation !== false;
	const globalHosts = argon.sandbox?.allowedDomains ?? [];
	const projectRules = argonProject?.permissionRules ?? [];
	const projectHosts = argonProject?.allowedDomains ?? [];
	const removeGlobalRule = (rule: PermissionRule) =>
		void updateArgon({ permissions: { ...permissions, rules: permissions.rules.filter((r) => !sameRule(r, rule)) } });
	const removeGlobalHost = (host: string) =>
		void updateArgon({ sandbox: { ...argon.sandbox, allowedDomains: globalHosts.filter((h) => h !== host) } });
	const removeProjectRule = (rule: PermissionRule) => {
		const next = projectRules.filter((r) => !sameRule(r, rule));
		void (next.length > 0
			? updateArgonProject({ permissionRules: next })
			: updateArgonProject({}, ["permissionRules"]));
	};
	const removeProjectHost = (host: string) => {
		const next = projectHosts.filter((h) => h !== host);
		void (next.length > 0 ? updateArgonProject({ allowedDomains: next }) : updateArgonProject({}, ["allowedDomains"]));
	};
	// "Always allow" saves globally; in project scope a global grant can be narrowed to this project.
	const moveRule = async (rule: PermissionRule) => {
		await updateArgonProject({ permissionRules: [...projectRules.filter((r) => !sameRule(r, rule)), rule] });
		removeGlobalRule(rule);
	};
	const moveHost = async (host: string) => {
		await updateArgonProject({ allowedDomains: [...projectHosts.filter((h) => h !== host), host] });
		removeGlobalHost(host);
	};
	return (
		<>
			<ScopeSwitch />
			<Group title={t("settings.permissions.defaults")}>
				<OverrideRow
					label={t("settings.permissions.defaultMode")}
					description={
						sandboxSupported ? t("settings.permissions.defaultModeDescription") : t("chat.sandboxUnavailableFallback")
					}
					isSet={project && argonProject?.permissionMode !== undefined}
					onReset={() => void updateArgonProject({}, ["permissionMode"])}
				>
					<Choice
						ariaLabel={t("settings.permissions.defaultMode")}
						value={(project ? argonProject?.permissionMode : undefined) ?? permissions.defaultMode}
						options={[
							{ value: "read-only", label: t("chat.readOnly") },
							{ value: "workspace-write", label: t("chat.workspaceWrite") },
							{ value: "full-access", label: t("chat.fullAccess") },
						]}
						onChange={(defaultMode) =>
							void (project
								? updateArgonProject({ permissionMode: defaultMode })
								: updateArgon({ permissions: { ...permissions, defaultMode } }))
						}
					/>
				</OverrideRow>
			</Group>
			{project ? (
				<>
					<Group title={t("settings.permissions.projectRules")}>
						<RuleList
							rules={projectRules}
							empty={t("settings.permissions.noProjectRules")}
							onRemove={removeProjectRule}
						/>
					</Group>
					<Group title={t("settings.permissions.globalRulesInherited")}>
						<RuleList rules={permissions.rules} onMove={(rule) => void moveRule(rule)} onRemove={removeGlobalRule} />
					</Group>
				</>
			) : (
				<Group title={t("settings.permissions.alwaysAllowed")}>
					<RuleList rules={permissions.rules} onRemove={removeGlobalRule} />
				</Group>
			)}
			<p className="mb-6 text-xs text-muted-foreground">{t("settings.permissions.commandMatching")}</p>
			{networkIsolated && (
				<Group title={project ? t("settings.permissions.projectHosts") : t("settings.permissions.allowedHosts")}>
					<p className="pt-2 text-xs text-muted-foreground">{t("settings.permissions.allowedHostsDescription")}</p>
					{project ? (
						<HostList
							hosts={projectHosts}
							empty={t("settings.permissions.noProjectHosts")}
							onRemove={removeProjectHost}
						/>
					) : (
						<HostList hosts={globalHosts} onRemove={removeGlobalHost} />
					)}
				</Group>
			)}
			{networkIsolated && project && (
				<Group title={t("settings.permissions.globalHostsInherited")}>
					<HostList hosts={globalHosts} onMove={(host) => void moveHost(host)} onRemove={removeGlobalHost} />
				</Group>
			)}
		</>
	);
}

// ---------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------

function AboutSection() {
	const { t } = useTranslation();
	const environment = useApp((s) => s.environment);
	const canSetup = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("onboarding"),
	);
	return (
		<>
			{canSetup && (
				<Group title={t("settings.about.onboarding")}>
					<Row label={t("settings.about.rerunOnboarding")} description={t("settings.about.rerunOnboardingDescription")}>
						<Button
							variant="outline"
							size="sm"
							onClick={() => {
								showSetupGuide();
								useSettings.getState().close();
							}}
						>
							{t("settings.about.rerunOnboardingAction")}
						</Button>
					</Row>
				</Group>
			)}
			<DesktopUpdatesGroup />
			{environment && (
				<Group title={t("settings.about.backend")}>
					<Row label={t("settings.about.environment")}>
						<span className="text-sm text-muted-foreground">{environment.name}</span>
					</Row>
					<Row label={t("settings.about.host")}>
						<span className="font-mono text-xs text-muted-foreground">
							{environment.hostname} · {environment.platform}
						</span>
					</Row>
					<Row label={t("settings.about.argonVersion")}>
						<span className="font-mono text-xs text-muted-foreground">{environment.argonVersion}</span>
					</Row>
					<Row label={t("settings.about.piVersion")}>
						<span className="font-mono text-xs text-muted-foreground">{environment.piVersion}</span>
					</Row>
				</Group>
			)}
		</>
	);
}
