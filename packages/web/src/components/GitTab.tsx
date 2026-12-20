import type { FileDiff, GitChangeKind, GitCommit, GitRepositoryRef, GitStatus, MethodResult } from "@argonium/shared";
import {
	ArrowDown,
	ArrowLeft,
	ArrowUp,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	Cloud,
	ExternalLink,
	GitBranch,
	RotateCw,
	Tag,
} from "lucide-react";
import {
	createContext,
	type ReactNode,
	useCallback,
	useContext,
	useEffect,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { VList, type VListHandle } from "virtua";
import { shallow } from "zustand/vanilla/shallow";
import { type DiffReview, DiffView, diffStats } from "@/components/DiffView";
import { FileIcon } from "@/components/FileIcon";
import { CommitDock, StageButton, useGitWrites } from "@/components/GitActions";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { copyClipboardText } from "@/lib/clipboard";
import { basename, relativeTime } from "@/lib/format";
import {
	commitFileInfo,
	displayCommitDiff,
	type RefBadge,
	refBadges,
	remoteNames,
	sameChanges,
	splitPath,
	type WorkTarget,
	workTargets,
} from "@/lib/git-display";
import { openWorkspaceFile } from "@/lib/git-file";
import { commitListing, GitRefreshPaused, gitQueue, logRefresh, watchGit } from "@/lib/git-refresh";
import { joinPath } from "@/lib/review-format";
import { unifiedToDisplay } from "@/lib/unified-diff";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useDesktopActions } from "@/stores/desktop";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useSidePanel, type WorkspaceTab } from "@/stores/side-panel";

const LOG_PAGE = 20;
const EMPTY_COLLAPSED: string[] = [];

type Load<T> = { status: "loading"; value?: T } | { status: "ready"; value: T } | { status: "error"; message: string };

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function copyToClipboard(text: string, successMessage: string, failMessage: string): void {
	void copyClipboardText(text, () => toast(successMessage), failMessage);
}

function commitMessage(commit: GitCommit): string {
	return commit.body ? `${commit.subject}\n\n${commit.body}` : commit.subject;
}

function RepoHeaderMenu({
	repoRoot,
	status,
	onRefresh,
}: {
	repoRoot: string;
	status?: GitStatus;
	onRefresh: () => void;
}) {
	const { t } = useTranslation();
	const { canOpenLocal, revealLocalPath } = useDesktopActions();
	const branchOrHead = status?.branch ?? status?.head;
	return (
		<ContextMenuContent>
			{branchOrHead && (
				<ContextMenuItem onSelect={() => copyToClipboard(branchOrHead, t("git.copiedBranch"), t("chat.copyFailed"))}>
					{t("git.copyBranchName")}
				</ContextMenuItem>
			)}
			<ContextMenuItem onSelect={() => copyToClipboard(repoRoot, t("files.pathCopied"), t("chat.copyFailed"))}>
				{t("git.copyRepoPath")}
			</ContextMenuItem>
			<ContextMenuItem onSelect={onRefresh}>{t("files.refresh")}</ContextMenuItem>
			{canOpenLocal && (
				<>
					<ContextMenuSeparator />
					<ContextMenuItem onSelect={() => void revealLocalPath(repoRoot)}>
						{t("files.revealInExplorer")}
					</ContextMenuItem>
				</>
			)}
		</ContextMenuContent>
	);
}

function CommitCopyItems({ commit }: { commit: GitCommit }) {
	const { t } = useTranslation();
	return (
		<>
			<ContextMenuItem onSelect={() => copyToClipboard(commit.hash, t("git.copiedHash"), t("chat.copyFailed"))}>
				{t("git.copyCommitHash")}
			</ContextMenuItem>
			<ContextMenuItem onSelect={() => copyToClipboard(commit.shortHash, t("git.copiedHash"), t("chat.copyFailed"))}>
				{t("git.copyShortHash")}
			</ContextMenuItem>
			<ContextMenuItem
				onSelect={() => copyToClipboard(commitMessage(commit), t("git.copiedMessage"), t("chat.copyFailed"))}
			>
				{t("git.copyCommitMessage")}
			</ContextMenuItem>
		</>
	);
}

function gitVisible() {
	return useSidePanel.getState().open && !document.hidden;
}

// Bind follow-up reads (notably status → log) to the connection that rendered this panel.
interface GitConnection {
	key: number;
	mounted: boolean;
	client: ReturnType<typeof getClient>;
	request: ReturnType<typeof gitQueue>;
}
const GitContext = createContext<GitConnection | null>(null);
const connections = new WeakMap<object, GitConnection>();
let serial = 0;
function useGit() {
	const git = useContext(GitContext);
	if (!git) throw new Error("Missing Git connection");
	return git;
}
function useGitRefresh(repoRoot: string | undefined, refresh: (force: boolean) => void) {
	const { client } = useGit();
	const open = useSidePanel((s) => s.open);
	useEffect(() => {
		if (!open || !repoRoot) return;
		return watchGit(client, repoRoot, refresh);
	}, [client, open, repoRoot, refresh]);
}
// ---------------------------------------------------------------------------
// What the detail view shows: one file of the working tree or of a commit
// ---------------------------------------------------------------------------

type ChangeKind = GitChangeKind | "untracked";

type DiffTarget =
	| WorkTarget
	| {
			source: "commit";
			key: string;
			repoRoot: string;
			commit: GitCommit;
			path: string;
			diff?: FileDiff;
			stats: { added: number; removed: number };
			kind: ChangeKind;
			origPath?: string;
	  };

interface Selection {
	items: DiffTarget[];
	index: number;
}

type Select = (items: DiffTarget[], index: number) => void;

// A diff belongs to the particular Git tab, even when a second session uses the same repository.
const selectedDiff = new WeakMap<NonNullable<WorkspaceTab["review"]>, Selection>();

/**
 * Local changes and commit history. A file's diff opens in its own full-height view;
 * the list stays mounted (expansion, scroll) meanwhile.
 */
