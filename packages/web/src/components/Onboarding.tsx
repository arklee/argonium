import type { PermissionMode, PresetInfo } from "@argonium/shared";
import { FolderPlus, Sparkles } from "lucide-react";
import { type MutableRefObject, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	type AgentConfigDraft,
	draftFields,
	draftFromConfig,
	draftFromDefaults,
	draftToConfig,
	presetLabel,
} from "@/components/profiles/meta";
import { PromptTab } from "@/components/profiles/ProfileEditor";
import { KeyFeatureSwitches, PresetCards, Segmented, StepList, WorkModeFields } from "@/components/profiles/parts";
import { AccountsSection } from "@/components/settings/AccountsSection";
import { ProvidersSection } from "@/components/settings/ProvidersSection";
import { ColorSchemeGroup } from "@/components/settings/ColorSchemePicker";
import { PluginsSection } from "@/components/settings/PluginsSection";
import { FontInput } from "@/components/settings/SettingsDialog";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { getLanguagePreference, type LanguagePreference, setLanguagePreference } from "@/i18n";
import { desktopWindowBridge, useDesktopWindow } from "@/lib/desktop-window";
import { FONT_ROLES } from "@/lib/fonts";
import { resumeAppearance, setResumeAppearance } from "@/lib/onboarding-resume";
import { setThemePreference, type ThemePreference, useThemePreference } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

/** Appearance is a per-device preference (D35 item 5), so its onboarding flag lives in the browser. */
const APPEARANCE_KEY = "argon.onboarding.appearance";
const appearanceDone = () => {
	if (resumeAppearance()) return false;
	try {
		return localStorage.getItem(APPEARANCE_KEY) === "1";
	} catch {
		return true;
	}
};
const markAppearanceDone = () => {
	setResumeAppearance(false);
	try {
		localStorage.setItem(APPEARANCE_KEY, "1");
	} catch {}
};
const RERUN_EVENT = "argon:onboarding-rerun";
/** "Run onboarding again": clears the per-device flag and reopens the flow (the caller resets the backend). */
export function resetAppearanceOnboarding(): void {
	setResumeAppearance(false);
	try {
		localStorage.removeItem(APPEARANCE_KEY);
	} catch {}
	window.dispatchEvent(new Event(RERUN_EVENT));
}

type StepId = "welcome" | "appearance" | "presets" | "permissions" | "extensions" | "models" | "project" | "done";
const CLIENT_STEPS: StepId[] = ["welcome", "appearance"];
const BACKEND_STEPS: StepId[] = ["presets", "permissions", "extensions", "models", "project"];

/**
 * First-run onboarding (D35 item 5). Client steps run once per device; backend steps run while the backend's
 * onboarding state is not done. A backend without the "onboarding" capability only gets the client steps.
 */
export function Onboarding() {
	const onboarding = useApp((s) => s.onboarding);
	const connected = useApp((s) => s.connection?.status === "connected");
	const [clientDone, setClientDone] = useState(appearanceDone);
	const [dismissed, setDismissed] = useState(false);
	const backendPending = Boolean(onboarding && !onboarding.state.done);

	useEffect(() => {
		const rerun = () => {
			setDismissed(false);
			setClientDone(false);
		};
		window.addEventListener(RERUN_EVENT, rerun);
		return () => window.removeEventListener(RERUN_EVENT, rerun);
	}, []);

	// Re-show when the backend state is reset from another client.
	useEffect(() => {
		if (backendPending) {
			setDismissed(false);
			setClientDone(appearanceDone());
		}
	}, [backendPending]);

	if (!connected || dismissed) return null;
	if (clientDone && !backendPending) return null;
	return (
		<OnboardingFlow
			includeClient={!clientDone}
			includeBackend={backendPending}
			completed={onboarding?.state.completedSteps ?? []}
			onClose={() => {
				markAppearanceDone();
				setClientDone(true);
				setDismissed(true);
			}}
		/>
	);
}

