import type { Capability, ModelRef, PiSettings, WindowsShellSetting } from "@argonium/shared";
import {
	Archive,
	FileText,
	Info,
	KeyRound,
	type LucideIcon,
	MessageSquareText,
	MonitorSmartphone,
	Palette,
	Search,
	ShieldCheck,
	SlidersHorizontal,
	Sparkles,
	Store,
	Users,
	X,
} from "lucide-react";
import { type ComponentType, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { ModelCombobox } from "@/components/ModelCombobox";
import { showSetupGuide } from "@/components/Onboarding";
import { AiServicesSection } from "@/components/settings/AiServicesSection";
import { ArchivedSection } from "@/components/settings/ArchivedSection";
import { BrowserSettingsGroup } from "@/components/settings/BrowserSettingsGroup";
import { CodemodeSwitch } from "@/components/settings/CodemodeSwitch";
import { ColorSchemeGroup } from "@/components/settings/ColorSchemePicker";
import { DevicesSection } from "@/components/settings/DevicesSection";
import { FontFamilyInput, TextDensityControl } from "@/components/settings/FontPicker";
import { NotificationSettingsGroup } from "@/components/settings/NotificationSettingsGroup";
import { OverlaySettingsGroup } from "@/components/settings/OverlaySettingsGroup";
import { PeopleSection } from "@/components/settings/PeopleSection";
import { PluginsSection, usePluginUpdateCount } from "@/components/settings/PluginsSection";
import { ProvidersSection } from "@/components/settings/ProvidersSection";
import { Choice, Group, Loading, Row } from "@/components/settings/parts";
import { SearchToolsSection } from "@/components/settings/SearchToolsSection";
import { Button } from "@/components/ui/button";
import { DialogDescription } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { getLanguagePreference, type LanguagePreference, setLanguagePreference } from "@/i18n";
import { desktopWindowBridge, useDesktopWindow } from "@/lib/desktop-window";
import { FONT_ROLES } from "@/lib/fonts";
import { thinkingPreferenceLabel } from "@/lib/format";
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
import { NetworkSettings } from "./NetworkSettings";
import { PermissionSettings } from "./PermissionSettings";
import { PromptSection } from "./PromptSection";

/**
 * The dialog's own sections. Slot sections (decisions D28) sort among them by `order`, which also
 * picks their group in the sidebar (see `groupOf`).
 */
type FixedSectionId =
	| "aiServices"
	| "general"
	| "prompt"
	| "appearance"
	| "conversation"
	| "accounts"
	| "plugins"
	| "permissions"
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
	requires?: Capability;
}[] = [
	{ id: "general", order: 10, icon: SlidersHorizontal, component: GeneralSection },
	{ id: "appearance", order: 20, icon: Palette, component: AppearanceSection },
	{ id: "conversation", order: 25, icon: MessageSquareText, component: ConversationSettings },
	{ id: "aiServices", order: 28, icon: Sparkles, component: AiServicesSection, requires: "aiServices" },
	{ id: "accounts", order: 30, icon: KeyRound, component: ProvidersSection },
	{ id: "plugins", order: 40, icon: Store, component: PluginsSection, requires: "plugins" },
	{ id: "prompt", order: 50, icon: FileText, component: PromptSection, requires: "settings.prompt" },
	{ id: "permissions", order: 60, icon: ShieldCheck, component: PermissionSettings },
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
	const draft = useSettings((s) => s.dirtySection);
	const restricted = capabilities?.includes("collaboration.roles") && !capabilities.includes("collaboration.owner");
	const fixed = FIXED_SECTIONS.filter(
		(x) => !restricted || ["appearance", "permissions", "archived", "people", "devices", "about"].includes(x.id),
	)
		.filter((x) => !x.requires || capabilities?.includes(x.requires) || (!capabilities && x.id === draft))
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
		"default model thinking http proxy network shell bash notification compact retry skill rg fd 技能 搜索 codemode script http 代理 网络 通知 压缩 思考 默认模型 脚本",
	appearance: "language theme dark light font color scheme 主题 深色 浅色 字体 配色 语言",
	conversation: "tool detail compact description predictions 工具 详略 对话 说明 预测 补全",
	accounts: "provider openai anthropic google api key oauth base url 供应商 兼容接口 账号 密钥 登录 模型",
	aiServices:
		"search voice dictation image tts live 联网搜索 语音 听写 图像生成" +
		(__ARGONIUM_EXPERIMENTAL__ ? " skydive 屏幕" : ""),
	plugins: "plugin marketplace account checkin 插件 商店 账号 登录 签到",
	prompt: "system prompt preamble rules addendum additional instructions 系统提示词 角色 通用规则 附加指令",
	permissions: "permission sandbox rule allow deny 权限 沙箱 规则",
	subagents: "subagent agent prompt concurrent 子代理 并发",
	mcp: "mcp server stdio http 服务器",
	archived: "archive session 归档 会话",
	people: "member invite role 成员 邀请 权限",
	devices: "device token pair 设备 配对",
	about: "version onboarding gateway 版本 引导",
};

