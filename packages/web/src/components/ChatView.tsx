import type { SessionState } from "@argonium/shared";
import { ChevronRight, Eye, Folder, MessageSquare } from "lucide-react";
import { Fragment, memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Composer } from "@/components/Composer";
import { Mark } from "@/components/conversation/Mark";
import { SessionContent } from "@/components/conversation/SessionContent";
import { ToolDisplayMenu } from "@/components/conversation/ToolDisplayMenu";
import { ShareButton } from "@/components/MemberWorkspace";
import { ModelSetupHint } from "@/components/Onboarding";
import { PendingInteractions } from "@/components/PendingInteractions";
import { ProjectPicker } from "@/components/ProjectPicker";
import { ProjectTrustBanner, ProjectTrustIndicator } from "@/components/ProjectTrust";
import { QuickOpen, QuickOpenButton } from "@/components/QuickOpen";
import { SessionMenu, SessionNameInput } from "@/components/SessionMenu";
import { SidePanel, SidePanelToggle } from "@/components/SidePanel";
import { SkillPicker } from "@/components/SkillPicker";
import { Transcript } from "@/components/Transcript";
import { HeaderActions } from "@/gui/adapters/header";
import { useMainPane } from "@/gui/adapters/main-pane";
import { targetOf } from "@/lib/folderless";
import { displayPath, projectTitle, sessionTitle, titleText } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { useCanWorkIn } from "@/stores/users";