export function GitTab({ cwd }: { cwd: string }) {
	const connection = useApp((s) => s.connection);
	const sessionId = useApp((s) => s.activeSessionId);
	if (connection?.status !== "connected") return null;
	let git = connections.get(connection);
	if (!git) {
		const client = getClient();
		git = {
			key: ++serial,
			mounted: false,
			client,
			request: gitQueue(
				client,
				() => useApp.getState().connection === connection && client.connection === connection,
				() => !!git?.mounted && gitVisible(),
			),
		};
		connections.set(connection, git);
	}
	return (
		<GitContext value={git}>
			<GitPanel key={JSON.stringify([sessionId, cwd, git.key])} cwd={cwd} />
		</GitContext>
	);
}
function GitPanel({ cwd }: { cwd: string }) {
	const { t } = useTranslation();
	const git = useGit();
	const { request } = git;
	// Activity disconnects effects while hidden. Let immutable commit reads finish, but pause polling.
	useLayoutEffect(() => {
		git.mounted = true;
		return () => {
			git.mounted = false;
		};
	}, [git]);
	const [refreshKey, refreshAll] = useState(0);
	const panelOpen = useSidePanel((s) => s.open);
	const scanId = useRef(0);
	const fileHistory = useGitWorkspace((s) => s.byCwd[cwd]?.fileHistory);
	const clearFileHistory = useGitWorkspace((s) => s.clearFileHistory);
	const [repos, setRepos] = useState<Load<{ repositories: GitRepositoryRef[]; truncated?: boolean }>>({
		status: "loading",
	});
	const tab = useSidePanel((s) => s.tabs.find((item) => item.slot === "git")?.review);
	const [selection, setSelection] = useState<Selection | undefined>(() => tab && selectedDiff.get(tab));
	const [lastKey, setLastKey] = useState<string | undefined>(() => selection?.items[selection.index]?.key);
	// Once the user asks to scan subdirectories, rescans and refreshes keep doing so for this cwd.
	const [subdirsFor, setSubdirsFor] = useState<string>();
	const scanSubdirs = subdirsFor === cwd;

	const scan = useCallback(async () => {
		const id = ++scanId.current;
		setRepos((current) => (current.status === "ready" ? { status: "loading", value: current.value } : current));
		try {
			const value = await request("git.repositories", { cwd, scanSubdirs });
			if (id === scanId.current) setRepos({ status: "ready", value });
		} catch (error) {
			if (error instanceof GitRefreshPaused) return;
			if (id === scanId.current) setRepos({ status: "error", message: errorText(error) });
		}
	}, [request, cwd, scanSubdirs]);

	useEffect(() => {
		if (!panelOpen || fileHistory) return;
		const resume = () => {
			if (!document.hidden) void scan();
		};
		resume();
		document.addEventListener("visibilitychange", resume);
		return () => document.removeEventListener("visibilitychange", resume);
	}, [panelOpen, scan, fileHistory]);

	const select = useCallback<Select>(
		(items, index) => {
			const current = { items, index };
			if (tab) selectedDiff.set(tab, current);
			setSelection(current);
			setLastKey(items[index]?.key);
		},
		[tab],
	);

	const list = repos.status === "error" ? undefined : repos.value;
	const single = list?.repositories.length === 1;
	const rescan = (
		<Button
			variant="ghost"
			size="icon-xs"
			aria-label={t("git.rescan")}
			title={t("git.rescan")}
			onClick={() => {
				refreshAll((n) => n + 1);
				void scan();
			}}
		>
			<RotateCw />
		</Button>
	);
	const current = selection?.items[selection.index];

	if (fileHistory) {
		return (
			<FileHistoryView
				key={fileHistory.nonce}
				cwd={cwd}
				filePath={fileHistory.path}
				initialRepoRoot={fileHistory.repoRoot}
				initialRepoPath={fileHistory.repoPath}
				onBack={() => clearFileHistory(cwd)}
			/>
		);
	}

	return (
		<div className="@container/git flex min-h-0 flex-1">
			{current && selection && (
				<DiffDetail
					key={current.key}
					cwd={cwd}
					target={current}
					index={selection.index}
					total={selection.items.length}
					onMove={(index) => select(selection.items, index)}
					onBack={() => {
						if (tab) selectedDiff.delete(tab);
						setSelection(undefined);
					}}
				/>
			)}
			<div
				className={cn(
					"order-first flex min-h-0 min-w-0 flex-1 flex-col",
					current &&
						"hidden @min-[48rem]/git:flex @min-[48rem]/git:w-[min(32%,22rem)] @min-[48rem]/git:flex-none @min-[48rem]/git:border-r",
				)}
			>
				{!single && (
					<div className="flex h-8 shrink-0 items-center gap-1 border-b pr-1.5 pl-3">
						<span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground">
							{list ? t("git.repositories", { count: list.repositories.length }) : t("git.title")}
						</span>
						{rescan}
					</div>
				)}
				<div className="flex flex-col min-h-0 flex-1">
					{repos.status === "error" ? (
						<Note tone="error">{repos.message}</Note>
					) : !list ? (
						<Note>{t("common.loading")}</Note>
					) : list.repositories.length === 0 ? (
						<div className="flex flex-col items-center gap-3 px-4 py-8 text-center">
							<p className="text-sm text-muted-foreground">{t("git.noRepository")}</p>
							<Button variant="outline" size="sm" onClick={() => setSubdirsFor(cwd)}>
								{t("git.scanSubdirs")}
							</Button>
						</div>
					) : (
						<RepoList
							cwd={cwd}
							repositories={list.repositories}
							actions={single ? rescan : undefined}
							truncated={list.truncated}
							lastKey={lastKey}
							onSelect={select}
							hidden={!!current}
							refreshKey={refreshKey}
						/>
					)}
				</div>
			</div>
		</div>
	);
}

type HistoryPage = MethodResult<"git.log">;
interface RepoRuntime {
	status: Load<GitStatus>;
	history?: HistoryPage;
	error?: string;
	loadingMore: boolean;
	loadMore: () => void;
	refresh: () => void;
}

// Kept outside the virtualized rows so scrolling doesn't restart subscriptions or pagination.
function RepoWatcher({
	repoRoot,
	refreshKey,
	historyOpen,
	onUpdate,
}: {
	repoRoot: string;
	refreshKey: number;
	historyOpen: boolean;
	onUpdate: (key: string, next: RepoRuntime) => void;
}) {
	const data = useRepository(repoRoot, historyOpen, refreshKey);
	useEffect(() => {
		onUpdate(repoRoot, data);
	}, [repoRoot, data, onUpdate]);
	return null;
}