export function SettingsContent() {
	const { t } = useTranslation();
	const section = useSettings((s) => s.section);
	const dirtySection = useSettings((s) => s.dirtySection);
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
		(dirtySection ? sections.find((x) => x.id === dirtySection) : undefined) ??
		visibleSections.find((x) => x.id === section) ??
		visibleSections[0] ??
		sections.find((x) => x.id === section) ??
		sections[0];
	const Content = current?.component;
	const pluginUpdates = usePluginUpdateCount();

	return (
		<>
			<nav className="flex w-13 shrink-0 flex-col overflow-y-auto border-r border-sidebar-border/70 bg-sidebar px-2 py-4 sm:w-[224px] sm:px-3">
				<div className="max-sm:sr-only px-2.5 pt-0.5 pb-3 text-[length:calc(var(--ui-font-size)+2px)] font-semibold tracking-[-0.015em] text-sidebar-foreground">
					{t("settings.title")}
				</div>
				<div className="relative mb-3 max-sm:hidden">
					<Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/80" />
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
						className="nav-search"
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
							<div className="max-sm:hidden px-2.5 pb-1 text-xs font-medium text-muted-foreground/80">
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
											"group/nav flex h-8.5 items-center gap-2.5 rounded-lg px-2.5 text-left text-sm outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-sidebar-ring",
											active
												? "bg-sidebar-accent font-medium text-sidebar-accent-foreground shadow-[0_1px_2px_rgb(0_0_0/0.05)] ring-1 ring-foreground/[0.05] dark:ring-white/[0.07]"
												: "text-sidebar-foreground/75 hover:bg-foreground/[0.045] hover:text-sidebar-foreground dark:hover:bg-white/[0.05]",
										)}
									>
										<Icon
											className={cn(
												"size-4 shrink-0 transition-colors",
												active
													? "text-sidebar-accent-foreground"
													: "text-muted-foreground group-hover/nav:text-sidebar-foreground",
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
			<div className="flex min-w-0 flex-1 flex-col bg-background">
				<div key={current?.id} className="min-h-0 flex-1 overflow-y-auto">
					<div className="@container/settings mx-auto max-w-[680px] px-5 pt-8 pb-12 sm:px-9">
						<header className="mb-6 pr-8">
							<h2 className="text-xl leading-7 font-semibold tracking-[-0.02em]">{current?.title}</h2>
							<DialogDescription className="mt-1 text-sm leading-5">{current?.description}</DialogDescription>
						</header>
						{Content && <Content />}
					</div>
				</div>
			</div>
		</>
	);
}

// ---------------------------------------------------------------------------
// Building blocks
// ---------------------------------------------------------------------------

type BooleanSetting = "compaction" | "retry" | "enableSkillCommands";

function Toggle({ settingKey }: { settingKey: BooleanSetting }) {
	const values = useSettings((s) => s.settings?.pi);
	const update = useSettings((s) => s.updatePi);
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
			className="max-w-64 rounded-lg text-sm hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06]"
		/>
	);
}

