import type { DirEntry, MethodResult } from "@argonium/shared";
import {
	ChevronRight,
	CornerLeftUp,
	Eye,
	EyeOff,
	Folder,
	FolderGit2,
	HardDrive,
	History,
	Home,
	Loader2,
	Search,
} from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { filterAndRankDirs, folderName, pathCrumbs, splitFolderInput } from "@/lib/folder-picker";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

/**
 * Pick a folder on the gateway machine to work in.
 *
 * The dialog is always "in" one folder: the trail at the top says where, the list shows its subfolders, and the
 * button at the bottom adds it. Clicking a subfolder opens it; the side list jumps to the home folder, to folders
 * next to existing projects, and to other disks. Typing filters the list, and anything that looks like a path
 * ("~/Code", "D:\work") goes there instead.
 */

function highlightName(name: string, indices: readonly number[]): ReactNode {
	if (indices.length === 0) return name;
	const hit = new Set(indices);
	const parts: ReactNode[] = [];
	let i = 0;
	while (i < name.length) {
		const matched = hit.has(i);
		let j = i + 1;
		while (j < name.length && hit.has(j) === matched) j++;
		const chunk = name.slice(i, j);
		parts.push(
			matched ? (
				<span key={i} className="font-semibold text-foreground">
					{chunk}
				</span>
			) : (
				chunk
			),
		);
		i = j;
	}
	return parts;
}

type Directory = MethodResult<"fs.listDir">;
type Places = MethodResult<"fs.places">;

export function AddProjectDialog() {
	const open = useApp((s) => s.addProjectOpen);
	const onOpenChange = useApp((s) => s.setAddProjectOpen);
	const [showHidden, setShowHidden] = useState(false);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			{open && <FolderPicker showHidden={showHidden} onToggleHidden={() => setShowHidden((value) => !value)} />}
		</Dialog>
	);
}

const sameCapability = (name: string) => (s: ReturnType<typeof useApp.getState>) =>
	s.connection?.status === "connected" && s.connection.capabilities.includes(name as never);