function useRepository(
	repoRoot: string | undefined,
	historyOpen: boolean,
	refreshKey: number,
	path?: string,
): RepoRuntime {
	const { request } = useGit();
	const [status, setStatus] = useState<Load<GitStatus>>({ status: "loading" });
	const [history, setHistory] = useState<HistoryPage>();
	const [error, setError] = useState<string>();
	const [loadingMore, setLoadingMore] = useState(false);
	const generation = useRef(0);
	const [log] = useState(logRefresh);
	const lastRefresh = useRef(refreshKey);
	const readLog = useCallback(
		async (before?: string) => {
			if (!repoRoot) return;
			const id = ++generation.current;
			setLoadingMore(!!before);
			try {
				const result = await request("git.log", { repoRoot, path, limit: LOG_PAGE, ...(before ? { before } : {}) });
				if (id !== generation.current) return;
				setHistory((current) => {
					if (before && current) return { ...result, commits: [...current.commits, ...result.commits] };
					if (
						current &&
						result.hasMore &&
						current.commits[0]?.hash === result.commits[0]?.hash &&
						current.commits.length > result.commits.length
					)
						return { ...current, commits: [...result.commits, ...current.commits.slice(result.commits.length)] };
					return result;
				});
				setError(undefined);
			} catch (e) {
				if (e instanceof GitRefreshPaused) {
					log.invalidate();
					return;
				}
				if (id === generation.current) setError(errorText(e));
			} finally {
				if (id === generation.current) setLoadingMore(false);
			}
		},
		[request, repoRoot, path, log],
	);
	const loadMore = useCallback(() => {
		const before = history?.commits.at(-1)?.hash;
		if (before && !loadingMore) void readLog(before);
	}, [history, loadingMore, readLog]);
	const requestId = useRef(0);
	useEffect(
		() => () => {
			requestId.current++;
			// A hidden Activity retains state. Don't discard a pending log page or leave it loading.
		},
		[],
	);
	const refresh = useCallback(
		async (force = true) => {
			if (!repoRoot) return;
			const id = ++requestId.current;
			if (force || refreshKey !== lastRefresh.current) log.invalidate();
			lastRefresh.current = refreshKey;
			try {
				const value = await request("git.status", { repoRoot });
				if (id !== requestId.current) return;
				setStatus((prev) =>
					prev.status === "ready" &&
					sameChanges(prev.value, value) &&
					shallow({ ...prev.value, files: null }, { ...value, files: null })
						? prev
						: { status: "ready", value },
				);
				log.update(value);
			} catch (e) {
				if (id !== requestId.current || e instanceof GitRefreshPaused) return;
				setStatus({ status: "error", message: errorText(e) });
			}
			if (historyOpen && gitVisible() && log.due()) void readLog();
		},
		[request, repoRoot, historyOpen, readLog, refreshKey, log],
	);
	useGitRefresh(repoRoot, refresh);
	return useMemo(
		() => ({ status, history, error, loadingMore, loadMore, refresh }),
		[status, history, error, loadingMore, loadMore, refresh],
	);
}

