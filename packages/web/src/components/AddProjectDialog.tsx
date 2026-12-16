import type { DirEntry, MethodResult } from "@argonium/shared";
import { ChevronRight, ChevronUp, Eye, EyeOff, Folder, Home, Loader2 } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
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
import { filterAndRankDirs, splitFolderInput, withTrailingSeparator } from "@/lib/folder-picker";
import { displayPath } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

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
				<span key={i} className="font-semibold text-foreground underline decoration-primary/60 underline-offset-2">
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

function FolderPicker({ showHidden, onToggleHidden }: { showHidden: boolean; onToggleHidden: () => void }) {
	const { t } = useTranslation();
	const environment = useApp((s) => s.environment);
	const latestCwd = useApp((s) => s.sessions[0]?.cwd ?? s.projects[0]?.cwd);
	const supportsHidden = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("fs.listDir.includeHidden"),
	);
	const addProject = useApp((s) => s.addProject);
	const close = useApp((s) => s.setAddProjectOpen);

	const [input, setInput] = useState("");
	const [listing, setListing] = useState<{ key: string; directory: Directory }>();
	const [browseError, setBrowseError] = useState<{ key: string; message: string }>();
	const [actionError, setActionError] = useState<string>();
	const [retry, setRetry] = useState(0);
	const [creating, setCreating] = useState(false);
	const [selectedPath, setSelectedPath] = useState<string>();

	const inputRef = useRef<HTMLInputElement>(null);
	const listRef = useRef<HTMLUListElement>(null);
	const edited = useRef(false);
	const mounted = useRef(false);

	const parsed = splitFolderInput(input, listing?.directory.path);
	const includeHidden = supportsHidden && (showHidden || parsed.filter.startsWith("."));
	const initial = parsed.dir === undefined;
	const target = initial ? latestCwd : parsed.dir;
	const key = JSON.stringify([includeHidden, initial, target, retry]);
	const directory = listing?.key === key ? listing.directory : undefined;
	const parent = listing?.directory.parent;

	useEffect(() => {
		mounted.current = true;
		return () => {
			mounted.current = false;
		};
	}, []);

	useEffect(() => {
		if (directory) return;

		let cancelled = false;
		const load = async () => {
			const request = (path?: string) =>
				getClient().request("fs.listDir", {
					path,
					dirsOnly: true,
					...(includeHidden ? { includeHidden: true } : {}),
				});
			try {
				let result = await request(target);
				// Start next to the most recent project when the user has not supplied a path.
				if (initial && target && result.parent && !cancelled) result = await request(result.parent);
				if (cancelled) return;
				const resultKey = initial ? JSON.stringify([includeHidden, false, result.path, retry]) : key;
				setListing({ key: resultKey, directory: result });
				if (initial && !edited.current) setInput(withTrailingSeparator(result.path));
			} catch (error) {
				if (!cancelled) setBrowseError({ key, message: error instanceof Error ? error.message : String(error) });
			}
		};
		const timer = setTimeout(() => void load(), initial ? 0 : 120);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [directory, includeHidden, initial, key, retry, target]);

	const filter = parsed.filter;
	const filtered = useMemo(() => filterAndRankDirs(directory?.entries ?? [], filter), [directory, filter]);
	const activeIndex = filtered.findIndex(({ entry }) => entry.path === selectedPath);
	const highlighted = filtered[activeIndex]?.entry;
	const uniqueMatch = filtered.length === 1 ? filtered[0]?.entry : undefined;
	const trimmed = input.trim();
	const typedPath = trimmed === "~" || /[/\\]/.test(trimmed) ? trimmed : "";
	const currentPath = !filter ? directory?.path : undefined;
	const suggestedPath = !typedPath ? uniqueMatch?.path : undefined;
	const knownPath = highlighted?.path ?? currentPath ?? suggestedPath;
	const targetPath = knownPath ?? typedPath;
	const error = actionError ?? (browseError?.key === key && !directory ? browseError.message : undefined);

	useEffect(() => {
		if (activeIndex >= 0)
			listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
	}, [activeIndex]);

	const changeInput = (value: string) => {
		edited.current = true;
		setInput(value);
		setSelectedPath(undefined);
		setActionError(undefined);
	};

	const retryBrowse = () => {
		setBrowseError(undefined);
		setRetry((current) => current + 1);
	};

	const enterFolder = (folderPath: string) => {
		changeInput(withTrailingSeparator(folderPath));
		retryBrowse();
		inputRef.current?.focus();
	};

	const create = async (cwd: string, resolvePath = false) => {
		if (!cwd || creating) return;
		setCreating(true);
		setActionError(undefined);
		try {
			if (resolvePath) {
				const result = await getClient().request("fs.listDir", { path: cwd, dirsOnly: true });
				if (!mounted.current) return;
				cwd = result.path;
			}
			await addProject(cwd);
			if (mounted.current) close(false);
		} catch (error) {
			if (mounted.current) setActionError(error instanceof Error ? error.message : String(error));
		} finally {
			if (mounted.current) setCreating(false);
		}
	};

	const selectFolder = (entry: DirEntry) => {
		setSelectedPath(entry.path);
		setActionError(undefined);
	};

	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.nativeEvent.isComposing) return;
		if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
			e.preventDefault();
			void create(targetPath, !knownPath);
			return;
		}
		if ((e.key === "ArrowDown" || e.key === "ArrowUp") && filtered.length > 0) {
			e.preventDefault();
			const next =
				e.key === "ArrowDown"
					? (activeIndex + 1) % filtered.length
					: activeIndex <= 0
						? filtered.length - 1
						: activeIndex - 1;
			const entry = filtered[next]?.entry;
			if (entry) selectFolder(entry);
			return;
		}
		if (e.key === "Tab" && !e.shiftKey && filter) {
			const completion = highlighted ?? uniqueMatch;
			if (completion) {
				e.preventDefault();
				enterFolder(completion.path);
			}
			return;
		}
		if (e.key === "Enter") {
			e.preventDefault();
			if (highlighted) enterFolder(highlighted.path);
			else if (directory && !filter) void create(directory.path);
			else if (typedPath) enterFolder(typedPath);
			else if (uniqueMatch) enterFolder(uniqueMatch.path);
			else if (browseError?.key === key) retryBrowse();
		}
	};

	const toggleHiddenLabel = showHidden ? t("addProject.hideDotfiles") : t("addProject.showDotfiles");

	return (
		<DialogContent className="grid-cols-[minmax(0,1fr)] sm:max-w-lg">
			<DialogHeader>
				<DialogTitle>{t("common.addProject")}</DialogTitle>
				<DialogDescription>
					{environment ? t("addProject.descriptionOn", { environment: environment.name }) : t("addProject.description")}
				</DialogDescription>
			</DialogHeader>

			<div className="flex gap-1.5">
				<Input
					ref={inputRef}
					value={input}
					placeholder={t("addProject.inputPlaceholder")}
					aria-label={t("addProject.inputPlaceholder")}
					onChange={(e) => changeInput(e.target.value)}
					onKeyDown={onKeyDown}
					autoFocus
					spellCheck={false}
					autoComplete="off"
					className="font-mono text-xs"
				/>
				{environment?.homeDir && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant="outline"
								size="icon"
								aria-label={t("addProject.home")}
								onClick={() => enterFolder(environment.homeDir)}
							>
								<Home />
							</Button>
						</TooltipTrigger>
						<TooltipContent>{t("addProject.home")}</TooltipContent>
					</Tooltip>
				)}
				<Tooltip>
					<TooltipTrigger asChild>
						<Button
							type="button"
							variant="outline"
							size="icon"
							aria-label={t("addProject.parentFolder")}
							disabled={!parent}
							onClick={() => parent && enterFolder(parent)}
						>
							<ChevronUp />
						</Button>
					</TooltipTrigger>
					<TooltipContent>{t("addProject.parentFolder")}</TooltipContent>
				</Tooltip>
				{supportsHidden && (
					<Tooltip>
						<TooltipTrigger asChild>
							<Button
								type="button"
								variant={showHidden ? "secondary" : "outline"}
								size="icon"
								aria-label={toggleHiddenLabel}
								aria-pressed={showHidden}
								onClick={onToggleHidden}
							>
								{showHidden ? <Eye /> : <EyeOff />}
							</Button>
						</TooltipTrigger>
						<TooltipContent>{toggleHiddenLabel}</TooltipContent>
					</Tooltip>
				)}
			</div>

			<div className="h-64 overflow-y-auto rounded-lg border">
				{error ? (
					<p className="p-3 text-sm text-destructive">{error}</p>
				) : !directory ? (
					<div className="flex h-full items-center justify-center text-muted-foreground">
						<Loader2 className="size-4 animate-spin" />
					</div>
				) : directory.entries.length === 0 ? (
					<p className="p-3 text-sm text-muted-foreground">{t("addProject.empty")}</p>
				) : filtered.length === 0 ? (
					<p className="p-3 text-sm text-muted-foreground">
						{t("addProject.noMatch", { query: parsed.filter.trim() })}
					</p>
				) : (
					<ul ref={listRef} className="p-1" aria-label={t("common.addProject")}>
						{filtered.map(({ entry, indices }, index) => (
							<li key={entry.path} data-index={index} className="flex items-center gap-1">
								<button
									type="button"
									aria-pressed={index === activeIndex}
									className={cn(
										"flex min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted/70",
										index === activeIndex && "bg-accent text-accent-foreground hover:bg-accent",
									)}
									onClick={() => selectFolder(entry)}
									onDoubleClick={() => void create(entry.path)}
								>
									<Folder className="size-4 shrink-0 text-muted-foreground" />
									<span className="truncate">{highlightName(entry.name, indices)}</span>
								</button>
								<Button
									type="button"
									variant="ghost"
									size="icon-sm"
									aria-label={t("addProject.openFolder", { name: entry.name })}
									onClick={() => enterFolder(entry.path)}
								>
									<ChevronRight />
								</Button>
							</li>
						))}
					</ul>
				)}
			</div>

			<p className="text-[11px] text-muted-foreground">{t("addProject.hint")}</p>

			<DialogFooter className="items-center sm:justify-between">
				<span className="min-w-0 truncate font-mono text-xs text-muted-foreground" title={targetPath}>
					{displayPath(targetPath, environment?.homeDir)}
				</span>
				<Button
					className="shrink-0"
					onClick={() => void create(targetPath, !knownPath)}
					disabled={!targetPath || creating}
				>
					{creating && <Loader2 className="animate-spin" />}
					{t("common.addProject")}
				</Button>
			</DialogFooter>
		</DialogContent>
	);
}