function OnboardingFlow({
	includeClient,
	includeBackend,
	completed,
	onClose,
}: {
	includeClient: boolean;
	includeBackend: boolean;
	completed: readonly string[];
	onClose: () => void;
}) {
	const { t } = useTranslation();
	const updateOnboarding = useApp((s) => s.updateOnboarding);
	useEffect(() => {
		if (!includeBackend) return;
		const settings = useSettings.getState();
		void settings.refreshSettings();
		void settings.refreshProviders();
	}, [includeBackend]);
	// Only backend steps still pending when the flow opens: after a version bump the backend marks the rest as
	// completed, so returning users see just the new steps. Snapshot so finishing a step doesn't reshuffle the list.
	const [pendingBackend] = useState(() => {
		// A gateway without presets or extensions has no such step.
		const capabilities = useApp.getState().connection;
		const has = (step: StepId) =>
			(step !== "presets" && step !== "extensions") ||
			(capabilities?.status === "connected" && capabilities.capabilities.includes(step));
		return BACKEND_STEPS.filter((s) => !completed.includes(s) && has(s));
	});
	const steps = useMemo<StepId[]>(
		() => [...(includeClient ? CLIENT_STEPS : ["welcome" as const]), ...(includeBackend ? pendingBackend : []), "done"],
		[includeClient, includeBackend, pendingBackend],
	);
	// Resume the appearance page after the desktop shell recreates its window; otherwise use normal progress.
	const [index, setIndex] = useState(() => {
		if (includeClient) return resumeAppearance() ? steps.indexOf("appearance") : 0;
		const first = steps.findIndex((s) => BACKEND_STEPS.includes(s) && !completed.includes(s));
		return Math.max(first, 0);
	});
	const step = steps[index] ?? "done";
	useEffect(() => {
		if (step !== "appearance") setResumeAppearance(false);
	}, [step]);
	const [busy, setBusy] = useState(false);
	const profileCommit = useRef<(() => Promise<boolean>) | undefined>(undefined);
	const goToStep = (id: StepId) => {
		if (busy) return;
		const next = steps.indexOf(id);
		if (next >= 0) setIndex(next);
	};

	const advance = async (skip = false) => {
		const commit = profileCommit.current;
		if (step === "presets" && !skip && commit) {
			setBusy(true);
			const ok = await commit().finally(() => setBusy(false));
			if (!ok) return;
		}
		if (step === "appearance") markAppearanceDone();
		if (BACKEND_STEPS.includes(step)) void updateOnboarding({ completeSteps: [step] });
		setIndex((i) => Math.min(i + 1, steps.length - 1));
	};

	const finish = () => {
		markAppearanceDone();
		if (includeBackend) void updateOnboarding({ done: true });
		onClose();
	};

	const skipAll = () => {
		if (busy) return;
		markAppearanceDone();
		if (includeBackend) void updateOnboarding({ done: true });
		onClose();
	};

	const isWelcome = step === "welcome";
	const footer = (
		<footer className="flex shrink-0 items-center justify-between gap-3 border-t px-6 py-3">
			{isWelcome ? (
				<button type="button" onClick={skipAll} className="text-xs text-muted-foreground hover:text-foreground">
					{t("onboarding.skipAll")}
				</button>
			) : (
				<Button variant="ghost" size="sm" disabled={busy} onClick={() => setIndex((i) => Math.max(0, i - 1))}>
					{t("profiles.back")}
				</Button>
			)}
			<div className="flex items-center gap-2">
				{!isWelcome && step !== "done" && (
					<Button variant="ghost" size="sm" disabled={busy} onClick={() => void advance(true)}>
						{t("onboarding.skip")}
					</Button>
				)}
				{step === "done" ? (
					<Button size="sm" onClick={finish}>
						{t("onboarding.start")}
					</Button>
				) : (
					<Button size="sm" disabled={busy} onClick={() => void advance()}>
						{isWelcome ? t("onboarding.begin") : t("profiles.next")}
					</Button>
				)}
			</div>
		</footer>
	);

	return (
		<div className="window-onboarding-drag fixed inset-0 z-50 flex items-center justify-center bg-background/70 p-4 backdrop-blur-sm sm:p-8">
			<div
				role="dialog"
				aria-modal="true"
				aria-labelledby="onboarding-title"
				className={cn(
					"flex max-h-full w-full flex-col overflow-hidden rounded-2xl border bg-background shadow-2xl animate-in fade-in-0 zoom-in-95 duration-200",
					isWelcome ? "h-[min(560px,100%)] max-w-xl" : "h-[min(720px,100%)] max-w-4xl",
				)}
			>
				{isWelcome ? (
					<>
						<div className="min-h-0 flex-1 overflow-y-auto">
							<WelcomeStep />
						</div>
						{footer}
					</>
				) : (
					<div className="flex min-h-0 flex-1">
						<aside className="hidden w-52 shrink-0 flex-col border-r bg-muted/30 p-4 sm:flex">
							<div className="mb-5 flex items-center gap-2 px-2 pt-1 text-sm font-semibold">
								<Sparkles className="size-4 text-primary" />
								{t("onboarding.brand")}
							</div>
							<StepList
								steps={steps.filter((id) => id !== "welcome").map((id) => ({ id, label: t(`onboarding.steps.${id}`) }))}
								current={index - 1}
								onSelect={(i) => {
									if (!busy) setIndex(i + 1);
								}}
							/>
							<button
								type="button"
								onClick={skipAll}
								className="mt-auto px-2 text-left text-xs text-muted-foreground hover:text-foreground"
							>
								{t("onboarding.skipAll")}
							</button>
						</aside>
						<div className="flex min-w-0 flex-1 flex-col">
							<div className="h-0.5 shrink-0 bg-muted sm:hidden">
								<div
									className="h-full bg-primary transition-all"
									style={{ width: `${(index / (steps.length - 1)) * 100}%` }}
								/>
							</div>
							<div className="min-h-0 flex-1 overflow-y-auto px-7 pt-6 pb-8">
								<h1 id="onboarding-title" className="text-xl font-semibold tracking-tight">
									{t(`onboarding.${step}.title`)}
								</h1>
								<p className="mt-1 mb-5 text-sm text-muted-foreground">{t(`onboarding.${step}.subtitle`)}</p>
								{step === "appearance" && <AppearanceStep onBusyChange={setBusy} />}
								{step === "presets" && <PresetsStep commitRef={profileCommit} />}
								{step === "permissions" && <PermissionsStep />}
								{step === "extensions" && <ExtensionsStep />}
								{step === "models" && <ModelsStep onPlugins={() => goToStep("extensions")} />}
								{step === "project" && <ProjectStep />}
								{step === "done" && <DoneStep includeBackend={includeBackend} />}
							</div>
							{footer}
						</div>
					</div>
				)}
			</div>
		</div>
	);
}