type Expanded = Load<{ targets: DiffTarget[]; truncated?: boolean }>;
type Row = { key: string; render: () => ReactNode };
function RepoList({
	cwd,
	repositories,
	actions,
	truncated,
	lastKey,
	onSelect,
	hidden,
	refreshKey,
}: {
	cwd: string;
	repositories: GitRepositoryRef[];
	actions?: ReactNode;
	truncated?: boolean;
	lastKey?: string;
	onSelect: Select;
	hidden: boolean;
	refreshKey: number;
}) {
	const { t } = useTranslation();
	const { request, client } = useGit();
	const collapsed = useGitWorkspace((s) => s.byCwd[cwd]?.gitCollapsed ?? EMPTY_COLLAPSED);
	const setCollapsed = useGitWorkspace((s) => s.setGitCollapsed);
	const files = useFileNavigation(cwd);
	const openFileHistory = useGitWorkspace((s) => s.openFileHistory);
	const { canOpenLocal, openLocalPath, revealLocalPath } = useDesktopActions();
	const lightweight = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("git.commitFiles"),
	);
	const [closedGroups, setClosedGroups] = useState<Record<string, boolean>>({});
	const [history, setHistory] = useState(false);
	const [opened, setOpened] = useState<Record<string, boolean>>({});
	const [states, setStates] = useState<Record<string, RepoRuntime>>({});
	const writes = useGitWrites(cwd, client, (root) => void states[root]?.refresh());
	const [expanded, setExpanded] = useState<Record<string, Expanded | undefined>>({});
	const update = useCallback((key: string, next: RepoRuntime) => setStates((prev) => ({ ...prev, [key]: next })), []);
	const single = repositories.length === 1;
	const toggle = async (key: string, repoRoot: string, commit: GitCommit, retry = false) => {
		const entry: Expanded = { status: "loading" };
		if (expanded[key] && !retry) {
			setExpanded((prev) => ({ ...prev, [key]: undefined }));
			return;
		}
		setExpanded((prev) => ({ ...prev, [key]: entry }));
		const finish = (result: Expanded) =>
			setExpanded((prev) => (prev[key] === entry ? { ...prev, [key]: result } : prev));
		try {
			const params = { repoRoot, hash: commit.hash };
			const result = await commitListing(request, params, lightweight);
			const files =
				"files" in result
					? result.files
					: result.diffs.map((raw) => {
							const diff = displayCommitDiff(raw);
							return { ...commitFileInfo(raw.diff), path: diff.path, diff, ...diffStats(diff.diff) };
						});
			const targets = files.map(
				(f): DiffTarget => ({
					source: "commit",
					key: JSON.stringify([repoRoot, commit.hash, f.path]),
					repoRoot,
					commit,
					path: f.path,
					kind: f.kind,
					origPath: f.origPath,
					stats: f,
					diff: "diff" in f ? f.diff : undefined,
				}),
			);
			finish({ status: "ready", value: { targets, truncated: result.truncated } });
		} catch (e) {
			finish({ status: "error", message: errorText(e) });
		}
	};
	const rows: Row[] = [];
	const fileRow = (target: DiffTarget, targets: DiffTarget[], index: number, action?: ReactNode) => {
		const work = target.source === "work";
		const path = work ? target.file.path : target.path;
		const { repoRoot } = target;
		const absolute = joinPath(repoRoot, path);
		const select = () => onSelect(targets, index);
		const canOpen = !work || target.kind !== "deleted";
		const copy = (text: string) => copyToClipboard(text, t("files.pathCopied"), t("chat.copyFailed"));
		return (
			<FileRow
				path={path}
				origPath={work ? target.file.origPath : target.origPath}
				kind={target.kind}
				conflicted={work && target.file.conflicted}
				stats={work ? undefined : target.stats}
				active={target.key === lastKey}
				indent={work ? "pl-4" : "pl-10"}
				action={action}
				onSelect={select}
				menu={
					<ContextMenuContent>
						<ContextMenuItem onSelect={select}>{t("git.openDiff")}</ContextMenuItem>
						{canOpen && files && (
							<ContextMenuItem onSelect={() => void openWorkspaceFile(files, repoRoot, path, !work)}>
								{t(work ? "files.open" : "git.openCurrentFile")}
							</ContextMenuItem>
						)}
						{(!work || target.group !== "untracked") && (
							<ContextMenuItem onSelect={() => openFileHistory(cwd, absolute, { repoRoot, repoPath: path })}>
								{t("files.viewGitHistory")}
							</ContextMenuItem>
						)}
						<ContextMenuSeparator />
						<ContextMenuItem onSelect={() => copy(path)}>{t("files.copyRelativePath")}</ContextMenuItem>
						<ContextMenuItem onSelect={() => copy(absolute)}>{t("files.copyAbsolutePath")}</ContextMenuItem>
						{canOpenLocal && canOpen && (
							<>
								<ContextMenuSeparator />
								{work && (
									<ContextMenuItem onSelect={() => void openLocalPath(absolute)}>
										{t("files.openInSystem")}
									</ContextMenuItem>
								)}
								<ContextMenuItem onSelect={() => void revealLocalPath(absolute)}>
									{t("files.revealInExplorer")}
								</ContextMenuItem>
							</>
						)}
					</ContextMenuContent>
				}
			/>
		);
	};
	const add = (key: string, render: () => ReactNode) => rows.push({ key, render });
	const statusOf = (root: string) => {
		const state = states[root]?.status;
		return state?.status === "ready" ? state.value : undefined;
	};
	const header = (repo: GitRepositoryRef, section: string, open: boolean, onToggle: () => void) => {
		const value = statusOf(repo.root);
		return (
			<ContextMenu>
				<ContextMenuTrigger asChild>
					{single ? (
						<div className="flex h-10 items-center gap-2 border-b pr-1.5 pl-3 data-[state=open]:bg-muted">
							{value ? <BranchSummary status={value} /> : <span className="flex-1" />}
							{actions}
						</div>
					) : (
						<button
							type="button"
							aria-expanded={open}
							onClick={onToggle}
							className="flex h-7 w-full items-center gap-1.5 pr-3 pl-4 text-left text-sm hover:bg-muted data-[state=open]:bg-muted"
							title={repo.root}
						>
							<ChevronRight
								className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
							/>
							<span className="min-w-0 shrink-0 truncate font-medium">{repo.label || basename(repo.root)}</span>
							{value && <BranchSummary status={value} compact />}
							{section === "work" && !!value?.files.length && (
								<span className="ml-auto shrink-0 rounded-full bg-muted px-1.5 text-xs text-muted-foreground tabular-nums">
									{value.files.length}
								</span>
							)}
						</button>
					)}
				</ContextMenuTrigger>
				<RepoHeaderMenu repoRoot={repo.root} status={value} onRefresh={() => states[repo.root]?.refresh()} />
			</ContextMenu>
		);
	};
	let dock: ReactNode;
	const work = useMemo(() => {
		const result = new Map<string, ReturnType<typeof workTargets>>();
		for (const repo of repositories) {
			const status = states[repo.root]?.status;
			if (status?.status === "ready" && (single || !collapsed.includes(repo.root)))
				result.set(repo.root, workTargets(status.value));
		}
		return result;
	}, [repositories, states, single, collapsed]);
	const total = repositories.reduce((n, r) => n + (statusOf(r.root)?.files.length ?? 0), 0);
	if (!history)
		for (const repo of repositories) {
			const open = single || !collapsed.includes(repo.root);
			if (!single) add(`work${repo.root}`, () => header(repo, "work", open, () => setCollapsed(cwd, repo.root, open)));
			if (!open) continue;
			const state = states[repo.root]?.status;
			const status = statusOf(repo.root);
			if (!status) {
				add(`status${repo.root}`, () =>
					state?.status === "error" ? <Note tone="error">{state.message}</Note> : <Note>{t("common.loading")}</Note>,
				);
				continue;
			}
			const { groups, targets } = work.get(repo.root)!;
			const controls = writes.actions(status);
			if (writes.enabled && !controls && groups.length && !status.truncated)
				add(`blocked${repo.root}`, () => <Note>{t("git.writeBlocked")}</Note>);
			if (!groups.length) add(`clean${repo.root}`, () => <Note>{t("git.clean")}</Note>);
			for (const group of groups) {
				const key = JSON.stringify([repo.root, group.id]);
				const closed = !!closedGroups[key];
				add(key, () => (
					<div className="flex h-9 items-center gap-1 pr-2 pl-3 text-xs text-muted-foreground">
						<button
							type="button"
							aria-expanded={!closed}
							onClick={() => setClosedGroups((prev) => ({ ...prev, [key]: !closed }))}
							className="flex h-full flex-1 items-center gap-1.5 text-left hover:text-foreground"
						>
							<ChevronRight className={cn("size-3", !closed && "rotate-90")} />
							<span>{t(`git.group.${group.id}`)}</span>
							<span className="rounded-full bg-muted px-1.5 tabular-nums">{group.count}</span>
						</button>
						{controls && group.count > 1 && (
							<StageButton
								actions={controls}
								staged={group.id === "staged"}
								group
								paths={targets.slice(group.start, group.start + group.count).map((target) => target.file.path)}
							/>
						)}
					</div>
				));
				if (closed) continue;
				for (let index = group.start; index < group.start + group.count; index++) {
					const target = targets[index]!;
					add(target.key, () =>
						fileRow(
							target,
							targets,
							index,
							controls && <StageButton actions={controls} staged={target.staged} paths={[target.file.path]} />,
						),
					);
				}
			}
			if (status.truncated) add(`truncated${repo.root}`, () => <Note>{t("git.truncated")}</Note>);
			if (controls && groups.length) {
				const composer = <CommitDock cwd={cwd} status={status} actions={controls} />;
				if (single) dock = composer;
				else add(`commit${repo.root}`, () => composer);
			}
		}
	if (history)
		for (const repo of repositories) {
			const repoRoot = repo.root;
			const open = single || !!opened[repoRoot];
			if (!single)
				add(`log${repoRoot}`, () =>
					header(repo, "log", open, () => setOpened((prev) => ({ ...prev, [repoRoot]: !open }))),
				);
			if (!open) continue;
			const runtime = states[repoRoot];
			const page = runtime?.history;
			if (!page?.commits.length) {
				add(`empty${repoRoot}`, () =>
					runtime?.error ? (
						<Note tone="error">{runtime.error}</Note>
					) : (
						<Note>{t(page ? "git.noCommits" : "common.loading")}</Note>
					),
				);
				continue;
			}
			const remotes = remoteNames(
				page.commits.map((c) => c.refs),
				statusOf(repoRoot)?.upstream,
			);
			page.commits.forEach((commit, i) => {
				const key = JSON.stringify([repoRoot, commit.hash]);
				const entry = expanded[key];
				const last = i === page.commits.length - 1 && !page.hasMore;
				add(key, () => (
					<CommitRow
						commit={commit}
						badges={refBadges(commit.refs, remotes)}
						first={i === 0}
						last={last}
						expanded={!!entry}
						toggle={() => void toggle(key, repoRoot, commit)}
					/>
				));
				if (!entry) return;
				const child = (id: string, render: () => ReactNode) => {
					add(id, () => (
						<div className="relative">
							{!last && <span aria-hidden className={cn("absolute inset-y-0 w-px bg-sky-500/50", LANE)} />}
							{render()}
						</div>
					));
				};
				child(`${key}meta`, () => (
					<p className="truncate py-0.5 pr-3 pl-10 font-mono text-xs text-muted-foreground" title={commit.hash}>
						{commit.shortHash} · {commit.authorName} · {new Date(commit.authoredAt).toLocaleString()}
					</p>
				));
				if (entry.status !== "ready") {
					child(`${key}loading`, () =>
						entry.status === "error" ? (
							<Note tone="error">
								{entry.message}
								<Button size="xs" variant="ghost" onClick={() => void toggle(key, repoRoot, commit, true)}>
									{t("files.refresh")}
								</Button>
							</Note>
						) : (
							<Note>{t("common.loading")}</Note>
						),
					);
					return;
				}
				const { targets, truncated } = entry.value;
				if (truncated || !targets.length)
					child(`${key}note`, () => <Note>{t(truncated ? "git.diffTruncated" : "git.noDiff")}</Note>);
				targets.forEach((target, index) => {
					child(target.key, () => fileRow(target, targets, index));
				});
			});
			if (page.hasMore)
				add(`more${repoRoot}`, () => (
					<div className="py-1 pl-7">
						<Button size="xs" variant="ghost" disabled={runtime?.loadingMore} onClick={runtime?.loadMore}>
							{t("git.loadMore")}
						</Button>
					</div>
				));
		}
	if (truncated) add("more", () => <Note>{t("git.moreRepositories")}</Note>);
	const ref = useRef<VListHandle>(null);
	const wasHidden = useRef(false);
	useLayoutEffect(() => {
		if (wasHidden.current && !hidden) {
			const index = rows.findIndex((r) => r.key === lastKey);
			if (index >= 0) ref.current?.scrollToIndex(index, { align: "nearest" });
		}
		wasHidden.current = hidden;
	});
	return (
		<>
			{repositories.map((repo) => (
				<RepoWatcher
					key={repo.root}
					repoRoot={repo.root}
					refreshKey={refreshKey}
					historyOpen={history && (single || !!opened[repo.root])}
					onUpdate={update}
				/>
			))}
			{single && header(repositories[0]!, "work", true, () => {})}
			<div className="flex h-9 shrink-0 items-stretch gap-5 border-b px-4">
				{[false, true].map((showHistory) => (
					<button
						type="button"
						key={String(showHistory)}
						aria-pressed={showHistory === history}
						onClick={() => setHistory(showHistory)}
						className="flex items-center gap-1.5 border-b-2 border-transparent text-sm text-muted-foreground hover:text-foreground aria-pressed:border-foreground aria-pressed:font-medium aria-pressed:text-foreground"
					>
						{showHistory ? t("git.history") : t("git.changes")}
						{!showHistory && total > 0 && (
							<span className="rounded-full bg-muted px-1.5 text-xs tabular-nums">{total}</span>
						)}
					</button>
				))}
			</div>
			<VList key={String(history)} ref={ref} data={rows} className="flex-1">
				{(row) => <div key={row.key}>{row.render()}</div>}
			</VList>
			{dock}
			{writes.dialog}
		</>
	);
}

