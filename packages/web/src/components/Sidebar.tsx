import type { SessionSummary } from "@argonium/shared";
import {
	Archive,
	ArrowDownToLine,
	ChevronRight,
	Folder,
	FolderOpen,
	FolderPlus,
	Loader2,
	MessageSquare,
	PanelLeft,
	Pin,
	Plus,
	Search,
	Settings,
	SquarePen,
	X,
} from "lucide-react";
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Mark } from "@/components/conversation/Mark";
import { DesktopUpdateBanner } from "@/components/DesktopUpdateBanner";
import { EnvironmentSwitcher } from "@/components/EnvironmentSwitcher";
import { ResizeHandle } from "@/components/ResizeHandle";
import { SessionContextMenu, SessionNameInput, useSessionActions } from "@/components/SessionMenu";
import { preloadSettings } from "@/components/settings/SettingsHost";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { FOLDERLESS, targetOf } from "@/lib/folderless";
import { basename, projectTitle, relativeTime, sessionTitle } from "@/lib/format";
import {
	canMoveProject,
	groupByProject,
	groupByStatus,
	moveProject,
	pinnedSessions,
	projectSections,
	SESSION_PAGE_SIZE,
	sessionPage,
	visibleProjects,
} from "@/lib/session-order";
import { shortcutLabels } from "@/lib/shortcuts";
import { reducedMotion } from "@/lib/smooth-text";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { hasDesktopUpdate, useDesktop } from "@/stores/desktop";
import { saveProjectLayout, useProjectLayout } from "@/stores/project-layout";
import { openSettings } from "@/stores/settings";
import { SIDEBAR_DEFAULT_WIDTH, SIDEBAR_MIN_WIDTH, useSidebar } from "@/stores/sidebar";

/** Dragging the edge this far below the minimum width hides the sidebar. */
const COLLAPSE_DRAG_THRESHOLD = SIDEBAR_MIN_WIDTH - 80;

/** Shows and hides the sidebar. Fixed in the top-left corner (after the macOS traffic lights). */
export function SidebarToggle() {
	const { t } = useTranslation();
	const collapsed = useSidebar((s) => s.collapsed);
	const toggle = useSidebar((s) => s.toggle);
	useEffect(() => {
		document.documentElement.toggleAttribute("data-sidebar-collapsed", collapsed);
	}, [collapsed]);
	const label = t(collapsed ? "sidebar.expand" : "sidebar.collapse", { shortcut: shortcutLabels.toggleSidebar });
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant="ghost"
					size="icon-sm"
					className="sidebar-toggle text-muted-foreground hover:text-foreground"
					aria-label={label}
					aria-expanded={!collapsed}
					onClick={toggle}
				>
					<PanelLeft />
				</Button>
			</TooltipTrigger>
			<TooltipContent side="bottom">{label}</TooltipContent>
		</Tooltip>
	);
}

/** The sidebar's right edge: drag to resize (far enough left hides it), double-click for the default width. */
function SidebarResizeHandle() {
	const { t } = useTranslation();
	const width = useSidebar((s) => s.width);
	const collapsed = useSidebar((s) => s.collapsed);
	const { setWidth, setCollapsed, setResizing } = useSidebar.getState();
	// The width when the drag started, restored when the drag hides the sidebar.
	const before = useRef(width);
	return (
		<ResizeHandle
			label={t("sidebar.resize")}
			width={width}
			min={SIDEBAR_MIN_WIDTH}
			direction={1}
			disabled={collapsed}
			onResizingChange={(resizing) => {
				if (resizing) before.current = useSidebar.getState().width;
				setResizing(resizing);
			}}
			onReset={() => setWidth(SIDEBAR_DEFAULT_WIDTH)}
			onResize={(next) => {
				if (next < COLLAPSE_DRAG_THRESHOLD) {
					if (!useSidebar.getState().collapsed) {
						setWidth(before.current);
						setCollapsed(true);
					}
					return;
				}
				if (useSidebar.getState().collapsed) setCollapsed(false);
				setWidth(next);
			}}
		/>
	);
}

/** Sessions a project shows before "Show more". */
const COLLAPSED_SESSIONS = 5;

function ProjectNameInput({ cwd, initialName, close }: { cwd: string; initialName?: string; close: () => void }) {
	const { t } = useTranslation();
	const defaultName = basename(cwd) || cwd;
	const [name, setName] = useState(initialName ?? defaultName);
	const committed = useRef(false);
	const commit = () => {
		if (committed.current) return;
		committed.current = true;
		const trimmed = name.trim();
		const next = trimmed === defaultName ? "" : trimmed;
		if (next !== (initialName ?? "")) void useApp.getState().updateProject({ cwd, name: next });
		close();
	};
	return (
		<Input
			aria-label={t("settings.general.projectName")}
			placeholder={defaultName}
			className="h-7 flex-1 text-sm"
			value={name}
			autoFocus
			onFocus={(e) => e.target.select()}
			onBlur={() => close()}
			onChange={(e) => setName(e.target.value)}
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				if (e.key === "Escape") {
					committed.current = true;
					close();
				}
				if (e.key === "Enter") commit();
			}}
		/>
	);
}

