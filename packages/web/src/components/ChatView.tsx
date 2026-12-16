import type { SessionState } from "@argonium/shared";
import { Eye } from "lucide-react";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { AnsiBlock } from "@/components/AnsiBlock";
import { Composer } from "@/components/Composer";
import { PendingInteractions } from "@/components/PendingInteractions";
import { ProjectPicker } from "@/components/ProjectPicker";
import { ProjectTrustBanner, ProjectTrustIndicator } from "@/components/ProjectTrust";
import { QuickOpen, QuickOpenButton } from "@/components/QuickOpen";
import { PermissionPicker } from "@/components/SessionControls";
import { SessionMenu, SessionNameInput } from "@/components/SessionMenu";
import { SidePanel, SidePanelToggle } from "@/components/SidePanel";
import { SkillPicker } from "@/components/SkillPicker";
import { Transcript } from "@/components/Transcript";
import { HeaderActions } from "@/gui/adapters/header";
import { useMainPane } from "@/gui/adapters/main-pane";
import { displayPath, sessionTitle } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { useCanWorkIn } from "@/stores/users";

export function ChatView({ session }: { session: SessionState }) {
	const { t } = useTranslation();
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
	// A first message on its way (or a run without one) already shows in the transcript.
	const empty =
		session.items.length === 0 && !session.retry && !sending && session.status === "idle" && !session.compacting;

	const [renaming, setRenaming] = useState<string>();
	const firstUser = session.items.find((i) => i.kind === "user");
	const headerTitle =
		session.name ??
		(firstUser?.kind === "user" ? firstUser.text.split("\n")[0]?.slice(0, 80) : undefined) ??
		(summary ? sessionTitle(summary) : t("common.untitledSession"));

	return (
		<div
			data-side-panel-open={panelVisible ? "true" : undefined}
			className="@container/panels relative flex min-h-0 flex-1"
		>
			<div className={cn("flex min-w-0 flex-1 flex-col", panelVisible && "@max-[42.5rem]/panels:invisible")}>
				<header className="window-chat-header @container/header flex h-12 shrink-0 items-center gap-1 px-4">
					<div className="min-w-0 flex-1">
						{!session.readOnly && renaming === session.sessionId ? (
							<SessionNameInput
								session={summary}
								initialName={headerTitle}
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
								className="-ml-1.5 inline-flex max-w-full items-center rounded-md px-1.5 py-1 text-left text-sm font-medium text-foreground transition-colors hover:bg-muted/70"
							>
								<span className="truncate">{headerTitle || t("common.untitledSession")}</span>
							</button>
						) : (
							<div className="truncate text-sm font-medium" title={displayPath(session.cwd, environment?.homeDir)}>
								{headerTitle || t("common.untitledSession")}
							</div>
						)}
					</div>
					<div className="flex shrink-0 items-center gap-0.5">
						<HeaderActions sessionId={session.sessionId} position="status" />
						<ProjectTrustIndicator session={session} />
						{!session.readOnly && mayWork && (
							<>
								<PermissionPicker session={session} />
								<HeaderActions sessionId={session.sessionId} position="controls" />
								{hasSkills && session.skills && (
									<SkillPicker key={session.sessionId} skills={session.skills} disabled={!writable} />
								)}
							</>
						)}
						{!session.readOnly && summary && (
							<SessionMenu header session={summary} onRename={() => setRenaming(session.sessionId)} />
						)}
						<QuickOpenButton />
						<SidePanelToggle />
					</div>
				</header>
				{empty ? (
					// Over the top of a blank session, so it never moves the centered composer when switching projects.
					<div className="relative z-10 h-0">
						<div className="absolute inset-x-0 top-0">
							<ProjectTrustBanner session={session} />
						</div>
					</div>
				) : (
					<ProjectTrustBanner session={session} />
				)}
				{mainPane ?? (
					<>
						{empty ? (
							// A blank session: greeting, folder and composer sit together in the middle, like a draft.
							<div className="flex min-h-0 flex-[1] flex-col items-center justify-end gap-2 px-6 pb-4 text-center">
								{session.extensionChrome?.header?.length ? (
									// pi's setHeader: shown at the start of a session, above the chat.
									<AnsiBlock lines={session.extensionChrome.header} className="mb-4 max-w-full text-left" />
								) : null}
								<h1 className="text-2xl font-medium tracking-tight">{t("chat.welcome")}</h1>
							</div>
						) : (
							<Transcript key={`transcript:${session.sessionId}`} session={session} />
						)}

						<PendingInteractions session={session} />
						{!session.readOnly && !mayWork && (
							<div className="mx-auto mb-4 flex w-full max-w-3xl items-center gap-2.5 rounded-2xl bg-foreground/[0.04] px-4 py-3 text-[13px] text-muted-foreground">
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
			<Fragment key={environment?.id}>
				<SidePanel cwd={session.cwd} />
				<QuickOpen cwd={session.cwd} />
			</Fragment>
		</div>
	);
}