/** Branch, sync state against the upstream, and an in-progress operation, on one line. */
function BranchSummary({ status, compact }: { status: GitStatus; compact?: boolean }) {
	const { t } = useTranslation();
	const details = [
		status.operation && t(`git.operation.${status.operation}`),
		status.worktreeOf && t("git.worktreeOf", { path: basename(status.worktreeOf) }),
	].filter(Boolean);
	return (
		<span className="flex min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">
			<span className={cn("flex min-w-0 items-center gap-1", !compact && "text-sm font-medium text-foreground")}>
				<GitBranch className="size-3.5 shrink-0" />
				<span className="truncate">{status.branch ?? t("git.detached", { head: status.head ?? "" })}</span>
			</span>
			{status.upstream && (
				<span className="flex shrink-0 items-center gap-1.5 tabular-nums" title={status.upstream}>
					{status.ahead || status.behind ? (
						<>
							{!!status.ahead && (
								<span className="flex items-center" title={t("git.ahead", { count: status.ahead })}>
									<ArrowUp className="size-3" />
									{status.ahead}
								</span>
							)}
							{!!status.behind && (
								<span className="flex items-center" title={t("git.behind", { count: status.behind })}>
									<ArrowDown className="size-3" />
									{status.behind}
								</span>
							)}
						</>
					) : (
						!compact && t("git.upToDate")
					)}
				</span>
			)}
			{details.map((detail) => (
				<span key={detail} className="shrink-0 rounded bg-amber-500/15 px-1.5 text-amber-700 dark:text-amber-300">
					{detail}
				</span>
			))}
		</span>
	);
}

const KIND_LETTER: Record<ChangeKind, string> = {
	added: "A",
	modified: "M",
	deleted: "D",
	renamed: "R",
	copied: "C",
	typechange: "T",
	untracked: "U",
};
const KIND_COLOR: Partial<Record<ChangeKind, string>> = {
	added: "text-emerald-600 dark:text-emerald-400",
	untracked: "text-emerald-600 dark:text-emerald-400",
	deleted: "text-red-600 dark:text-red-400",
	modified: "text-amber-600 dark:text-amber-400",
	renamed: "text-sky-600 dark:text-sky-400",
	copied: "text-sky-600 dark:text-sky-400",
};