function FolderPicker({ showHidden, onToggleHidden }: { showHidden: boolean; onToggleHidden: () => void }) {
	const { t } = useTranslation();
	const environment = useApp((s) => s.environment);
	const projects = useApp((s) => s.projects);
	const latestCwd = useApp((s) => s.sessions.find((session) => !session.folderless)?.cwd ?? s.projects[0]?.cwd);
	const supportsHidden = useApp(sameCapability("fs.listDir.includeHidden"));
	const supportsPlaces = useApp(sameCapability("fs.places"));
	const addProject = useApp((s) => s.addProject);
	const close = useApp((s) => s.setAddProjectOpen);

	/** The folder being browsed; undefined until the first listing says where browsing starts. */
	const [folder, setFolder] = useState<string>();
	const [query, setQuery] = useState("");
	const [listing, setListing] = useState<{ key: string; directory: Directory }>();
	const [browseError, setBrowseError] = useState<{ key: string; message: string }>();
	const [actionError, setActionError] = useState<string>();
	const [retry, setRetry] = useState(0);
	const [adding, setAdding] = useState<string>();
	const [active, setActive] = useState<string>();
	const [places, setPlaces] = useState<Places>();

	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLDivElement>(null);
	const trailRef = useRef<HTMLDivElement>(null);
	const mounted = useRef(true);
	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	const home = places?.home ?? environment?.homeDir;

	// A query with a separator (or "~") is a path: browse its folder and filter by what follows the last separator.
	const typed = query.trim();
	const pathLike = typed === "~" || /[/\\]/.test(typed);
	const parsed = pathLike ? splitFolderInput(typed, folder) : undefined;
	const target = parsed ? parsed.dir : folder;
	const filter = parsed ? parsed.filter : typed;
	const includeHidden = supportsHidden && (showHidden || filter.startsWith("."));
	const initial = folder === undefined && !parsed;
	const key = JSON.stringify([target, includeHidden, retry]);
	const directory = listing?.key === key ? listing.directory : undefined;
	// While the next folder loads, the one on screen stays (dimmed) instead of flashing a spinner.
	const shown = directory ?? listing?.directory;

	useEffect(() => {
		if (!supportsPlaces) return;
		let cancelled = false;
		void getClient()
			.request("fs.places", {})
			.then((result) => !cancelled && setPlaces(result))
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [supportsPlaces]);

	useEffect(() => {
		if (directory) return;
		let cancelled = false;
		const request = (path?: string) =>
			getClient().request("fs.listDir", {
				path,
				dirsOnly: true,
				...(includeHidden ? { includeHidden: true } : {}),
				...(supportsPlaces ? { markRepos: true } : {}),
			});
		const load = async () => {
			try {
				let result: Directory;
				if (initial) {
					// Start next to the most recent project, where the next one most likely lives; else at home.
					const near = latestCwd ? await request(latestCwd).catch(() => undefined) : undefined;
					result = near?.parent ? await request(near.parent) : await request(undefined);
				} else result = await request(target);
				if (cancelled) return;
				setListing({ key: initial ? JSON.stringify([result.path, includeHidden, retry]) : key, directory: result });
				if (initial) setFolder(result.path);
			} catch (error) {
				if (!cancelled) setBrowseError({ key, message: error instanceof Error ? error.message : String(error) });
			}
		};
		// Typing a path asks for each prefix on the way; wait for a pause.
		const timer = setTimeout(() => void load(), parsed ? 150 : 0);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [directory, includeHidden, initial, key, latestCwd, parsed, retry, supportsPlaces, target]);

	const ranked = useMemo(() => filterAndRankDirs(directory?.entries ?? [], filter), [directory, filter]);
	// With a filter typed, Enter opens the best match without having to arrow down to it first.
	const activeIndex = Math.max(
		ranked.findIndex(({ entry }) => entry.path === active),
		filter && ranked.length > 0 ? 0 : -1,
	);
	const highlighted = ranked[activeIndex]?.entry;
	// Where the dialog is: known at once after a click or a key, before the folder's listing has arrived.
	const current = directory?.path ?? (parsed ? undefined : folder) ?? shown?.path;
	const parent = directory ? directory.parent : current ? pathCrumbs(current).at(-2)?.path : undefined;
	const crumbs = current ? pathCrumbs(current, home) : [];
	const loadError = browseError?.key === key && !directory ? browseError.message : undefined;
	const added = useMemo(() => new Set(projects.map((project) => project.cwd)), [projects]);

	const recent = useMemo(() => {
		const seen = new Set<string>();
		const list: { name: string; path: string }[] = [];
		for (const project of projects) {
			const parent = pathCrumbs(project.cwd).at(-2)?.path;
			if (!parent || seen.has(parent) || parent === home) continue;
			seen.add(parent);
			list.push({ name: folderName(parent), path: parent });
			if (list.length === 4) break;
		}
		return list;
	}, [projects, home]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the highlighted row or the folder changes
	useEffect(() => {
		listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
	}, [activeIndex, current]);
	// Keep the end of a long trail (the folder you are in) in view.
	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll when the folder changes
	useEffect(() => {
		trailRef.current?.scrollTo({ left: trailRef.current.scrollWidth });
	}, [current]);

	const go = (path: string) => {
		setFolder(path);
		setQuery("");
		setActive(undefined);
		setActionError(undefined);
		setBrowseError(undefined);
		setRetry((value) => value + 1);
		inputRef.current?.focus();
	};

	const add = async (cwd: string | undefined) => {
		if (!cwd || adding) return;
		setAdding(cwd);
		setActionError(undefined);
		try {
			await addProject(cwd);
			if (mounted.current) close(false);
		} catch (error) {
			if (mounted.current) setActionError(error instanceof Error ? error.message : String(error));
		} finally {
			if (mounted.current) setAdding(undefined);
		}
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.nativeEvent.isComposing) return;
		if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
			e.preventDefault();
			void add(highlighted?.path ?? current);
		} else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && ranked.length > 0) {
			e.preventDefault();
			const step = e.key === "ArrowDown" ? 1 : -1;
			const next =
				activeIndex < 0 ? (step > 0 ? 0 : ranked.length - 1) : (activeIndex + step + ranked.length) % ranked.length;
			setActive(ranked[next]?.entry.path);
		} else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey && highlighted)) {
			e.preventDefault();
			if (highlighted) go(highlighted.path);
			else if (loadError) setRetry((value) => value + 1);
			else if (pathLike && directory) go(directory.path);
			else if (e.key === "Enter") void add(current);
		} else if (e.key === "ArrowRight" && highlighted && e.currentTarget.selectionStart === query.length) {
			e.preventDefault();
			go(highlighted.path);
		} else if (e.key === "Backspace" && query === "" && parent) {
			e.preventDefault();
			go(parent);
		} else if (e.key === "Escape" && query) {
			// First Escape clears what was typed; the next one closes the dialog.
			e.preventDefault();
			e.stopPropagation();
			setQuery("");
		}
	};

	const toggleHiddenLabel = showHidden ? t("addProject.hideDotfiles") : t("addProject.showDotfiles");
	const place = (icon: ReactNode, name: string, path: string) => (
		<button
			key={path}
			type="button"
			title={path}
			onClick={() => go(path)}
			className={cn(
				"flex h-8 shrink-0 items-center gap-2 rounded-lg px-2 text-left text-[13px] text-foreground/80 transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
				current === path && "bg-foreground/[0.08] font-medium text-foreground",
			)}
		>
			<span className="flex size-4 shrink-0 items-center justify-center text-muted-foreground [&>svg]:size-4">
				{icon}
			</span>
			<span className="truncate">{name}</span>
		</button>
	);
	const placeGroup = (label: string) => (
		<div className="hidden px-2 pt-3 pb-1 text-[11px] font-medium text-muted-foreground sm:block">{label}</div>
	);

	return (
		<DialogContent className="flex h-[min(580px,88vh)] grid-cols-none flex-col gap-0 overflow-hidden p-0 sm:max-w-[760px]">
			<div className="shrink-0 px-5 pt-5 pb-3">
				<DialogTitle>{t("common.addProject")}</DialogTitle>
				<DialogDescription className="mt-1">
					{environment ? t("addProject.descriptionOn", { environment: environment.name }) : t("addProject.description")}
				</DialogDescription>
			</div>

			<div className="flex min-h-0 flex-1 flex-col border-t border-foreground/[0.07] sm:flex-row">
				{/* Places: a column beside the list, a strip above it on a narrow screen. */}
				<nav
					aria-label={t("addProject.places")}
					className="flex shrink-0 gap-px overflow-x-auto border-b border-foreground/[0.07] bg-foreground/[0.025] p-2 sm:w-[176px] sm:flex-col sm:overflow-x-hidden sm:overflow-y-auto sm:border-r sm:border-b-0"
				>
					{home && place(<Home />, t("addProject.home"), home)}
					{recent.length > 0 && placeGroup(t("addProject.recent"))}
					{recent.map((item) => place(<History />, item.name, item.path))}
					{places && places.roots.length > 0 && placeGroup(t("addProject.disks"))}
					{places?.roots.map((root) => place(<HardDrive />, root.name, root.path))}
				</nav>

				<div className="flex min-w-0 flex-1 flex-col">
					{/* Where you are. */}
					<div className="flex h-11 shrink-0 items-center gap-1 px-2">
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={t("addProject.parentFolder")}
									disabled={!parent}
									onClick={() => parent && go(parent)}
								>
									<CornerLeftUp />
								</Button>
							</TooltipTrigger>
							<TooltipContent>{t("addProject.parentFolder")}</TooltipContent>
						</Tooltip>
						<div
							ref={trailRef}
							className="flex min-w-0 flex-1 items-center overflow-x-auto [scrollbar-width:none]"
							title={current}
						>
							{crumbs.map((crumb, index) => {
								const last = index === crumbs.length - 1;
								return (
									<span key={crumb.path} className="flex shrink-0 items-center">
										{index > 0 && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground/60" />}
										<button
											type="button"
											onClick={() => go(crumb.path)}
											className={cn(
												"rounded-md px-1.5 py-1 text-[13px] whitespace-nowrap transition-colors hover:bg-foreground/[0.06]",
												last ? "font-medium text-foreground" : "text-muted-foreground hover:text-foreground",
											)}
										>
											{crumb.label === "~" ? (
												<Home className="size-3.5" aria-label={t("addProject.home")} />
											) : (
												crumb.label
											)}
										</button>
									</span>
								);
							})}
						</div>
						{supportsHidden && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										type="button"
										variant="ghost"
										size="icon-sm"
										aria-label={toggleHiddenLabel}
										aria-pressed={showHidden}
										onClick={onToggleHidden}
										className={cn(showHidden && "bg-foreground/[0.08]")}
									>
										{showHidden ? <Eye /> : <EyeOff />}
									</Button>
								</TooltipTrigger>
								<TooltipContent>{toggleHiddenLabel}</TooltipContent>
							</Tooltip>
						)}
					</div>

					<div className="relative mx-2 mb-1 flex shrink-0 items-center">
						<Search className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground/70" />
						<input
							ref={inputRef}
							value={query}
							placeholder={t("addProject.filterPlaceholder")}
							aria-label={t("addProject.filterPlaceholder")}
							onChange={(e) => {
								setQuery(e.target.value);
								setActive(undefined);
								setActionError(undefined);
							}}
							onKeyDown={onKeyDown}
							autoFocus
							spellCheck={false}
							autoComplete="off"
							className="h-8 w-full rounded-lg bg-foreground/[0.05] pr-2.5 pl-8 text-[13px] outline-none transition-colors placeholder:text-muted-foreground/70 focus:bg-foreground/[0.07]"
						/>
					</div>

					<div
						ref={listRef}
						role="listbox"
						aria-label={t("common.addProject")}
						className={cn(
							"min-h-0 flex-1 overflow-y-auto p-2 pt-1 transition-opacity",
							!directory && shown && "opacity-50",
						)}
					>
						{loadError ? (
							<div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
								<p className="text-sm text-destructive">{loadError}</p>
								<Button variant="outline" size="sm" onClick={() => setRetry((value) => value + 1)}>
									{t("common.retry")}
								</Button>
							</div>
						) : !shown ? (
							<div className="flex h-full items-center justify-center text-muted-foreground">
								<Loader2 className="size-4 animate-spin" />
							</div>
						) : directory && ranked.length === 0 ? (
							<p className="px-2 py-6 text-center text-sm text-muted-foreground">
								{filter ? t("addProject.noMatch", { query: filter }) : t("addProject.empty")}
							</p>
						) : (
							(directory ? ranked : shown.entries.map((entry: DirEntry) => ({ entry, indices: [] }))).map(
								({ entry, indices }, index) => {
									const isActive = directory !== undefined && index === activeIndex;
									const isAdded = added.has(entry.path);
									return (
										<div
											key={entry.path}
											role="option"
											tabIndex={-1}
											aria-selected={isActive}
											data-index={index}
											onClick={() => go(entry.path)}
											onKeyDown={(e) => e.key === "Enter" && go(entry.path)}
											onMouseMove={() => !isActive && setActive(entry.path)}
											className={cn(
												"group flex h-9 cursor-default items-center gap-2.5 rounded-lg pr-1.5 pl-2.5 text-[13.5px]",
												isActive && "bg-foreground/[0.06]",
											)}
										>
											{entry.isRepo ? (
												<FolderGit2 className="size-4 shrink-0 text-foreground/70" aria-label={t("addProject.repo")} />
											) : (
												<Folder className="size-4 shrink-0 text-muted-foreground" />
											)}
											<span className={cn("min-w-0 flex-1 truncate", filter && "text-foreground/75")}>
												{highlightName(entry.name, indices)}
											</span>
											{isAdded ? (
												<span className="shrink-0 pr-1 text-xs text-muted-foreground">{t("addProject.added")}</span>
											) : (
												<Button
													type="button"
													variant="ghost"
													size="xs"
													tabIndex={-1}
													disabled={adding !== undefined}
													className={cn("shrink-0 opacity-0 group-hover:opacity-100", isActive && "opacity-100")}
													onClick={(e) => {
														e.stopPropagation();
														void add(entry.path);
													}}
												>
													{adding === entry.path && <Loader2 className="animate-spin" />}
													{t("addProject.addThis")}
												</Button>
											)}
											<ChevronRight className="size-4 shrink-0 text-muted-foreground/50" />
										</div>
									);
								},
							)
						)}
					</div>
				</div>
			</div>

			<div className="flex shrink-0 items-center gap-3 border-t border-foreground/[0.07] px-5 py-3">
				<span
					className={cn(
						"min-w-0 flex-1 truncate text-xs",
						actionError ? "text-destructive" : "invisible text-muted-foreground sm:visible",
					)}
					title={actionError ?? undefined}
				>
					{actionError ?? t("addProject.keys")}
				</span>
				<Button variant="ghost" onClick={() => close(false)}>
					{t("common.cancel")}
				</Button>
				<Button
					className="max-w-[46%] shrink-0"
					onClick={() => void add(current)}
					disabled={!directory || adding !== undefined}
				>
					{adding === current && <Loader2 className="animate-spin" />}
					<span className="truncate">{t("addProject.add", { name: current ? folderName(current) : "" })}</span>
				</Button>
			</div>
		</DialogContent>
	);
}