function GeneralSection() {
	return (
		<>
			<GeneralDefaults />
			<NotificationSettingsGroup />
			<OverlaySettingsGroup />
		</>
	);
}

function AppearanceSection() {
	const { t } = useTranslation();
	const [preference, setPreference] = useState(getLanguagePreference);
	const theme = useThemePreference();

	return (
		<>
			<Group>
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
				<Row label={t("settings.general.textDensity")} description={t("settings.general.textDensityDescription")}>
					<TextDensityControl />
				</Row>
				{FONT_ROLES.map((role) => (
					<Row
						key={role}
						label={t(`settings.general.font.${role}`)}
						description={t(`settings.general.fontDescription.${role}`)}
					>
						<FontFamilyInput role={role} />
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
	const pi = useSettings((s) => s.settings?.pi);
	const updatePi = useSettings((s) => s.updatePi);
	const argon = useSettings((s) => s.settings?.argon);
	const windowsShell = useWindowsShell();
	const capabilities = useApp((s) => (s.connection?.status === "connected" ? s.connection.capabilities : undefined));
	const proxyDraft = useSettings((s) => s.dirtySection === "general");
	const has = (capability: Capability) => capabilities?.includes(capability) ?? false;
	if (!pi || !argon) return <Loading />;
	const thinking = thinkingOptions(models, pi.defaultModel, pi.defaultThinkingLevel, { global: true, supportsMax });
	const queueModes = [
		{ value: "one-at-a-time", label: t("settings.general.oneAtATime") },
		{ value: "all", label: t("settings.general.allAtOnce") },
	] satisfies { value: NonNullable<PiSettings["steeringMode"]>; label: string }[];
	return (
		<>
			<Group title={t("settings.general.model")}>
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
			</Group>
			{(creator || !scopedPermissions) && (
				<Group title={t("settings.general.modelCapabilities")}>
					<Row label={t("settings.general.codemode")} description={t("settings.general.codemodeDescription")}>
						<CodemodeSwitch />
					</Row>
				</Group>
			)}
			<Group title={t("settings.general.conversation")}>
				<Row label={t("settings.general.steering")} description={t("settings.general.steeringDescription")}>
					<Choice
						value={pi.steeringMode}
						options={queueModes}
						onChange={(steeringMode) => void updatePi({ steeringMode })}
					/>
				</Row>
				<Row label={t("settings.general.followUp")} description={t("settings.general.followUpDescription")}>
					<Choice
						value={pi.followUpMode}
						options={queueModes}
						onChange={(followUpMode) => void updatePi({ followUpMode })}
					/>
				</Row>
				<Row label={t("settings.general.autoCompact")} description={t("settings.general.autoCompactDescription")}>
					<Toggle settingKey="compaction" />
				</Row>
				<Row label={t("settings.general.autoRetry")} description={t("settings.general.autoRetryDescription")}>
					<Toggle settingKey="retry" />
				</Row>
				{has("sessions.skills") && (
					<Row label={t("settings.general.skillCommands")} description={t("settings.general.skillCommandsDescription")}>
						<Toggle settingKey="enableSkillCommands" />
					</Row>
				)}
			</Group>
			<Group title={t("settings.general.shell")}>
				<WindowsShellRow />
				<Row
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
						onSave={(shellPath) => void updatePi({ shellPath })}
					/>
				</Row>
				<Row label={t("settings.general.commandPrefix")} description={t("settings.general.commandPrefixDescription")}>
					<TextSetting
						value={pi.shellCommandPrefix}
						placeholder="source ~/.profile &&"
						onSave={(shellCommandPrefix) => void updatePi({ shellCommandPrefix })}
					/>
				</Row>
				<FolderlessRootRow />
			</Group>
			{(has("network.proxy") || (!capabilities && proxyDraft)) && <NetworkSettings />}
			{__ARGONIUM_EXPERIMENTAL__ && (has("browser.launch") || has("browser.modes")) && <BrowserSettingsGroup />}
			<SearchToolsSection />
		</>
	);
}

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
