import type { SessionState } from "@argonium/shared";
import { Check, ChevronDown, Folder, FolderPlus, MessageSquare } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { draftKey, loadDraft, saveDraft } from "@/lib/drafts";
import { FOLDERLESS, targetOf } from "@/lib/folderless";
import { displayPath, projectTitle } from "@/lib/format";
import { expandPastes } from "@/lib/pastes";
import { groupByProject, projectSections, visibleProjects } from "@/lib/session-order";
import { useApp } from "@/stores/app";
import { useProjectLayout } from "@/stores/project-layout";

/**
 * Project switch for a session that has no messages yet: moves to (or opens) a blank session in the chosen
 * folder and carries the unsent text over, so picking a folder feels like editing one draft.
 */
export function ProjectPicker({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const environment = useApp((s) => s.environment);
	const gateway = useApp((s) => s.gatewayUrl);
	const { labels, order } = useProjectLayout(gateway, environment?.id);
	const sessions = useApp((s) => s.sessions);
	const projects = useApp((s) => s.projects);
	const newSession = useApp((s) => s.newSession);
	const promptAddProject = useApp((s) => s.promptAddProject);
	const opening = useApp((s) => s.openingSession);
	const canFolderless = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("sessions.folderless"),
	);
	const groups = useMemo(
		() =>
			projectSections(visibleProjects(groupByProject(sessions, projects, "")), labels, order)
				.map(({ group }) => group)
				.filter((g) => g.cwd !== FOLDERLESS),
		[sessions, projects, labels, order],
	);
	const target = targetOf(session);
	const folderless = target === FOLDERLESS;
	const label = (cwd: string, name?: string) => name?.trim() || projectTitle(cwd, projects);
	const current = groups.find((g) => g.cwd === target);

	const switchTo = async (next: string) => {
		if (next === target) return;
		const envId = environment?.id;
		const fromKey = draftKey(session);
		await newSession(next);
		// The old composer saves its text when it unmounts; hand that text to the new one.
		await new Promise((resolve) => setTimeout(resolve));
		const draft = loadDraft(envId, fromKey);
		const to = useApp.getState().activeSessionId;
		if (!draft.text.trim() || !to || to === session.sessionId) return;
		saveDraft(envId, fromKey, "");
		useApp.setState((s) => ({ composerDrafts: { ...s.composerDrafts, [to]: expandPastes(draft.text, draft.pastes) } }));
	};

	return (
		<DropdownMenu>
			<DropdownMenuTrigger
				disabled={opening}
				title={folderless ? undefined : displayPath(session.cwd, environment?.homeDir)}
				className="inline-flex max-w-72 items-center gap-1.5 rounded-full px-3 py-1 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted data-[state=open]:text-foreground"
			>
				{folderless ? <MessageSquare className="size-3.5 shrink-0" /> : <Folder className="size-3.5 shrink-0" />}
				<span className="truncate">{label(target, current?.name)}</span>
				<ChevronDown className="size-3.5 shrink-0 opacity-60" />
			</DropdownMenuTrigger>
			<DropdownMenuContent align="center" className="w-64">
				{groups.length > 0 && (
					<>
						<DropdownMenuLabel className="text-xs text-muted-foreground">{t("chat.projects")}</DropdownMenuLabel>
						{groups.map((g) => (
							<DropdownMenuItem
								key={g.cwd}
								onSelect={() => void switchTo(g.cwd)}
								title={displayPath(g.cwd, environment?.homeDir)}
							>
								<Folder />
								<span className="min-w-0 flex-1 truncate">{label(g.cwd, g.name)}</span>
								{g.cwd === target && <Check className="ml-auto" />}
							</DropdownMenuItem>
						))}
					</>
				)}
				{canFolderless && (
					<>
						{groups.length > 0 && <DropdownMenuSeparator />}
						<DropdownMenuItem onSelect={() => void switchTo(FOLDERLESS)}>
							<MessageSquare />
							<span className="flex-1">{t("common.noFolder")}</span>
							{folderless && <Check className="ml-auto" />}
						</DropdownMenuItem>
					</>
				)}
				<DropdownMenuSeparator />
				<DropdownMenuItem onSelect={() => void promptAddProject()}>
					<FolderPlus />
					{t("common.addProject")}…
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