function KindLetter({ kind, conflicted }: { kind: ChangeKind | undefined; conflicted?: boolean }) {
	const { t } = useTranslation();
	return (
		<span
			className={cn(
				"w-3.5 shrink-0 text-center font-mono text-xs font-semibold",
				conflicted ? "text-red-600 dark:text-red-400" : (kind && KIND_COLOR[kind]) || "text-muted-foreground",
			)}
			title={conflicted ? t("git.group.conflicted") : kind && t(`git.kind.${kind}`)}
		>
			{conflicted ? "!" : kind ? KIND_LETTER[kind] : "?"}
		</span>
	);
}

/** One changed file: the same row for working-tree changes and for files of a commit. */
function FileRow({
	path,
	action,
	origPath,
	kind,
	conflicted,
	stats,
	active,
	indent,
	onSelect,
	menu,
}: {
	path: string;
	action?: ReactNode;
	origPath?: string;
	kind: ChangeKind | undefined;
	conflicted?: boolean;
	stats?: { added: number; removed: number };
	active?: boolean;
	indent: string;
	onSelect: () => void;
	menu?: ReactNode;
}) {
	const [name, dir] = splitPath(path);
	const row = (
		<button
			type="button"
			onClick={onSelect}
			aria-current={active || undefined}
			title={origPath ? `${origPath} → ${path}` : path}
			className={cn(
				"flex h-7 w-full min-w-0 items-center gap-1.5 pr-3 text-left text-sm hover:bg-muted data-[state=open]:bg-muted",
				action && "h-8 flex-1 pr-1",
				indent,
				active && "bg-sidebar-accent text-primary shadow-[inset_2px_0_0_var(--primary)]",
			)}
		>
			<FileIcon name={name} className="size-3.5 shrink-0" />
			<span
				className={cn("min-w-0 shrink truncate", kind === "deleted" && "line-through decoration-muted-foreground/60")}
			>
				{name}
			</span>
			<span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{dir}</span>
			{stats && (stats.added > 0 || stats.removed > 0) && (
				<span className="shrink-0 font-mono text-xs tabular-nums">
					{stats.added > 0 && <span className="text-emerald-600 dark:text-emerald-400">+{stats.added}</span>}
					{stats.added > 0 && stats.removed > 0 && " "}
					{stats.removed > 0 && <span className="text-red-600 dark:text-red-400">−{stats.removed}</span>}
				</span>
			)}
			<KindLetter kind={kind} conflicted={conflicted} />
		</button>
	);
	const content = menu ? (
		<ContextMenu>
			<ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
			{menu}
		</ContextMenu>
	) : (
		row
	);
	return action ? (
		<div className="flex items-center pr-2 hover:bg-muted">
			{content}
			{action}
		</div>
	) : (
		content
	);
}

// ---------------------------------------------------------------------------
// Commit graph
// ---------------------------------------------------------------------------

const LANE = "left-[0.9375rem]";

function CommitRow({
	commit,
	badges,
	first,
	last,
	expanded,
	toggle,
}: {
	commit: GitCommit;
	badges: RefBadge[];
	first: boolean;
	last: boolean;
	expanded: boolean;
	toggle: () => void;
}) {
	const { t } = useTranslation();
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("git.commitDiff"),
	);
	const head = badges.some((b) => b.kind === "head" || (b.kind === "branch" && b.head));
	const shown = badges.slice(0, 2);
	const hidden = badges.slice(2);
	const date = new Date(commit.authoredAt).toLocaleString();
	return (
		<div className="relative">
			{/* The lane runs through expanded file rows and stops at the first and last dots (row centre: 0.875rem). */}
			{!(first && last) && (
				<span
					aria-hidden
					className={cn("absolute w-px bg-sky-500/50", LANE, first ? "top-3.5" : "top-0", last ? "h-3.5" : "bottom-0")}
				/>
			)}
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<button
						type="button"
						aria-disabled={!supported}
						aria-expanded={supported ? expanded : undefined}
						onClick={() => supported && toggle()}
						className={cn(
							"relative flex h-7 w-full items-center gap-2 pr-3 pl-7 text-left text-sm data-[state=open]:bg-muted",
							supported && "hover:bg-muted",
						)}
						title={`${commit.subject}\n\n${commit.shortHash} · ${commit.authorName} · ${date}`}
					>
						<span
							aria-hidden
							className={cn(
								"absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-[1.5px] border-sky-500",
								LANE,
								head ? "bg-sky-500" : "bg-background",
							)}
						/>
						<span className={cn("min-w-0 flex-1 truncate", head && "font-medium")}>{commit.subject}</span>
						{shown.map((badge) => (
							<RefPill key={badgeKey(badge)} badge={badge} />
						))}
						{hidden.length > 0 && (
							<span
								className="shrink-0 rounded bg-muted px-1 text-xs text-muted-foreground"
								title={hidden.map(badgeKey).join("\n")}
							>
								+{hidden.length}
							</span>
						)}
						<span className="shrink-0 text-xs text-muted-foreground tabular-nums">
							{relativeTime(commit.authoredAt)}
						</span>
					</button>
				</ContextMenuTrigger>
				<ContextMenuContent>
					{supported && (
						<>
							<ContextMenuItem onSelect={() => toggle()}>
								{expanded ? t("git.collapseCommit") : t("git.expandCommit")}
							</ContextMenuItem>
							<ContextMenuSeparator />
						</>
					)}
					<CommitCopyItems commit={commit} />
				</ContextMenuContent>
			</ContextMenu>
		</div>
	);
}

function badgeKey(badge: RefBadge): string {
	return badge.kind === "head" ? "HEAD" : `${badge.kind}:${badge.name}`;
}

function RefPill({ badge }: { badge: RefBadge }) {
	const { t } = useTranslation();
	if (badge.kind === "head")
		return <span className="shrink-0 rounded bg-muted px-1 font-mono text-xs text-muted-foreground">HEAD</span>;
	const Icon = badge.kind === "tag" ? Tag : badge.kind === "remote" ? Cloud : GitBranch;
	return (
		<span
			className={cn(
				"flex max-w-32 shrink-0 items-center gap-1 rounded px-1 text-xs",
				badge.kind === "branch" ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" : "bg-muted text-muted-foreground",
			)}
			title={
				badge.kind === "branch" && badge.synced
					? t("git.syncedWith", { name: badge.name, remote: badge.synced })
					: badge.name
			}
		>
			<Icon className="size-3 shrink-0" />
			<span className="truncate">{badge.name}</span>
			{badge.kind === "branch" && badge.synced && <Cloud className="size-3 shrink-0 opacity-70" />}
		</span>
	);
}