function WelcomeStep() {
	const { t } = useTranslation();
	const [language, setLanguage] = useState(getLanguagePreference);
	const languages: { value: LanguagePreference; label: string }[] = [
		{ value: "system", label: t("settings.general.systemLanguage") },
		{ value: "en", label: "English" },
		{ value: "zh-CN", label: "简体中文" },
	];
	return (
		<div className="flex h-full flex-col items-center justify-center px-10 py-10 text-center">
			<div className="mb-5 flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-primary/25 to-primary/5 ring-1 ring-primary/20">
				<Sparkles className="size-7 text-primary" />
			</div>
			<h1 id="onboarding-title" className="text-2xl font-semibold tracking-tight">
				{t("onboarding.welcome.title")}
			</h1>
			<p className="mt-3 max-w-sm text-sm leading-relaxed text-muted-foreground">{t("onboarding.welcome.body")}</p>
			<div className="mt-8 w-full max-w-sm">
				<div className="mb-2 text-xs text-muted-foreground">{t("settings.general.language")}</div>
				<div className="grid grid-cols-3 gap-2">
					{languages.map((option) => (
						<button
							key={option.value}
							type="button"
							aria-pressed={language === option.value}
							onClick={() => {
								setLanguage(option.value);
								void setLanguagePreference(option.value);
							}}
							className={cn(
								"rounded-lg border px-3 py-2 text-sm transition-colors",
								language === option.value
									? "border-primary bg-primary/5 font-medium ring-1 ring-primary"
									: "text-muted-foreground hover:bg-muted/50 hover:text-foreground",
							)}
						>
							{option.label}
						</button>
					))}
				</div>
			</div>
		</div>
	);
}