const SessionList = memo(function SessionList({
	sessions,
	cwd,
	query,
	normalLimit,
	setNormalLimit,
}: {
	sessions: SessionSummary[];
	/** The pinned section has no project of its own. */
	cwd?: string;
	query: string;
	normalLimit?: number;
	setNormalLimit: (cwd: string | undefined, limit: number) => void;
}) {
	const { t } = useTranslation();
	const activeSessionId = useApp((s) => s.activeSessionId);
	const showProject = cwd === undefined;
	const initial = showProject || query ? SESSION_PAGE_SIZE : COLLAPSED_SESSIONS;
	// Searching has its own limit: a broad match must not open the full project.
	const [searchPage, setSearchPage] = useState<{ query: string; limit: number }>();
	const searchLimit = searchPage?.query === query ? searchPage.limit : undefined;
	const limit = (query ? searchLimit : normalLimit) ?? initial;
	const setLimit = (limit: number) => (query ? setSearchPage({ query, limit }) : setNormalLimit(cwd, limit));
	const { shown, more, nextLimit } = sessionPage(sessions, limit, activeSessionId);
	const list = useRef<HTMLUListElement>(null);
	// Only animate rows added after the first paint.
	const [ready, setReady] = useState(false);
	useEffect(() => setReady(true), []);
	const canCollapse = limit > initial && sessions.length > initial;
	return (
		<>
			<ul ref={list} data-ready={ready || undefined}>
				{shown.map((session) => (
					<SessionRow key={session.sessionId} session={session} showProject={showProject} />
				))}
			</ul>
			{(more > 0 || canCollapse) && (
				<div className={cn("flex text-xs text-muted-foreground", showProject ? "pl-1" : "pl-6.5")}>
					{more > 0 && (
						<button
							type="button"
							className="flex-1 rounded-md px-1 py-1 text-left hover:bg-sidebar-accent/60 hover:text-foreground"
							onClick={() => setLimit(nextLimit)}
						>
							{t("sidebar.showMore", { count: more })}
						</button>
					)}
					{canCollapse && (
						<button
							type="button"
							className="rounded-md px-1 py-1 text-left only:flex-1 hover:bg-sidebar-accent/60 hover:text-foreground"
							onClick={() => {
								list.current?.firstElementChild?.scrollIntoView({ block: "nearest" });
								setLimit(initial);
							}}
						>
							{t("sidebar.showLess")}
						</button>
					)}
				</div>
			)}
		</>
	);
});