function DiffDetail({
	cwd,
	target,
	index,
	total,
	onMove,
	onBack,
}: {
	cwd: string;
	target: DiffTarget;
	index: number;
	total: number;
	onMove: (index: number) => void;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const files = useFileNavigation(cwd);
	const path = target.source === "work" ? target.file.path : target.path;
	const [name, dir] = splitPath(path);
	const [diff, setDiff] = useState<Load<{ diffs: FileDiff[]; truncated?: boolean }>>({ status: "loading" });
	const back = useRef<HTMLButtonElement>(null);
	const { request } = useGit();
	const loadWork = useCallback(async () => {
		try {
			const repoRoot = target.repoRoot;
			const result =
				target.source === "work"
					? await request("git.diff", { repoRoot, path, staged: target.staged })
					: await request("git.commitDiff", { repoRoot, hash: target.commit.hash, path });
			const value = {
				...result,
				diffs:
					target.source === "commit"
						? result.diffs.map(displayCommitDiff)
						: result.diffs.map((d) => ({ ...d, diff: unifiedToDisplay(d.diff) })),
			};
			setDiff({ status: "ready", value });
			return value.diffs;
		} catch (error) {
			if (error instanceof GitRefreshPaused) return undefined;
			setDiff({ status: "error", message: errorText(error) });
			return undefined;
		}
	}, [request, target, path]);
	useEffect(() => {
		if (target.source === "commit") {
			if (target.diff) setDiff({ status: "ready", value: { diffs: [target.diff] } });
			else void loadWork();
		}
		back.current?.focus();
	}, [target, loadWork]);
	useGitRefresh(target.source === "work" ? target.repoRoot : undefined, loadWork);
	const context =
		target.source === "work" ? t(`git.group.${target.group}`) : `${target.commit.shortHash} · ${target.commit.subject}`;
	const review: DiffReview = {
		cwd,
		path: joinPath(target.repoRoot, path),
		...(target.source === "work"
			? {
					diffKey: `${target.repoRoot}\0${path}\0${target.staged ? "staged" : "unstaged"}`,
					label: target.staged ? t("review.staged") : t("review.unstaged"),
				}
			: {
					diffKey: `${target.repoRoot}\0${path}\0${target.commit.hash}`,
					label: t("review.commit", { hash: target.commit.shortHash }),
				}),
	};
	const [opening, setOpening] = useState(false);
	const canOpen = target.source === "commit" || (target.source === "work" && target.kind !== "deleted");
	const openInFiles = async () => {
		if (opening || !canOpen || !files || files.signal.aborted) return;
		if (target.source === "work") {
			const diffs = diff.status === "ready" ? diff.value.diffs : await loadWork();
			files.open({ target: target.file.path, relativeTo: target.repoRoot, diffs });
			return;
		}
		setOpening(true);
		try {
			await openWorkspaceFile(files, target.repoRoot, target.path, true);
		} finally {
			setOpening(false);
		}
	};

	return (
		<section
			aria-label={path}
			className="flex min-w-0 min-h-0 flex-1 flex-col"
			onKeyDown={(e) => {
				if (e.nativeEvent.isComposing) return;
				// Esc goes back to the list first; the panel closes on the next one.
				if (e.key === "Escape") {
					e.stopPropagation();
					onBack();
				} else if (e.altKey && e.key === "ArrowDown" && index < total - 1) onMove(index + 1);
				else if (e.altKey && e.key === "ArrowUp" && index > 0) onMove(index - 1);
			}}
		>
			<div className="flex h-10 shrink-0 items-center gap-1 border-b pr-1.5 pl-1 @min-[48rem]/git:pl-3">
				<Button
					ref={back}
					className="@min-[48rem]/git:hidden"
					variant="ghost"
					size="icon-xs"
					aria-label={t("git.backToList")}
					title={t("git.backToList")}
					onClick={onBack}
				>
					<ArrowLeft />
				</Button>
				<div className="min-w-0 flex-1 leading-tight" title={path}>
					<div className="flex items-center gap-1.5">
						<span className="truncate text-sm font-medium">{name}</span>
						<KindLetter kind={target.kind} conflicted={target.source === "work" && target.file.conflicted} />
					</div>
					<div className="truncate text-xs text-muted-foreground">{[context, dir].filter(Boolean).join(" · ")}</div>
				</div>
				{total > 1 && (
					<>
						<span className="px-1 text-xs text-muted-foreground tabular-nums">
							{index + 1}/{total}
						</span>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("git.previousFile")}
							title={`${t("git.previousFile")} (Alt+↑)`}
							disabled={index === 0}
							onClick={() => onMove(index - 1)}
						>
							<ChevronUp />
						</Button>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("git.nextFile")}
							title={`${t("git.nextFile")} (Alt+↓)`}
							disabled={index === total - 1}
							onClick={() => onMove(index + 1)}
						>
							<ChevronDown />
						</Button>
					</>
				)}
				{canOpen && files && (
					<Button
						variant="ghost"
						size="icon-xs"
						disabled={opening}
						aria-label={`${t("git.openCurrentFile")}: ${path}`}
						title={t("git.openCurrentFile")}
						onClick={() => void openInFiles()}
					>
						<ExternalLink />
					</Button>
				)}
			</div>
			<div className="min-h-0 flex-1 overflow-auto">
				{diff.status === "loading" ? (
					<Note>{t("common.loading")}</Note>
				) : diff.status === "error" ? (
					<Note tone="error">{diff.message}</Note>
				) : diff.value.diffs.length === 0 ? (
					<Note>{t("git.noDiff")}</Note>
				) : (
					<>
						{diff.value.truncated && <Note>{t("git.diffTruncated")}</Note>}
						{diff.value.diffs.map((d, i) => (
							<DiffView
								// biome-ignore lint/suspicious/noArrayIndexKey: diffs of one path have no other identity
								key={i}
								diff={d.diff}
								path={d.path}
								review={review}
								className="overflow-visible rounded-none border-0"
							/>
						))}
					</>
				)}
			</div>
		</section>
	);
}

function Note({ tone, children }: { tone?: "error"; children: ReactNode }) {
	return (
		<p className={cn("px-3 py-2 text-xs text-muted-foreground", tone === "error" && "text-destructive")}>{children}</p>
	);
}

function parentDirOf(path: string): string {
	const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return idx > 0 ? path.slice(0, idx) : path;
}

function relativeToRepo(repoRoot: string, filePath: string): string {
	const normRoot = repoRoot.replace(/\\/g, "/").replace(/\/+$/, "");
	const normFile = filePath.replace(/\\/g, "/");
	if (normFile.startsWith(`${normRoot}/`)) return normFile.slice(normRoot.length + 1);
	return basename(filePath);
}