function AppearanceStep({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
	const { t } = useTranslation();
	const theme = useThemePreference();
	return (
		<div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_260px]">
			<div className="min-w-0 space-y-5">
				<div className="flex items-center justify-between gap-4 rounded-lg border px-4 py-3">
					<span className="shrink-0 whitespace-nowrap text-sm">{t("settings.general.theme")}</span>
					<Segmented<ThemePreference>
						size="md"
						ariaLabel={t("settings.general.theme")}
						value={theme}
						options={[
							{ value: "system", label: t("settings.general.themeSystem") },
							{ value: "light", label: t("settings.general.themeLight") },
							{ value: "dark", label: t("settings.general.themeDark") },
						]}
						onChange={setThemePreference}
					/>
				</div>
				<div className="divide-y rounded-lg border px-4">
					{FONT_ROLES.map((role) => (
						<div key={role} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2.5">
							<span className="whitespace-nowrap text-sm">{t(`settings.general.font.${role}`)}</span>
							<FontInput role={role} />
						</div>
					))}
				</div>
				<OnboardingTitleBar onBusyChange={onBusyChange} />
				<ColorSchemeGroup />
			</div>
			<AppearancePreview />
		</div>
	);
}

/** The bridge exists only in the Linux desktop shell. */
function OnboardingTitleBar({ onBusyChange }: { onBusyChange: (busy: boolean) => void }) {
	const { t } = useTranslation();
	const state = useDesktopWindow();
	const bridge = desktopWindowBridge();
	const [busy, setBusy] = useState(false);
	const [failed, setFailed] = useState(false);
	if (!bridge || !state) return null;
	return (
		<div className="rounded-lg border px-4 py-3">
			<div className="flex items-center justify-between gap-4">
				<span className="text-sm">{t("settings.general.systemTitleBar")}</span>
				<Switch
					aria-label={t("settings.general.systemTitleBar")}
					checked={state.systemTitleBar}
					disabled={busy}
					onCheckedChange={async (checked) => {
						setBusy(true);
						onBusyChange(true);
						setFailed(false);
						setResumeAppearance(true);
						try {
							await bridge.setPreferences({ systemTitleBar: checked });
						} catch {
							setResumeAppearance(false);
							setFailed(true);
						} finally {
							setBusy(false);
							onBusyChange(false);
						}
					}}
				/>
			</div>
			<p className="mt-2 text-xs text-muted-foreground">{t("onboarding.appearance.titleBarDescription")}</p>
			{failed && (
				<p role="alert" className="mt-2 text-xs text-destructive">
					{t("onboarding.appearance.titleBarError")}
				</p>
			)}
		</div>
	);
}