const SessionRow = memo(function SessionRow({
	session,
	showProject,
}: {
	session: SessionSummary;
	showProject: boolean;
}) {
	const { t } = useTranslation();
	const [editing, setEditing] = useState(false);
	const active = useApp((s) => s.activeSessionId === session.sessionId);
	const unseenOutcome = useApp((s) => s.unseenSessions[session.sessionId]);
	// A tracked session's mirror is fresher than the list; other sessions fall back to the summary.
	const awaitingInput = useApp((s) => {
		const state = s.sessionStates[session.sessionId];
		return state ? state.pendingInteractions.length > 0 : Boolean(session.awaitingInput);
	});
	const openSession = useApp((s) => s.openSession);
	const projects = useApp((s) => s.projects);
	const { actions, onCloseAutoFocus, deleteDialog } = useSessionActions(session, () => setEditing(true));
	const title = sessionTitle(session);
	const archiveLabel = t("sessionMenu.archive");
	const canArchive = Boolean(session.sessionPath) && !session.running;
	const projectLabel = showProject ? projectTitle(targetOf(session), projects) : undefined;
	// Fade out without resizing every project below the row on every frame.
	const [leaving, setLeaving] = useState(false);
	const archive = async () => {
		setLeaving(true);
		if (!document.hidden && !reducedMotion()) await new Promise((resolve) => setTimeout(resolve, 140));
		await useApp.getState().setArchived(session, true);
		// Still mounted means the request failed (the store already toasted): bring the row back.
		setLeaving(false);
	};

	return (
		<li
			inert={leaving}
			className={cn(
				"motion-safe:transition-[opacity,translate] duration-150 ease-out",
				"in-data-ready:starting:-translate-y-1 in-data-ready:starting:opacity-0",
				leaving && "-translate-x-2 opacity-0",
			)}
		>
			<div className="group/row relative min-h-0 overflow-hidden">
				{editing ? (
					<SessionNameInput session={session} close={() => setEditing(false)} />
				) : (
					<SessionContextMenu actions={actions} onCloseAutoFocus={onCloseAutoFocus}>
						<button
							type="button"
							onClick={() => {
								dismissDrawer();
								void openSession(session);
							}}
							title={[title, showProject && session.cwd, relativeTime(session.modifiedAt)].filter(Boolean).join("\n")}
							className={cn(
								"flex w-full min-w-0 items-center gap-2 rounded-lg py-1.5 pr-9 text-left text-[13px] text-sidebar-foreground/75 transition-colors hover:bg-sidebar-accent/60 hover:text-sidebar-foreground data-[state=open]:bg-sidebar-accent/60",
								// Rows under a project line up with its name, past the folder icon.
								showProject ? "pl-2" : "pl-7.5",
								active && "bg-sidebar-accent font-medium text-sidebar-foreground hover:bg-sidebar-accent",
							)}
						>
							<span className="min-w-0 flex-1 truncate">{title}</span>
							{projectLabel && (
								<span className="max-w-24 shrink-0 truncate text-xs font-normal text-muted-foreground">
									{projectLabel}
								</span>
							)}
							<span
								className={cn(
									"flex min-w-6 shrink-0 justify-end",
									canArchive && "group-hover/row:invisible group-focus-within/row:invisible",
								)}
							>
								{awaitingInput ? (
									<span
										role="img"
										aria-label={t("sidebar.statusAwaitingInput")}
										title={t("sidebar.statusAwaitingInput")}
										className="argon-breathe size-2 rounded-full bg-amber-500 dark:bg-amber-400"
									/>
								) : session.running ? (
									<span
										role="img"
										aria-label={t("sidebar.statusRunning")}
										title={t("sidebar.statusRunning")}
										className="argon-breathe size-2 rounded-full bg-neutral-500 dark:bg-neutral-400"
									/>
								) : unseenOutcome === "completed" ? (
									<span
										role="img"
										aria-label={t("sidebar.statusCompleted")}
										title={t("sidebar.statusCompleted")}
										className="size-2 rounded-full bg-blue-500 dark:bg-blue-400"
									/>
								) : unseenOutcome === "error" ? (
									<span
										role="img"
										aria-label={t("sidebar.statusFailed")}
										title={t("sidebar.statusFailed")}
										className="size-2 rounded-full bg-red-500"
									/>
								) : null}
							</span>
						</button>
					</SessionContextMenu>
				)}
				{!editing && canArchive && (
					<button
						type="button"
						aria-label={`${archiveLabel}: ${title}`}
						title={archiveLabel}
						onClick={() => void archive()}
						className="absolute inset-y-0 right-1.5 my-auto flex size-6 items-center justify-center rounded-md text-muted-foreground/60 opacity-0 transition-[color,background-color,opacity] outline-none group-focus-within/row:opacity-100 group-hover/row:opacity-100 hover:bg-sidebar-foreground/8 hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
					>
						<Archive className="size-3.5" />
					</button>
				)}
			</div>
			{deleteDialog}
		</li>
	);
});