function FileHistoryView({
	cwd,
	filePath,
	initialRepoRoot,
	initialRepoPath,
	onBack,
}: {
	cwd: string;
	filePath: string;
	initialRepoRoot?: string;
	initialRepoPath?: string;
	onBack: () => void;
}) {
	const { t } = useTranslation();
	const [repoRoot, setRepoRoot] = useState<string | null | undefined>(initialRepoRoot);
	const [lookupError, setLookupError] = useState<string>();
	const { request } = useGit();
	const panelOpen = useSidePanel((s) => s.open);
	const {
		history,
		error: logError,
		loadMore,
		loadingMore,
	} = useRepository(repoRoot ?? undefined, true, 0, initialRepoPath ?? filePath);
	const commits = history?.commits ?? [];
	const hasMore = history?.hasMore;
	const error = lookupError ?? (!history ? logError : undefined);
	const loading = !error && repoRoot !== null && !history;
	const list = useRef<VListHandle>(null);
	const anchor = useRef<string>(undefined);
	const [selectedCommit, setSelectedCommit] = useState<GitCommit>();
	useLayoutEffect(() => {
		if (selectedCommit || !anchor.current) return;
		const index = commits.findIndex((c) => c.hash === anchor.current);
		if (index >= 0) list.current?.scrollToIndex(index, { align: "center" });
		anchor.current = undefined;
	}, [selectedCommit, commits]);
	const [diff, setDiff] = useState<Load<MethodResult<"git.commitDiff">>>();
	useEffect(() => {
		if (!panelOpen || repoRoot !== undefined) return;
		let live = true;
		const resolve = async () => {
			if (document.hidden) return;
			try {
				const repos = await request("git.repositories", { cwd: parentDirOf(filePath) });
				if (live) {
					setLookupError(undefined);
					setRepoRoot(repos.repositories[0]?.root ?? null);
				}
			} catch (e) {
				if (live && !(e instanceof GitRefreshPaused)) setLookupError(errorText(e));
			}
		};
		void resolve();
		document.addEventListener("visibilitychange", resolve);
		return () => {
			live = false;
			document.removeEventListener("visibilitychange", resolve);
		};
	}, [request, panelOpen, repoRoot, filePath]);
	useEffect(() => {
		if (!selectedCommit || !repoRoot) {
			setDiff(undefined);
			return;
		}
		let live = true;
		setDiff({ status: "loading" });
		void request("git.commitDiff", {
			repoRoot,
			hash: selectedCommit.hash,
			// The file's name in that commit (before a rename it differs from today's).
			path: selectedCommit.path ?? initialRepoPath ?? relativeToRepo(repoRoot, filePath),
		})
			.then((value) => {
				if (live) setDiff({ status: "ready", value: { ...value, diffs: value.diffs.map(displayCommitDiff) } });
			})
			.catch((err) => {
				if (live) setDiff({ status: "error", message: errorText(err) });
			});
		return () => {
			live = false;
		};
	}, [request, selectedCommit, repoRoot, filePath, initialRepoPath]);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-8 shrink-0 items-center gap-1 border-b px-2">
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("common.back")}
					title={t("common.back")}
					onClick={() => (selectedCommit ? setSelectedCommit(undefined) : onBack())}
				>
					<ArrowLeft />
				</Button>
				<span className="min-w-0 flex-1 truncate text-xs font-medium" title={filePath}>
					{selectedCommit
						? `${selectedCommit.shortHash} — ${selectedCommit.subject}`
						: `${t("git.fileHistory")}: ${basename(filePath)}`}
				</span>
			</div>
			<div className="min-h-0 flex-1 overflow-auto">
				{selectedCommit ? (
					diff?.status === "loading" ? (
						<Note>{t("common.loading")}</Note>
					) : diff?.status === "error" ? (
						<Note tone="error">{diff.message}</Note>
					) : diff?.status === "ready" ? (
						diff.value.diffs.length === 0 ? (
							<Note>{t("git.noDiff")}</Note>
						) : (
							diff.value.diffs.map((d, i) => (
								<DiffView
									// biome-ignore lint/suspicious/noArrayIndexKey: diffs of one path have no other identity
									key={i}
									diff={d.diff}
									path={d.path}
									review={
										repoRoot
											? {
													cwd,
													path: joinPath(repoRoot, d.path),
													diffKey: `${repoRoot}\0${d.path}\0${selectedCommit.hash}`,
													label: t("review.commit", { hash: selectedCommit.shortHash }),
												}
											: undefined
									}
									className="overflow-visible rounded-none border-0"
								/>
							))
						)
					) : null
				) : loading ? (
					<Note>{t("common.loading")}</Note>
				) : error ? (
					<Note tone="error">{error}</Note>
				) : repoRoot === null ? (
					<Note>{t("git.notInRepoForFile")}</Note>
				) : commits.length === 0 ? (
					<Note>{t("git.noFileHistory")}</Note>
				) : (
					<VList ref={list} data={hasMore ? [...commits, null] : commits} className="h-full">
						{(c) =>
							c ? (
								<ContextMenu key={c.hash}>
									<ContextMenuTrigger asChild>
										<button
											type="button"
											onClick={() => {
												anchor.current = c.hash;
												setSelectedCommit(c);
											}}
											className="flex w-full flex-col gap-0.5 px-3 py-2 text-left hover:bg-muted/60 data-[state=open]:bg-muted"
										>
											<div className="flex items-center gap-2">
												<span className="truncate text-xs font-medium">{c.subject}</span>
											</div>
											<div className="flex items-center gap-2 text-2xs text-muted-foreground">
												<span className="font-mono">{c.shortHash}</span>
												<span className="truncate">{c.authorName}</span>
												<span className="ml-auto shrink-0">{relativeTime(c.authoredAt)}</span>
											</div>
										</button>
									</ContextMenuTrigger>
									<ContextMenuContent>
										<ContextMenuItem
											onSelect={() => {
												anchor.current = c.hash;
												setSelectedCommit(c);
											}}
										>
											{t("git.openDiff")}
										</ContextMenuItem>
										<ContextMenuSeparator />
										<CommitCopyItems commit={c} />
									</ContextMenuContent>
								</ContextMenu>
							) : (
								<div key="more" className="p-2 text-center">
									<Button variant="ghost" size="xs" disabled={loadingMore} onClick={() => void loadMore()}>
										{loadingMore ? t("common.loading") : t("git.loadMore")}
									</Button>
								</div>
							)
						}
					</VList>
				)}
			</div>
		</div>
	);
}
