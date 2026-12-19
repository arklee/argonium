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
		<div className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center">
			<div className="space-y-2">
				<Mark className="mx-auto size-12 text-primary" />
				<h1 className="text-3xl font-semibold tracking-tight">Argonium</h1>
				<p className="text-muted-foreground">
					{environment ? t("welcome.connected", { environment: environment.name }) : t("welcome.connecting")}
				</p>
				<ModelSetupHint />
			</div>
			<div className="flex gap-2">
				{canStartSession && (
					<Button size="lg" onClick={() => void newSession()} disabled={!environment}>
						<SquarePen /> {t("common.newSession")}
					</Button>
				)}
				<Button
					size="lg"
					variant={canStartSession ? "outline" : "default"}
					onClick={() => void promptAddProject()}
					disabled={!environment}
				>
					<FolderPlus /> {t("common.addProject")}
				</Button>
			</div>
		</div>
	);
}