/** Confirms deleting every saved session of a project; the folder and its files are never touched. */
function DeleteProjectSessionsDialog({ cwd: requested, close }: { cwd: string | undefined; close: () => void }) {
	const { t } = useTranslation();
	// Keep the last project while the dialog animates closed, so its text does not blank out.
	const [cwd, setCwd] = useState(requested);
	useEffect(() => {
		if (requested !== undefined) setCwd(requested);
	}, [requested]);
	const sessions = useApp((s) => s.sessions);
	const projects = useApp((s) => s.projects);
	const targets = useMemo(
		() => (cwd ? sessions.filter((s) => targetOf(s) === cwd && s.sessionPath) : []),
		[sessions, cwd],
	);
	const running = targets.filter((s) => s.running).length;
	const name = cwd ? projects.find((p) => p.cwd === cwd)?.name?.trim() || projectTitle(cwd) : "";
	return (
		<Dialog open={requested !== undefined} onOpenChange={(open) => !open && close()}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("sidebar.deleteSessionsTitle", { name })}</DialogTitle>
					<DialogDescription>{t("sidebar.deleteSessionsDescription", { count: targets.length })}</DialogDescription>
				</DialogHeader>
				{cwd && (
					<p className="truncate text-xs text-muted-foreground" title={cwd}>
						{cwd}
					</p>
				)}
				{running > 0 && (
					<p className="text-sm text-destructive">{t("sidebar.deleteSessionsRunning", { count: running })}</p>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={close}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						disabled={targets.length === 0}
						onClick={() => {
							if (cwd) void useApp.getState().deleteProjectSessions(cwd);
							close();
						}}
					>
						{t("sidebar.deleteSessionsConfirm", { count: targets.length })}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function CollapsedProjectStatus({ sessions }: { sessions: SessionSummary[] }) {
	const { t } = useTranslation();
	const status = useApp((s) => {
		let running = false;
		for (const item of sessions) {
			const state = s.sessionStates[item.sessionId];
			const awaiting = state ? state.pendingInteractions.length > 0 : Boolean(item.awaitingInput);
			if (awaiting) return "awaiting" as const;
			if (item.running || state?.status === "running") running = true;
		}
		return running ? ("running" as const) : ("idle" as const);
	});
	return (
		<span className="mr-1 flex shrink-0 items-center gap-1.5 text-[11px] tabular-nums text-muted-foreground/70">
			{status === "awaiting" ? (
				<span
					role="img"
					aria-label={t("sidebar.statusAwaitingInput")}
					title={t("sidebar.statusAwaitingInput")}
					className="argon-breathe size-2 rounded-full bg-amber-500 dark:bg-amber-400"
				/>
			) : status === "running" ? (
				<span
					role="img"
					aria-label={t("sidebar.statusRunning")}
					title={t("sidebar.statusRunning")}
					className="argon-breathe size-2 rounded-full bg-neutral-500 dark:bg-neutral-400"
				/>
			) : null}
			<span>{sessions.length}</span>
		</span>
	);
}

function dismissDrawer() {
	const sidebar = useSidebar.getState();
	if (sidebar.narrow) sidebar.setCollapsed(true);
}
export function Sidebar() {
	const narrow = useSidebar((s) => s.narrow);
	useLayoutEffect(() => {
		const media = window.matchMedia("(max-width: 48rem)");
		const sync = () => useSidebar.getState().setNarrow(media.matches);
		sync();
		media.addEventListener("change", sync);
		return () => media.removeEventListener("change", sync);
	}, []);
	const { t } = useTranslation();
	const sessions = useApp((s) => s.sessions);
	const environment = useApp((s) => s.environment);
	const promptAddProject = useApp((s) => s.promptAddProject);
	const newSession = useApp((s) => s.newSession);
	const projects = useApp((s) => s.projects);
	const search = useApp((s) => s.search);
	const updateProject = useApp((s) => s.updateProject);
	const removeProject = useApp((s) => s.removeProject);
	const canFolderless = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("sessions.folderless"),
	);
	// "No folder" is always listed when the backend offers it, like an added project with no sessions yet.
	const effectiveProjects = useMemo(
		() => (canFolderless ? [...projects, { cwd: FOLDERLESS, addedAt: 1, name: t("common.noFolder") }] : projects),
		[projects, canFolderless, t],
	);
	// Archived sessions are not listed here; they live in Settings → Archived sessions.
	const groups = useMemo(
		() => visibleProjects(groupByProject(sessions, effectiveProjects, search)),
		[sessions, effectiveProjects, search],
	);
	const pinned = useMemo(
		() => pinnedSessions(sessions, search, effectiveProjects),
		[sessions, search, effectiveProjects],
	);
	const [byStatus, setByStatus] = useState(false);
	const gateway = useApp((s) => s.gatewayUrl);
	const { key: groupKey, labels, order, collapsed: collapsedProjects } = useProjectLayout(gateway, environment?.id);
	const setProjectCollapsed = (cwd: string, nextCollapsed: boolean) => {
		if (collapsedProjects.has(cwd) === nextCollapsed) return;
		const next = new Set(collapsedProjects);
		if (nextCollapsed) next.add(cwd);
		else next.delete(cwd);
		try {
			saveProjectLayout(groupKey, { collapsed: next });
		} catch {
			toast.error(t("sidebar.collapseError"));
		}
	};
	const rows = useMemo(() => projectSections(groups, labels, order), [groups, labels, order]);
	const [editGroup, setEditGroup] = useState<{ key: string; cwd: string; name: string; error?: boolean }>();
	const pendingGroup = useRef<string>(undefined);
	const saveGroup = () => {
		if (!editGroup || editGroup.key !== groupKey) return;
		const next = new Map(labels);
		const name = editGroup.name.trim();
		if (name) next.set(editGroup.cwd, name);
		else next.delete(editGroup.cwd);
		try {
			saveProjectLayout(groupKey, { labels: next });
			setEditGroup(undefined);
		} catch {
			setEditGroup({ ...editGroup, error: true });
		}
	};
	const buckets = byStatus ? groupByStatus(groups, pinned) : [];
	// Keep expansion when a search temporarily removes a project from the sidebar.
	const [limits, setLimits] = useState<ReadonlyMap<string | undefined, number>>(new Map());
	const setNormalLimit = useCallback((cwd: string | undefined, limit: number) => {
		setLimits((current) => new Map(current).set(cwd, limit));
	}, []);
	const query = search.trim().toLowerCase();
	const [drag, setDrag] = useState<{ key: string; cwd: string }>();
	const [dropTarget, setDropTarget] = useState<string>();
	const dragIndex = drag?.key === groupKey ? rows.findIndex(({ group }) => group.cwd === drag.cwd) : -1;
	const endDrag = () => {
		setDrag(undefined);
		setDropTarget(undefined);
	};
	const reorder = (from: number, to: number) => {
		// A filtered list would overwrite the saved positions of the missing rows.
		if (query) return;
		const next = moveProject(rows, from, to);
		if (!next) return;
		try {
			saveProjectLayout(groupKey, { order: next });
		} catch {
			toast.error(t("sidebar.orderError"));
		}
	};
	const sessionList = (sessions: SessionSummary[], cwd?: string, limitKey = cwd) => (
		<SessionList
			sessions={sessions}
			cwd={cwd}
			query={query}
			normalLimit={limits.get(limitKey)}
			setNormalLimit={limitKey === cwd ? setNormalLimit : (_, limit) => setNormalLimit(limitKey, limit)}
		/>
	);
	const [renamingCwd, setRenamingCwd] = useState<string>();
	const pendingRename = useRef<string | undefined>(undefined);
	const [deletingCwd, setDeletingCwd] = useState<string>();
	const pendingDelete = useRef<string | undefined>(undefined);

	const collapsed = useSidebar((s) => s.collapsed);
	const savedWidth = useSidebar((s) => s.width);
	const width = narrow ? "min(20rem,88vw)" : savedWidth;
	const resizing = useSidebar((s) => s.resizing);
	const desktopUpdate = useDesktop((s) => s.update);
	const setUpdateDialogOpen = useDesktop((s) => s.setUpdateDialogOpen);
	const showUpdateButton = hasDesktopUpdate(desktopUpdate) && desktopUpdate?.status === "available";
	const updateVersion = desktopUpdate?.latestVersion ?? desktopUpdate?.currentVersion ?? "";
	const updateTooltip =
		desktopUpdate?.status === "downloading"
			? t("sidebar.updateDownloading", { version: updateVersion })
			: desktopUpdate?.status === "downloaded"
				? t("sidebar.updateReady", { version: updateVersion })
				: t("sidebar.updateAvailable", { version: updateVersion });

	return (
		<>
			{narrow && !collapsed && (
				<button
					type="button"
					aria-label={t("sidebar.collapse", { shortcut: shortcutLabels.toggleSidebar })}
					className="fixed inset-0 z-30 bg-black/20"
					onClick={dismissDrawer}
				/>
			)}
			<aside
				onKeyDown={(e) => {
					if (narrow && e.key === "Escape" && !e.defaultPrevented && !(e.target instanceof HTMLInputElement))
						dismissDrawer();
				}}
				inert={collapsed}
				style={{ width, marginRight: collapsed && !narrow ? -savedWidth : 0 }}
				className={cn(
					"window-sidebar shrink-0 overflow-hidden bg-sidebar text-sidebar-foreground",
					narrow ? "fixed inset-y-0 left-0 z-30 shadow-xl" : "relative z-10 border-r border-sidebar-border/75",
					!resizing && "panel-motion",
				)}
			>
				<div className="@container/sidebar flex h-full flex-col">
					<div
						data-tauri-drag-region="deep"
						className="window-sidebar-header flex h-12 shrink-0 items-center gap-1.5 pr-3"
					>
						<Mark className="size-4 text-foreground/85 @max-[248px]/sidebar:hidden" />
						<span className="text-[14.5px] font-semibold tracking-tight text-sidebar-foreground/90">Argonium</span>
					</div>
					<div className="space-y-1.5 px-3 pt-1 pb-2.5">
						<button
							type="button"
							className="flex h-8 w-full items-center gap-2 rounded-lg px-2.5 text-[13px] font-medium text-sidebar-foreground/90 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
							aria-label={t("common.newSession")}
							title={t("sidebar.newSessionShortcut", { shortcut: shortcutLabels.newSession })}
							onClick={() => {
								dismissDrawer();
								void newSession();
							}}
							disabled={!environment}
						>
							<SquarePen className="size-3.5 text-muted-foreground" />
							{t("common.newSession")}
							<kbd className="ml-auto text-[11px] font-normal text-muted-foreground/75">
								{shortcutLabels.newSession}
							</kbd>
						</button>
						<div className="relative flex items-center">
							<Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground/80" />
							<input
								type="text"
								aria-label={t("sidebar.search")}
								placeholder={t("sidebar.search")}
								value={search}
								onChange={(e) => useApp.setState({ search: e.target.value })}
								onKeyDown={(e) => {
									if (!e.nativeEvent.isComposing && e.key === "Escape") useApp.setState({ search: "" });
								}}
								className="h-8 w-full rounded-lg bg-foreground/[0.04] py-1 pr-7 pl-8 text-[13px] text-sidebar-foreground ring-1 ring-inset ring-foreground/[0.06] outline-none transition-colors placeholder:text-muted-foreground/75 hover:bg-foreground/[0.06] focus:bg-background focus:ring-foreground/20"
							/>
							{search && (
								<button
									type="button"
									aria-label={t("sidebar.clearSearch")}
									onClick={() => useApp.setState({ search: "" })}
									className="absolute right-1.5 flex size-5 items-center justify-center rounded-md text-muted-foreground/70 transition-colors hover:bg-sidebar-accent hover:text-sidebar-foreground"
								>
									<X className="size-3" />
								</button>
							)}
						</div>
					</div>
					<div className="mb-2 flex items-center justify-between gap-2 px-3">
						<div className="inline-flex items-center rounded-lg bg-foreground/[0.045] p-0.5">
							{[false, true].map((mode) => (
								<button
									key={String(mode)}
									type="button"
									aria-pressed={byStatus === mode}
									onClick={() => setByStatus(mode)}
									className={cn(
										"rounded-md px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground",
										byStatus === mode &&
											"bg-background text-foreground shadow-2xs ring-1 ring-black/[0.04] dark:bg-white/[0.11] dark:ring-white/[0.06]",
									)}
								>
									{t(mode ? "sidebar.byStatus" : "sidebar.projectsTitle")}
								</button>
							))}
						</div>
						<Button
							variant="ghost"
							size="icon-xs"
							className="size-7 rounded-lg text-muted-foreground hover:bg-sidebar-accent hover:text-foreground"
							aria-label={t("common.addProject")}
							title={t("common.addProject")}
							onClick={() => void promptAddProject()}
							disabled={!environment}
						>
							<FolderPlus className="size-3.5" />
						</Button>
					</div>
					<nav key={String(byStatus)} className="flex-1 overflow-y-auto px-3 pb-2">
						{byStatus &&
							buckets.map(({ id, sessions }) => (
								<section key={id} className="mb-3">
									<h3 className="flex items-center gap-2 px-2 py-1 text-xs font-medium text-muted-foreground">
										<span
											className={cn(
												"size-1.5 rounded-full bg-muted-foreground/40",
												id === "needsInput" && "bg-amber-500",
												id === "running" && "bg-emerald-500",
												id === "failed" && "bg-destructive",
											)}
										/>
										{t(`sidebar.status.${id}`)}
										<span className="ml-auto tabular-nums text-muted-foreground/70">{sessions.length}</span>
									</h3>
									{sessionList(sessions, undefined, `status:${id}`)}
								</section>
							))}
						{byStatus && !buckets.length && groups.length > 0 && (
							<p className="py-5 text-center text-xs text-muted-foreground">{t("sidebar.noSessions")}</p>
						)}
						{groups.length === 0 && pinned.length === 0 && (
							<div className="flex flex-col items-center px-2 py-6 text-center text-sm text-muted-foreground">
								{search ? (
									t("sidebar.noMatch")
								) : (
									<>
										{t("sidebar.noProjects")}
										<Button
											variant="outline"
											size="sm"
											className="mt-3"
											onClick={() => void promptAddProject()}
											disabled={!environment}
										>
											<FolderPlus />
											{t("common.addProject")}
										</Button>
									</>
								)}
							</div>
						)}
						{!byStatus && pinned.length > 0 && (
							<section className="mb-3" aria-label={t("sidebar.pinnedTitle")}>
								<h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{t("sidebar.pinnedTitle")}</h3>
								{sessionList(pinned)}
							</section>
						)}
						{!byStatus && pinned.length > 0 && groups.length > 0 && (
							<h3 className="px-2 py-1 text-xs font-medium text-muted-foreground">{t("sidebar.projectsTitle")}</h3>
						)}
						{!byStatus &&
							rows.map(({ group, heading }, index) => {
								const folderless = group.cwd === FOLDERLESS;
								const isCollapsed = !query && collapsedProjects.has(group.cwd);
								const GroupIcon = folderless ? MessageSquare : isCollapsed ? Folder : FolderOpen;
								const displayName = group.name?.trim() || projectTitle(group.cwd);
								const canMoveUp = !query && canMoveProject(rows[index], rows[index - 1]);
								const canMoveDown = !query && canMoveProject(rows[index], rows[index + 1]);
								const canDrop = !query && canMoveProject(rows[dragIndex], rows[index]);
								return (
									// biome-ignore lint/a11y/noStaticElementInteractions: the entire project is a drop zone; its menu also offers move actions.
									<section
										key={group.cwd}
										className={cn(
											"mb-3",
											dragIndex === index && "opacity-50",
											canDrop &&
												dropTarget === group.cwd &&
												(dragIndex > index ? "shadow-[0_-2px_var(--primary)]" : "shadow-[0_2px_var(--primary)]"),
										)}
										onDragOver={(e) => {
											if (!canDrop) return;
											e.preventDefault();
											e.dataTransfer.dropEffect = "move";
											setDropTarget(group.cwd);
										}}
										onDragLeave={(e) => {
											if (!e.currentTarget.contains(e.relatedTarget as Node | null) && dropTarget === group.cwd)
												setDropTarget(undefined);
										}}
										onDrop={(e) => {
											if (!canDrop) return;
											e.preventDefault();
											reorder(dragIndex, index);
											endDrag();
										}}
									>
										{heading && (
											<h3 className="mx-2 mb-1 truncate border-t pt-2 text-xs font-semibold" title={heading}>
												{heading}
											</h3>
										)}
										{renamingCwd === group.cwd ? (
											<div className="flex items-center gap-1.5 py-0.5 pr-1 pl-2">
												<GroupIcon className="size-3.5 shrink-0 text-muted-foreground/75" />
												<ProjectNameInput
													cwd={group.cwd}
													initialName={group.name}
													close={() => setRenamingCwd(undefined)}
												/>
											</div>
										) : (
											<ContextMenu>
												<ContextMenuTrigger asChild>
													<div className="group/project flex items-center justify-between rounded-md py-1 pr-1 pl-2 data-[state=open]:bg-sidebar-accent/60">
														<button
															type="button"
															aria-expanded={!query ? !isCollapsed : undefined}
															onClick={() => !query && setProjectCollapsed(group.cwd, !isCollapsed)}
															draggable={canMoveUp || canMoveDown}
															onDragStart={(e) => {
																e.dataTransfer.effectAllowed = "move";
																e.dataTransfer.setData("application/x-argonium-project", "move");
																setDrag({ key: groupKey, cwd: group.cwd });
															}}
															onDragEnd={endDrag}
															className={cn(
																"flex min-w-0 flex-1 items-center gap-2 text-left text-[12.5px] font-medium text-muted-foreground transition-colors outline-none group-hover/project:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
																(canMoveUp || canMoveDown) && "cursor-grab",
															)}
															title={folderless ? undefined : group.name ? `${displayName}\n${group.cwd}` : group.cwd}
														>
															<GroupIcon
																className={cn(
																	"size-3.5 shrink-0 text-muted-foreground/75",
																	!query && "group-hover/project:hidden",
																)}
															/>
															{!query && (
																<ChevronRight
																	className={cn(
																		"hidden size-3.5 shrink-0 text-muted-foreground transition-transform group-hover/project:block",
																		!isCollapsed && "rotate-90",
																	)}
																/>
															)}
															<span className="truncate">{displayName}</span>
															{group.pinned && <Pin className="size-3 shrink-0 text-muted-foreground" />}
														</button>
														{isCollapsed && group.sessions.length > 0 && (
															<CollapsedProjectStatus sessions={group.sessions} />
														)}
														<Button
															variant="ghost"
															size="icon-xs"
															aria-label={
																folderless
																	? t("sidebar.newGeneralSession")
																	: t("sidebar.newInProject", { path: displayName })
															}
															className={
																folderless
																	? undefined
																	: "opacity-0 group-hover/project:opacity-100 group-focus-within/project:opacity-100"
															}
															onClick={() => {
																setProjectCollapsed(group.cwd, false);
																dismissDrawer();
																void newSession(group.cwd);
															}}
														>
															<Plus />
														</Button>
													</div>
												</ContextMenuTrigger>
												<ContextMenuContent
													onCloseAutoFocus={(e) => {
														if (pendingGroup.current === group.cwd) {
															e.preventDefault();
															pendingGroup.current = undefined;
															setEditGroup({ key: groupKey, cwd: group.cwd, name: labels.get(group.cwd) ?? "" });
															return;
														}
														if (pendingDelete.current === group.cwd) {
															e.preventDefault();
															pendingDelete.current = undefined;
															setDeletingCwd(group.cwd);
															return;
														}
														if (pendingRename.current !== group.cwd) return;
														e.preventDefault();
														pendingRename.current = undefined;
														setRenamingCwd(group.cwd);
													}}
												>
													<ContextMenuItem
														onSelect={() => {
															setProjectCollapsed(group.cwd, false);
															dismissDrawer();
															void newSession(group.cwd);
														}}
													>
														{t("sidebar.newSession")}
													</ContextMenuItem>
													{!query && (
														<ContextMenuItem onSelect={() => setProjectCollapsed(group.cwd, !isCollapsed)}>
															{t(isCollapsed ? "sidebar.expandProject" : "sidebar.collapseProject")}
														</ContextMenuItem>
													)}
													{/* "No folder" is not a project: nothing to rename, configure, pin, hide or remove. */}
													{!folderless && (
														<>
															<ContextMenuItem
																onSelect={() => {
																	pendingRename.current = group.cwd;
																}}
															>
																{t("sidebar.renameProject")}
															</ContextMenuItem>
															<ContextMenuItem
																onSelect={() => {
																	pendingGroup.current = group.cwd;
																}}
															>
																{t("sidebar.groupProject")}
															</ContextMenuItem>
															<ContextMenuItem onSelect={() => openSettings("general", group.cwd)}>
																{t("sidebar.projectSettings")}
															</ContextMenuItem>
															<ContextMenuSeparator />
															<ContextMenuItem
																onSelect={() => void updateProject({ cwd: group.cwd, pinned: !group.pinned })}
															>
																{group.pinned ? t("sidebar.unpin") : t("sidebar.pin")}
															</ContextMenuItem>
															{(canMoveUp || canMoveDown) && (
																<>
																	<ContextMenuItem disabled={!canMoveUp} onSelect={() => reorder(index, index - 1)}>
																		{t("sidebar.moveUp")}
																	</ContextMenuItem>
																	<ContextMenuItem disabled={!canMoveDown} onSelect={() => reorder(index, index + 1)}>
																		{t("sidebar.moveDown")}
																	</ContextMenuItem>
																</>
															)}
															<ContextMenuSeparator />
															<ContextMenuItem onSelect={() => void removeProject(group.cwd)}>
																{t("sidebar.removeProject")}
															</ContextMenuItem>
															<ContextMenuItem
																variant="destructive"
																disabled={!sessions.some((s) => targetOf(s) === group.cwd && s.sessionPath)}
																onSelect={() => {
																	pendingDelete.current = group.cwd;
																}}
															>
																{t("sidebar.deleteSessions")}
															</ContextMenuItem>
														</>
													)}
												</ContextMenuContent>
											</ContextMenu>
										)}
										{!isCollapsed && (
											<>
												{group.sessions.length === 0 && !pinned.some((session) => targetOf(session) === group.cwd) && (
													<p className="py-1 pr-2 pl-7.5 text-xs text-muted-foreground/70">{t("sidebar.noSessions")}</p>
												)}
												{sessionList(group.sessions, group.cwd)}
											</>
										)}
									</section>
								);
							})}
					</nav>
					<Dialog open={editGroup?.key === groupKey} onOpenChange={(open) => !open && setEditGroup(undefined)}>
						<DialogContent className="sm:max-w-sm">
							<DialogHeader>
								<DialogTitle>{t("sidebar.groupProject")}</DialogTitle>
								<DialogDescription>{t("sidebar.groupHint")}</DialogDescription>
							</DialogHeader>
							<form
								className="space-y-4"
								onSubmit={(e) => {
									e.preventDefault();
									saveGroup();
								}}
							>
								<Input
									autoFocus
									list="project-groups"
									maxLength={60}
									aria-label={t("sidebar.groupProject")}
									value={editGroup?.name ?? ""}
									onChange={(e) => editGroup && setEditGroup({ ...editGroup, name: e.target.value })}
								/>
								<datalist id="project-groups">
									{[...new Set(labels.values())].map((name) => (
										<option value={name} key={name} />
									))}
								</datalist>
								{editGroup?.error && <p className="text-xs text-destructive">{t("sidebar.groupError")}</p>}
								<DialogFooter>
									<Button type="button" variant="outline" onClick={() => setEditGroup(undefined)}>
										{t("common.cancel")}
									</Button>
									<Button type="submit">{t("editor.save")}</Button>
								</DialogFooter>
							</form>
						</DialogContent>
					</Dialog>
					<DeleteProjectSessionsDialog cwd={deletingCwd} close={() => setDeletingCwd(undefined)} />

					<DesktopUpdateBanner />
					<div className="flex items-center gap-2 border-t border-sidebar-border/60 px-3 py-2.5 text-xs text-muted-foreground">
						<EnvironmentSwitcher />
						{showUpdateButton && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="ghost"
										size="icon-xs"
										className="relative text-foreground"
										aria-label={updateTooltip}
										onClick={() => setUpdateDialogOpen(true)}
									>
										{desktopUpdate?.status === "downloading" ? (
											<Loader2 className="animate-spin" />
										) : (
											<ArrowDownToLine />
										)}
										<span
											aria-hidden="true"
											className={cn(
												"absolute top-0.5 right-0.5 size-1.5 rounded-full",
												desktopUpdate?.status === "downloaded" ? "bg-emerald-500" : "bg-sky-500",
											)}
										/>
									</Button>
								</TooltipTrigger>
								<TooltipContent side="top">{updateTooltip}</TooltipContent>
							</Tooltip>
						)}
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("settings.title")}
							title={t("sidebar.settingsShortcut", { shortcut: shortcutLabels.settings })}
							disabled={!environment}
							onPointerEnter={preloadSettings}
							onFocus={preloadSettings}
							onClick={() => openSettings()}
						>
							<Settings />
						</Button>
					</div>
				</div>
			</aside>
			{!narrow && <SidebarResizeHandle />}
		</>
	);
}
