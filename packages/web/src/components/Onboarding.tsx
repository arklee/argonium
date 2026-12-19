import { Check, ChevronRight, CodeXml, FolderOpen, Waypoints } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Mark } from "@/components/conversation/Mark";
import { CodemodeSwitch } from "@/components/settings/CodemodeSwitch";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useApp } from "@/stores/app";
import { openSettings, useSettings } from "@/stores/settings";
import { useMe } from "@/stores/users";

const SHOW_GUIDE = "argonium:show-setup-guide";

// Reopening the guide should not invalidate other clients' setup or write any preferences.
export function showSetupGuide() {
	window.dispatchEvent(new Event(SHOW_GUIDE));
}

export function Onboarding() {
	const me = useMe();
	const connection = useApp((s) => s.connection);
	const state = useApp((s) => s.onboarding?.state);
	const [manual, setManual] = useState(false);
	useEffect(() => {
		const show = () => setManual(true);
		window.addEventListener(SHOW_GUIDE, show);
		return () => window.removeEventListener(SHOW_GUIDE, show);
	}, []);
	if (
		connection?.status !== "connected" ||
		!connection.capabilities.includes("onboarding") ||
		!me?.owner ||
		me.needsSetup
	)
		return null;
	if (!manual && state?.done !== false) return null;
	return <SetupGuide pending={!manual && state?.done === false} close={() => setManual(false)} />;
}

function SetupGuide({ pending, close }: { pending: boolean; close: () => void }) {
	const { t, i18n } = useTranslation(undefined, { keyPrefix: "onboarding" });
	const settingsOpen = useSettings((s) => s.open);
	const refreshSettings = useSettings((s) => s.refreshSettings);
	useEffect(() => {
		// First run can precede the first visit to Settings.
		void refreshSettings();
	}, [refreshSettings]);
	const picking = useApp((s) => s.addProjectOpen);
	const add = useApp((s) => s.promptAddProject);
	const update = useApp((s) => s.updateOnboarding);
	const count = useApp((s) => s.models.filter((m) => m.provider !== "faux").length);
	const project = useApp(
		(s) => s.projects.find((p) => !p.hidden && p.addedAt)?.cwd ?? s.sessions.find((s) => !s.folderless)?.cwd,
	);
	const [saving, setSaving] = useState(false);
	const finish = async () => {
		if (saving) return;
		if (pending) {
			setSaving(true);
			await update({ done: true });
			setSaving(false);
		}
		close();
	};
	const actions = [
		{
			icon: Waypoints,
			title: t("model"),
			detail: count ? t("available", { count }) : t("modelHint"),
			ready: count > 0,
			open: () => openSettings("accounts"),
		},
		{
			icon: FolderOpen,
			title: t("project"),
			detail: project?.split(/[\\/]/).filter(Boolean).at(-1) ?? t("projectHint"),
			ready: !!project,
			open: () => void add(),
		},
	];
	// Do not stack modal focus traps. The normal settings and project pickers own their changes.
	if (settingsOpen || picking) return null;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) void finish();
			}}
		>
			<DialogContent
				data-setup=""
				showCloseButton={false}
				className="max-h-[90dvh] gap-6 overflow-y-auto sm:max-w-[480px]"
			>
				<DialogHeader className="gap-2 text-left">
					<Mark className="mb-1 size-9 text-primary" />
					<DialogTitle className="text-xl">{pending ? t("title") : t("review")}</DialogTitle>
					<DialogDescription>{pending ? t("intro") : t("reviewHint")}</DialogDescription>
				</DialogHeader>
				<div className="divide-y overflow-hidden rounded-xl border">
					{actions.map(({ icon: Icon, title, detail, ready, open }) => (
						<button
							key={title}
							type="button"
							className="flex w-full items-center gap-3 p-4 text-left hover:bg-muted/60 focus-visible:bg-muted"
							onClick={open}
							disabled={saving}
						>
							<Icon className="size-5 shrink-0 text-primary" />
							<span className="min-w-0 flex-1">
								<span className="flex items-center gap-1.5 font-medium">
									{title}
									{ready && <Check className="size-4 text-primary" />}
								</span>
								<span className="mt-1 block break-words text-xs leading-5 text-muted-foreground">{detail}</span>
							</span>
							<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
						</button>
					))}
					<div className="flex items-center gap-3 p-4">
						<CodeXml className="size-5 shrink-0 text-primary" />
						<div className="min-w-0 flex-1">
							<div className="font-medium">{i18n.t("settings.general.codemode")}</div>
							<p className="mt-1 text-xs leading-5 text-muted-foreground">{t("codemodeHint")}</p>
						</div>
						<CodemodeSwitch disabled={saving} />
					</div>
				</div>
				<div className="flex flex-wrap items-center justify-between gap-3">
					<button
						type="button"
						disabled={saving}
						onClick={() => openSettings("appearance")}
						className="text-xs text-muted-foreground hover:text-foreground"
					>
						{t("appearance")}
					</button>
					<Button type="button" disabled={saving} onClick={() => void finish()}>
						{count || !pending ? t("start") : t("later")}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

// Upgraded gateways can have completed onboarding but only the built-in demonstration model.
export function ModelSetupHint() {
	const { t } = useTranslation();
	const demoOnly = useApp((s) => s.models.length > 0 && s.models.every((m) => m.provider === "faux"));
	const me = useMe();
	if (!demoOnly || !me?.owner) return null;
	return (
		<button
			type="button"
			className="text-xs text-muted-foreground hover:underline"
			onClick={() => openSettings("accounts")}
		>
			{t("onboarding.demo")} <span className="text-primary">{t("onboarding.model")}</span>
		</button>
	);
}