/** A static conversation built from the app's real tokens, so theme, scheme and fonts show live. */
function AppearancePreview() {
	const { t } = useTranslation();
	return (
		<div className="sticky top-0 h-fit space-y-3 rounded-xl border bg-background p-4 shadow-sm" aria-hidden>
			<div className="ml-auto w-fit max-w-[85%] rounded-2xl bg-muted px-3 py-2 text-sm">
				{t("onboarding.preview.user")}
			</div>
			<div className="space-y-2 text-sm leading-relaxed" style={{ fontFamily: "var(--content-font)" }}>
				<p>{t("onboarding.preview.assistant")}</p>
				<div className="rounded-lg border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
					<span className="font-medium text-foreground">bash</span> npm test
				</div>
				<pre className="overflow-hidden rounded-lg bg-muted/60 p-3 font-mono text-xs leading-5">
					<span className="text-muted-foreground">{"// utils.ts"}</span>
					{"\n"}
					<span className="text-primary">export function</span> sum(a: number, b: number) {"{"}
					{"\n  "}return a + b;{"\n"}
					{"}"}
				</pre>
				<div className="overflow-hidden rounded-lg border font-mono text-xs">
					<div className="bg-red-500/10 px-3 py-0.5 text-red-700 dark:text-red-300">- return a - b;</div>
					<div className="bg-green-500/10 px-3 py-0.5 text-green-700 dark:text-green-300">+ return a + b;</div>
				</div>
			</div>
		</div>
	);
}

function ModelsStep({ onPlugins }: { onPlugins: () => void }) {
	const { t } = useTranslation();
	const instances = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("providers.instances"),
	);
	const providers = useSettings((s) => s.providers);
	const signedIn = providers?.filter((p) => p.auth.configured) ?? [];
	return (
		<div className="space-y-4">
			<div
				className={cn(
					"rounded-lg px-4 py-3 text-sm",
					signedIn.length > 0
						? "bg-green-500/10 text-green-800 dark:text-green-300"
						: "bg-amber-500/10 text-amber-800 dark:text-amber-300",
				)}
			>
				{signedIn.length > 0
					? t("onboarding.models.ready", { providers: signedIn.map((p) => p.name ?? p.id).join(", ") })
					: t("onboarding.models.none")}
			</div>
			<div className="rounded-lg border px-4">
				{instances ? <ProvidersSection /> : <AccountsSection onPlugins={onPlugins} />}
			</div>
		</div>
	);
}

