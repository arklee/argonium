import { FolderPlus, SquarePen } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Mark } from "@/components/conversation/Mark";
import { ModelSetupHint } from "@/components/Onboarding";
import { Button } from "@/components/ui/button";
import { useApp } from "@/stores/app";

export function Welcome() {
	const { t } = useTranslation();
	const environment = useApp((s) => s.environment);
	const hasProjects = useApp((s) => s.sessions.length > 0 || s.projects.some((p) => p.addedAt && !p.hidden));
	const canFolderless = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("sessions.folderless"),
	);
	const canStartSession = hasProjects || canFolderless;
	const newSession = useApp((s) => s.newSession);
	const promptAddProject = useApp((s) => s.promptAddProject);
	const opening = useApp((s) => s.openingSession);
	// Nothing open: go straight to a blank session, the same screen "New session" shows.
	const autoStart = Boolean(environment) && canStartSession;
	// One try per environment: a failed create (already reported) falls back to the buttons below.
	const tried = useRef<string | undefined>(undefined);
	useEffect(() => {
		if (!autoStart || opening || !environment || tried.current === environment.id) return;
		tried.current = environment.id;
		void newSession();
	}, [autoStart, opening, environment, newSession]);
	if (autoStart && (opening || tried.current !== environment?.id)) return <div className="flex-1" />;
	return (
		<div className="flex flex-1 flex-col items-center justify-center gap-5 p-8 text-center">
			<div className="space-y-2.5">
				<div className="mx-auto flex size-14 items-center justify-center rounded-2xl bg-card shadow-[0_2px_12px_-3px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.04)] ring-1 ring-foreground/[0.06] dark:ring-white/[0.08]">
					<Mark className="size-6.5 text-foreground" />
				</div>
				<h1 className="text-3xl font-semibold tracking-[-0.025em]">Argonium</h1>
				<p className="text-muted-foreground">
					{environment ? t("welcome.connected", { environment: environment.name }) : t("welcome.connecting")}
				</p>
				<ModelSetupHint />
			</div>
			<div className="flex gap-2.5">
				{canStartSession && (
					<Button size="lg" className="rounded-xl" onClick={() => void newSession()} disabled={!environment}>
						<SquarePen /> {t("common.newSession")}
					</Button>
				)}
				<Button
					size="lg"
					variant={canStartSession ? "outline" : "default"}
					className="rounded-xl"
					onClick={() => void promptAddProject()}
					disabled={!environment}
				>
					<FolderPlus /> {t("common.addProject")}
				</Button>
			</div>
		</div>
	);
}