function Frame({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const projects = useApp((s) => s.projects);
	const panelOpen = useSidePanel((s) => s.open);
	const tabs = useSlot("sidePanel.tab");
	const panelVisible = panelOpen && tabs.length > 0;
	const mainPane = useMainPane(session, tabs);
	const connection = useApp((s) => s.connection);
	const environment = useApp((s) => s.environment);
	const summary = useApp((s) => s.sessions.find((x) => x.sessionId === session.sessionId));
	const hasSkills = connection?.status === "connected" && connection.capabilities.includes("sessions.skills");
	const writable = useApp((s) => s.connection?.status === "connected" && !s.syncingSessions[session.sessionId]);
	const sending = useApp((s) => s.sendingPrompt?.sessionId === session.sessionId);
	const mayWork = useCanWorkIn(session.cwd);
	const canTrust =
		!session.readOnly &&
		mayWork &&
		connection?.status === "connected" &&
		connection.capabilities.includes("projects.trust") &&
		(!connection.capabilities.includes("collaboration.roles") ||
			connection.capabilities.includes("collaboration.owner"));
	const ProjectIcon = session.folderless ? MessageSquare : Folder;
	// A first message on its way (or a run without one) already shows in the transcript.
	const empty =
		session.items.length === 0 && !session.retry && !sending && session.status === "idle" && !session.compacting;

	const [renaming, setRenaming] = useState<string>();
	const firstUser = session.history ? undefined : session.items.find((i) => i.kind === "user");
	const headerTitle =
		(session.name ? titleText(session.name) : undefined) ??
		(firstUser?.kind === "user" ? titleText(firstUser.text.split("\n")[0] ?? "").slice(0, 80) : undefined) ??
		(summary ? sessionTitle(summary) : t("common.untitledSession"));

	return (
		<div
			data-side-panel-open={panelVisible ? "true" : undefined}
			className="@container/panels relative flex min-h-0 flex-1 overflow-clip"
		>
			<div className={cn("flex min-w-0 flex-1 flex-col", panelVisible && "@max-[42.5rem]/panels:invisible")}>
				<header
					data-tauri-drag-region="deep"
					className="window-chat-header @container/header flex min-h-12 shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/50 bg-background/85 px-5 py-1.5 backdrop-blur-md @max-md/panels:border-foreground/10 @max-md/panels:pr-3"
				>
					{!empty && (
						<div
							className="hidden max-w-[30%] items-center gap-2 text-xs text-muted-foreground/85 @md/header:flex"
							title={displayPath(session.cwd, environment?.homeDir)}
						>
							<ProjectIcon className="size-3.5 shrink-0" />
							<span className="truncate">{projectTitle(targetOf(session), projects)}</span>
							<ChevronRight className="size-3.5 shrink-0 opacity-60" />
						</div>
					)}
					<div className="min-w-[min(5rem,100%)] flex-1">
						{!session.readOnly && renaming === session.sessionId ? (
							<SessionNameInput
								session={summary}
								initialName={session.name ?? headerTitle}
								className="max-w-sm"
								close={() => setRenaming(undefined)}
							/>
						) : !session.readOnly ? (
							<button
								type="button"
								onClick={() => setRenaming(session.sessionId)}
								title={[t("sessionMenu.clickToRename"), displayPath(session.cwd, environment?.homeDir)]
									.filter(Boolean)
									.join("\n")}
								className="-ml-2 inline-flex max-w-full items-center rounded-lg px-2 py-1 text-left text-sm font-medium tracking-[-0.01em] text-foreground transition-colors hover:bg-foreground/[0.05]"
							>
								<span className="truncate">{headerTitle || t("common.untitledSession")}</span>
							</button>
						) : (
							<div className="truncate text-sm font-medium" title={displayPath(session.cwd, environment?.homeDir)}>
								{headerTitle || t("common.untitledSession")}
							</div>
						)}
					</div>
					<div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-1">
						<HeaderActions sessionId={session.sessionId} position="status" />
						{canTrust && <ProjectTrustIndicator session={session} />}
						{!session.readOnly && summary && mayWork && (
							<ShareButton key={`share:${session.sessionId}`} session={summary} />
						)}
						{!session.readOnly && mayWork && (
							<>
								<HeaderActions sessionId={session.sessionId} position="controls" />
								{hasSkills && (
									<SkillPicker key={session.sessionId} skills={session.skills ?? []} disabled={!writable} />
								)}
							</>
						)}
						{!session.readOnly && summary && (
							<SessionMenu
								key={`menu:${session.sessionId}`}
								header
								session={summary}
								onRename={() => setRenaming(session.sessionId)}
							/>
						)}
						<ToolDisplayMenu />
						<QuickOpenButton />
						<SidePanelToggle />
					</div>
				</header>
				{empty ? (
					// Over the top of a blank session, so it never moves the centered composer when switching projects.
					<div className="relative z-10 h-0">
						<div className="absolute inset-x-0 top-0">{canTrust && <ProjectTrustBanner session={session} />}</div>
					</div>
				) : (
					canTrust && <ProjectTrustBanner session={session} />
				)}
				{mainPane ?? (
					<>
						{empty ? (
							// A blank session: greeting, folder and composer sit together in the middle, like a draft.
							<div className="flex min-h-0 flex-[1] flex-col items-center justify-end gap-4 px-6 pb-7 text-center">
								<div className="flex size-13 items-center justify-center rounded-2xl bg-card shadow-[0_2px_12px_-3px_rgb(0_0_0/0.08),0_1px_2px_rgb(0_0_0/0.04)] ring-1 ring-foreground/[0.06] dark:ring-white/[0.08]">
									<Mark className="size-6 text-foreground" />
								</div>
								<h1 className="text-[clamp(22px,3.6cqi,28px)] font-semibold tracking-[-0.025em]">
									{t("chat.welcome")}
								</h1>
								<ModelSetupHint />
							</div>
						) : (
							<SessionContent
								key={`transcript:${session.sessionId}`}
								sessionId={session.sessionId}
								component={Transcript}
							/>
						)}

						<PendingInteractions session={session} />
						{!session.readOnly && !mayWork && (
							<div className="mx-auto mb-4 flex w-full max-w-3xl items-center gap-2.5 rounded-2xl bg-foreground/[0.04] px-4 py-3 text-sm text-muted-foreground">
								<Eye className="size-4 shrink-0" />
								{t("chat.viewOnly")}
							</div>
						)}
						{!session.readOnly && mayWork && (
							<>
								<Composer key={`composer:${session.sessionId}`} session={session} />
								{/* Keeps the composer in the middle of a blank session, folder below; it drops to the bottom once the chat starts. */}
								{empty && (
									<div className="-mt-3 flex flex-1 justify-center">
										<div className="h-fit">
											<ProjectPicker session={session} />
										</div>
									</div>
								)}
							</>
						)}
					</>
				)}
			</div>
			<Fragment key={JSON.stringify([environment?.id, session.sessionId, session.cwd])}>
				<SidePanel cwd={session.cwd} />
				<QuickOpen cwd={session.cwd} />
			</Fragment>
		</div>
	);
}

/** Only the growing assistant tail and tool payloads can bypass the frame. Other session changes
 * (approval, branch, title, usage, queue, permission, completion...) always reach the controls. */
export const ChatView = memo(Frame, ({ session: a }, { session: b }) => {
	if (a === b) return true;
	if (a.status !== "running" || b.status !== "running") return false;
	if (a.items !== b.items) {
		const before = a.items.at(-1),
			after = b.items.at(-1);
		if (
			a.items.length !== b.items.length ||
			before?.kind !== "assistant" ||
			after?.kind !== "assistant" ||
			!before.streaming ||
			!after.streaming ||
			before.id !== after.id ||
			a.items.find((i) => i.kind === "user") !== b.items.find((i) => i.kind === "user")
		)
			return false;
	}
	const keys = Object.keys(a) as (keyof SessionState)[];
	return (
		keys.length === Object.keys(b).length &&
		keys.every((key) => key === "items" || key === "tools" || a[key] === b[key])
	);
});