/** Pick one preset to initialize the single global agent configuration. */
function PresetsStep({ commitRef }: { commitRef: MutableRefObject<(() => Promise<boolean>) | undefined> }) {
	const { t } = useTranslation();
	const presets = useApp((s) => s.presets);
	const modes = useApp((s) => s.agentModes);
	const agentConfig = useApp((s) => s.agentConfig);
	const applyPreset = useApp((s) => s.applyPreset);
	const saveAgentConfig = useApp((s) => s.saveAgentConfig);
	const presetsEnabled = useSettings((s) => s.settings?.argon.presetsEnabled !== false);
	const updateArgon = useSettings((s) => s.updateArgon);
	// "Don't use presets" turns the whole preset system off (pi's own tools and prompt, extensions untouched).
	const [disable, setDisable] = useState(!presetsEnabled);

	// The card of the preset the current config came from shows that config (with the user's edits), and "Next"
	// saves it as is, so rerunning onboarding never resets a customized config. Other cards start from the preset's
	// defaults and replace the config. A config not based on any preset (migrated) preselects nothing.
	const isCurrent = (preset: PresetInfo) => agentConfig !== undefined && preset.id === agentConfig.presetId;
	const build = (preset: PresetInfo): AgentConfigDraft =>
		agentConfig && isCurrent(preset) ? draftFromConfig(agentConfig) : draftFromDefaults(preset.defaults);
	const [presetId, setPresetId] = useState<string | undefined>(() =>
		!presetsEnabled || !agentConfig?.presetId ? undefined : presets.find((p) => p.id === agentConfig.presetId)?.id,
	);
	const selectedPreset = presets.find((p) => p.id === presetId);
	const keepsCurrent = selectedPreset !== undefined && isCurrent(selectedPreset);
	const [draft, setDraft] = useState<AgentConfigDraft | undefined>(() =>
		selectedPreset ? build(selectedPreset) : undefined,
	);
	const mode = modes.find((m) => m.id === draft?.mode);

	const pick = (id: string) => {
		const preset = presets.find((x) => x.id === id);
		if (!preset) return;
		setDisable(false);
		setPresetId(id);
		setDraft(build(preset));
	};
	const patch = (change: Partial<AgentConfigDraft>) => setDraft((d) => (d ? { ...d, ...change } : d));

	// The parent calls this on "Next": apply the chosen preset to the global config.
	useEffect(() => {
		commitRef.current = async () => {
			if (disable) {
				if (presetsEnabled) await updateArgon({ presetsEnabled: false });
				return true;
			}
			if (!selectedPreset || !draft) return true;
			if (!presetsEnabled) await updateArgon({ presetsEnabled: true });
			if (keepsCurrent) return saveAgentConfig(draftToConfig(draft, mode));
			const overrides = draftFields(draft, mode);
			return Boolean(await applyPreset({ presetId: selectedPreset.id, overrides }));
		};
		return () => {
			commitRef.current = undefined;
		};
	}, [
		selectedPreset,
		keepsCurrent,
		draft,
		mode,
		applyPreset,
		saveAgentConfig,
		commitRef,
		disable,
		presetsEnabled,
		updateArgon,
	]);

	if (presets.length === 0) return <p className="text-sm text-muted-foreground">{t("profiles.list.oldBackend")}</p>;

	return (
		<div className="space-y-5">
			<PresetCards presets={presets} selected={presetId} onSelect={pick} />
			<button
				type="button"
				aria-pressed={disable}
				onClick={() => {
					setDisable(true);
					setPresetId(undefined);
					setDraft(undefined);
				}}
				className={cn(
					"flex w-full flex-col items-start gap-0.5 rounded-lg border border-dashed px-3 py-2.5 text-left transition-colors",
					disable ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:border-foreground/30 hover:bg-muted/40",
				)}
			>
				<span className="text-sm font-medium">{t("onboarding.profiles.none")}</span>
				<span className="text-xs text-muted-foreground">{t("onboarding.profiles.noneDescription")}</span>
			</button>
			{selectedPreset && draft && !disable && (
				<PresetContent presetLabelText={presetLabel(selectedPreset, t)} draft={draft} onChange={patch} />
			)}
			<p className="text-xs text-muted-foreground">{t("onboarding.profiles.moreLater")}</p>
		</div>
	);
}

const CONTENT_TABS = ["workMode", "extensions", "prompt"] as const;
type ContentTab = (typeof CONTENT_TABS)[number];

/** Everything the chosen preset sets, shown in full and editable before applying. */
function PresetContent({
	presetLabelText,
	draft,
	onChange,
}: {
	presetLabelText: string;
	draft: AgentConfigDraft;
	onChange: (patch: Partial<AgentConfigDraft>) => void;
}) {
	const { t } = useTranslation();
	const modes = useApp((s) => s.agentModes);
	const tools = useApp((s) => s.availableTools);
	const features = useApp((s) => s.presetFeatures);
	const [tab, setTab] = useState<ContentTab>("workMode");
	const mode = modes.find((m) => m.id === draft.mode);
	return (
		<section className="rounded-xl border">
			<div className="border-b px-4 py-3">
				<div className="text-sm font-medium">
					{t("onboarding.profiles.contentTitle", { template: presetLabelText })}
				</div>
				<div className="text-xs text-muted-foreground">{t("onboarding.profiles.contentHint")}</div>
			</div>
			<div className="flex gap-4 border-b px-4 text-sm" role="tablist">
				{CONTENT_TABS.map((key) => (
					<button
						key={key}
						type="button"
						role="tab"
						aria-selected={tab === key}
						onClick={() => setTab(key)}
						className={cn(
							"-mb-px border-b-2 py-2 transition-colors",
							tab === key
								? "border-foreground font-medium text-foreground"
								: "border-transparent text-muted-foreground hover:text-foreground",
						)}
					>
						{key === "extensions" ? t("onboarding.profiles.extensionsTab") : t(`profiles.editor.tabs.${key}`)}
					</button>
				))}
			</div>
			<div className="px-4 py-3">
				{tab === "workMode" && <WorkModeFields draft={draft} onChange={onChange} modes={modes} tools={tools} />}
				{tab === "extensions" && (
					<div className="space-y-2">
						<p className="text-xs text-muted-foreground">{t("onboarding.profiles.extensionsHint")}</p>
						<KeyFeatureSwitches
							draft={draft}
							onChange={onChange}
							features={features}
							ownsTools={mode?.ownsTools}
							withAsk
						/>
					</div>
				)}
				{tab === "prompt" && <PromptTab draft={draft} onChange={onChange} />}
			</div>
		</section>
	);
}

function PermissionsStep() {
	const { t } = useTranslation();
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	if (!argon) return null;
	const mode = argon.permissions.defaultMode;
	const option = (value: PermissionMode) => (
		<button
			key={value}
			type="button"
			aria-pressed={mode === value}
			onClick={() => void updateArgon({ permissions: { ...argon.permissions, defaultMode: value } })}
			className={cn(
				"flex flex-col items-start gap-1 rounded-lg border p-4 text-left transition-colors",
				mode === value ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted/40",
			)}
		>
			<span className="text-sm font-medium">{t(`onboarding.permissions.${value}.label`)}</span>
			<span className="text-xs text-muted-foreground">{t(`onboarding.permissions.${value}.description`)}</span>
		</button>
	);
	return (
		<div className="space-y-4">
			<div className="grid gap-2 sm:grid-cols-3">
				{(["read-only", "workspace-write", "full-access"] as const).map(option)}
			</div>
			<p className="rounded-lg bg-muted/50 px-4 py-3 text-xs leading-relaxed text-muted-foreground">
				{t("onboarding.permissions.sandbox")}
			</p>
		</div>
	);
}

function ExtensionsStep() {
	const { t } = useTranslation();
	const refreshPlugins = useSettings((s) => s.refreshPlugins);
	useEffect(() => {
		void refreshPlugins();
	}, [refreshPlugins]);
	return (
		<div className="space-y-4">
			<PluginsSection />
			<p className="text-xs text-muted-foreground">{t("onboarding.extensions.more")}</p>
		</div>
	);
}

function ProjectStep() {
	const { t } = useTranslation();
	const setAddProjectOpen = useApp((s) => s.setAddProjectOpen);
	const projects = useApp((s) => s.projects);
	return (
		<div className="space-y-4">
			<Button variant="outline" onClick={() => setAddProjectOpen(true)}>
				<FolderPlus className="mr-1.5 size-4" />
				{t("onboarding.project.add")}
			</Button>
			{projects.length > 0 && (
				<p className="text-sm text-muted-foreground">{t("onboarding.project.count", { count: projects.length })}</p>
			)}
		</div>
	);
}

function DoneStep({ includeBackend }: { includeBackend: boolean }) {
	const { t } = useTranslation();
	const providers = useSettings((s) => s.providers);
	const hasModel = providers?.some((p) => p.auth.configured) ?? false;
	return (
		<div className="space-y-3 text-sm">
			{includeBackend && !hasModel && (
				<p className="rounded-lg bg-amber-500/10 px-4 py-3 text-amber-800 dark:text-amber-300">
					{t("onboarding.done.noModel")}
				</p>
			)}
			<ul className="list-disc space-y-1.5 pl-5 text-muted-foreground">
				<li>{t("onboarding.done.appearance")}</li>
				{includeBackend && <li>{t("onboarding.done.profiles")}</li>}
				{includeBackend && <li>{t("onboarding.done.models")}</li>}
				<li>{t("onboarding.done.rerun")}</li>
			</ul>
		</div>
	);
}
