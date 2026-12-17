import { type DirEntry, isValidFileName } from "@argonium/shared";
import {
	ChevronRight,
	Crosshair,
	Eye,
	EyeOff,
	FilePlus,
	Filter,
	Folder,
	FolderOpen,
	FolderPlus,
	Link2,
	ListCollapse,
	RotateCw,
	Search,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { VList, type VListHandle } from "virtua";
import { FileIcon } from "@/components/FileIcon";
import { GlobalSearch, useCanGlobalSearch } from "@/components/GlobalSearch";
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
import { type FileNavigation, useFileNavigation } from "@/gui/adapters/file-navigation";
import { gitHistory, openTerminal } from "@/gui/adapters/panel-commands";
import { moveWorkspacePath, removeWorkspacePath } from "@/gui/adapters/workspaces";
import { useComposer } from "@/lib/composer-insert";
import { hasDraggedPath, readDraggedPath, setDraggedPath } from "@/lib/file-drag";
import { scheduleFileTree } from "@/lib/file-tree-refresh";
import { basename } from "@/lib/format";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useDesktop } from "@/stores/desktop";
import { fileWorkspace, useFileWorkspace } from "@/stores/file-workspace";
import { useSidePanel } from "@/stores/side-panel";
import { under } from "@/stores/workspace";

type Dir =
	| { status: "loading"; entries?: DirEntry[] }
	| { status: "ready"; entries: DirEntry[]; truncated?: boolean }
	| { status: "error"; message: string };

interface Row {
	entry: DirEntry;
	depth: number;
	/** Path relative to the tree's root, `/`-separated (what a prompt references). */
	ref: string;
	expanded: boolean;
	dir?: Dir;
}

/**
 * The session cwd's files, loaded one directory at a time with fs.listDir (decisions D26). Expanded
 * directories are kept per cwd in the side-panel store; listings are kept while the tree is mounted.
 */
export function FileTree({ cwd, visible = true }: { cwd: string; visible?: boolean }) {
	const { t } = useTranslation();
	const tree = useApp((s) => s.connection?.status === "connected" && s.connection.capabilities.includes("fs.tree"));
	const includeIgnored = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("fs.tree.includeIgnored"),
	);
	const expanded = useFileWorkspace((s) => fileWorkspace(s, cwd).expanded);
	const activeFileResolved = useFileWorkspace((s) => {
		const panel = fileWorkspace(s, cwd);
		return panel.files.find((f) => f.key === panel.active)?.resolved;
	});
	const setExpanded = useFileWorkspace((s) => s.setExpanded);
	const collapseAll = useFileWorkspace((s) => s.collapseAll);
	const files = useFileNavigation(cwd);
	const composer = useComposer(cwd);
	const history = gitHistory.useCommand(cwd);
	const terminal = openTerminal.useCommand(cwd);
	const isLocalDesktop = useDesktop((s) => s.available && (!s.connections.length || s.activeId === "local"));
	const openLocalPath = useDesktop((s) => s.openLocalPath);
	const revealLocalPath = useDesktop((s) => s.revealLocalPath);
	const trashLocalPath = useDesktop((s) => s.trashLocalPath);
	// Like VS Code: the OS trash where there is one (local desktop), otherwise a permanent delete.
	const useTrash = useDesktop((s) => s.available && s.canTrash());
	const [dirs, setDirs] = useState<Record<string, Dir>>({});
	const [root, setRoot] = useState<string>();
	const [clipboard, setClipboard] = useState<{ mode: "cut" | "copy"; items: { path: string; name: string }[] }>();
	const [modal, setModal] = useState<
		| { kind: "newFile" | "newFolder"; dir: string }
		| { kind: "rename"; entry: DirEntry }
		| { kind: "delete"; entries: DirEntry[] }
	>();
	const [modalName, setModalName] = useState("");
	const [busy, setBusy] = useState(false);
	const [focusedPath, setFocusedPath] = useState<string>();
	const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
	const selectionAnchor = useRef<string | undefined>(undefined);
	const [filterOpen, setFilterOpen] = useState(false);
	const [filterQuery, setFilterQuery] = useState("");
	const [hideIgnored, setHideIgnored] = useState(false);
	const [dropTargetDir, setDropTargetDir] = useState<string>();
	const [searchTarget, setSearchTarget] = useState<FileNavigation>();
	const canGlobalSearch = useCanGlobalSearch();
	const vlistRef = useRef<VListHandle>(null);
	const modalInputRef = useRef<HTMLInputElement>(null);
	const connection = useApp((s) => s.connection);
	const connected = connection?.status === "connected";
	// Check before issuing a mutation as well as after awaiting it: the client queues offline requests.
	const stale = () => !connected || connection !== useApp.getState().connection || files?.signal.aborted;
	const panelOpen = useSidePanel((s) => s.open);
	const scheduler = useRef<ReturnType<typeof scheduleFileTree> | undefined>(undefined);
	const refresh = () => scheduler.current?.refresh();

	useLayoutEffect(() => {
		setDirs({});
		setRoot(connection?.status === "connected" ? cwd : undefined);
	}, [cwd, connection]);

	useLayoutEffect(() => {
		if (connection?.status !== "connected" || !panelOpen || !visible) return;
		const client = getClient();
		const controller = scheduleFileTree(
			client,
			cwd,
			(id) => useApp.getState().sessionStates[id]?.cwd,
			fileWorkspace(useFileWorkspace.getState(), cwd).expanded,
			async (path, isCurrent) => {
				setDirs((current) => ({
					...current,
					[path]: { status: "loading", entries: current[path]?.status === "ready" ? current[path].entries : undefined },
				}));
				try {
					const result = await client.request("fs.listDir", {
						path,
						dirsOnly: false,
						tree,
						...(includeIgnored ? { includeIgnored: true } : {}),
					});
					if (!isCurrent()) return;
					setDirs((current) => ({
						...current,
						[path]: { status: "ready", entries: result.entries, truncated: result.truncated },
					}));
				} catch (error) {
					if (!isCurrent()) return;
					setDirs((current) => ({
						...current,
						[path]: { status: "error", message: error instanceof Error ? error.message : String(error) },
					}));
				}
			},
		);
		scheduler.current = controller;
		return () => {
			controller.dispose();
			scheduler.current = undefined;
		};
	}, [connection, panelOpen, visible, cwd, tree, includeIgnored]);

	useLayoutEffect(() => scheduler.current?.expand(expanded), [expanded]);

	const rows = useMemo(() => {
		const out: Row[] = [];
		const open = new Set(expanded);
		const needle = filterQuery.trim().toLowerCase();
		const walk = (path: string, depth: number, prefix: string) => {
			const dir = dirs[path];
			const entries = dir && dir.status !== "error" ? (dir.entries ?? []) : [];
			for (const entry of entries) {
				if (hideIgnored && entry.ignored) continue;
				const ref = prefix + entry.name;
				const isOpen = entry.isDir && open.has(entry.path);
				const matches = !needle || entry.name.toLowerCase().includes(needle) || ref.toLowerCase().includes(needle);
				if (matches || (isOpen && entry.isDir)) {
					out.push({ entry, depth, ref, expanded: isOpen, dir: entry.isDir ? dirs[entry.path] : undefined });
				}
				if (isOpen) walk(entry.path, depth + 1, `${ref}/`);
			}
		};
		if (root) walk(root, 0, "");
		return out;
	}, [dirs, expanded, root, hideIgnored, filterQuery]);

	const revealActiveFile = () => {
		if (!activeFileResolved || !root) return;
		if (!under(activeFileResolved, root)) return;
		const rel = activeFileResolved.slice(root.length).replace(/^[\\/]+/, "");
		const parts = rel.split(/[\\/]/).filter(Boolean);
		if (parts.length === 0) return;
		let cur = root;
		for (let i = 0; i < parts.length - 1; i++) {
			cur = joinPath(cur, parts[i]!);
			setExpanded(cwd, cur, true);
		}
		setFocusedPath(activeFileResolved);
		requestAnimationFrame(() => {
			const idx = rows.findIndex((r) => r.entry.path === activeFileResolved);
			if (idx >= 0) vlistRef.current?.scrollToIndex(idx, { align: "center" });
		});
	};

	const moveEntry = async (fromPath: string, toDir: string) => {
		if (stale()) return;
		const name = basename(fromPath);
		const to = joinPath(toDir, name);
		if (fromPath === to || parentDir(fromPath) === toDir || under(toDir, fromPath)) return;
		try {
			const { path } = await getClient().request("fs.rename", {
				from: fromPath,
				to,
				operationId: operationId(),
			});
			if (stale()) return;
			moveWorkspacePath(cwd, fromPath, path);
			setExpanded(cwd, toDir, true);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		}
	};

	useEffect(() => {
		if (modal?.kind !== "rename") return;
		requestAnimationFrame(() => {
			const input = modalInputRef.current;
			if (!input) return;
			input.focus();
			if (!modal.entry.isDir) {
				const dot = modal.entry.name.lastIndexOf(".");
				if (dot > 0) input.setSelectionRange(0, dot);
				else input.select();
			} else {
				input.select();
			}
		});
	}, [modal]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset selection when cwd changes
	useEffect(() => {
		setSelectedPaths(new Set());
		selectionAnchor.current = undefined;
	}, [cwd]);

	const rootDir = root ? dirs[root] : undefined;

	const joinPath = (dir: string, name: string) => {
		const sep = dir.includes("\\") && !dir.includes("/") ? "\\" : "/";
		return dir.endsWith("/") || dir.endsWith("\\") ? `${dir}${name}` : `${dir}${sep}${name}`;
	};

	const parentDir = (path: string) => {
		const idx = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
		return idx > 0 ? path.slice(0, idx) : cwd;
	};

	const openCreateModal = (kind: "newFile" | "newFolder", dir: string) => {
		setModalName("");
		setModal({ kind, dir });
	};

	const openRenameModal = (entry: DirEntry) => {
		setModalName(entry.name);
		setModal({ kind: "rename", entry });
	};

	const copyText = (text: string) => {
		navigator.clipboard.writeText(text).then(
			() => toast(t("files.pathCopied")),
			() => toast.error(t("chat.copyFailed")),
		);
	};

	/** `name` in `dir`, or "name copy.ext", "name copy 2.ext"… when the loaded listing already has it. */
	const uniqueName = (dir: string, name: string) => {
		const listing = dirs[dir];
		const taken = new Set(listing && listing.status !== "error" ? (listing.entries ?? []).map((e) => e.name) : []);
		if (!taken.has(name)) return name;
		const dot = name.lastIndexOf(".");
		const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
		for (let i = 1; ; i++) {
			const candidate = `${stem} ${t("files.copySuffix")}${i > 1 ? ` ${i}` : ""}${ext}`;
			if (!taken.has(candidate)) return candidate;
		}
	};

	const actionTargets = (row?: Row): Row[] => {
		if (row && selectedPaths.size > 1 && selectedPaths.has(row.entry.path)) {
			const selected = rows.filter((r) => selectedPaths.has(r.entry.path));
			return selected.filter((r) => !selected.some((other) => other !== r && under(r.entry.path, other.entry.path)));
		}
		if (!row && selectedPaths.size > 1) {
			const selected = rows.filter((r) => selectedPaths.has(r.entry.path));
			return selected.filter((r) => !selected.some((other) => other !== r && under(r.entry.path, other.entry.path)));
		}
		return row ? [row] : [];
	};

	const handlePaste = async (targetDir: string) => {
		if (!clipboard || stale()) return;
		try {
			for (const item of clipboard.items) {
				if (clipboard.mode === "cut") {
					const dest = joinPath(targetDir, item.name);
					if (dest === item.path || under(targetDir, item.path)) continue;
					const { path } = await getClient().request("fs.rename", {
						from: item.path,
						to: dest,
						operationId: operationId(),
					});
					if (stale()) return;
					moveWorkspacePath(cwd, item.path, path);
				} else {
					await getClient().request("fs.copy", {
						from: item.path,
						to: joinPath(targetDir, uniqueName(targetDir, item.name)),
						uniqueSuffix: ` ${t("files.copySuffix")}`,
						operationId: operationId(),
					});
					if (stale()) return;
				}
			}
			if (clipboard.mode === "cut") setClipboard(undefined);
			toast(t("files.pasted"));
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		}
	};

	const handleDownload = async (path: string) => {
		try {
			const res = await getClient().request("fs.downloadFile", { path });
			const bytes = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0));
			const blob = new Blob([bytes], { type: res.mimeType });
			const url = URL.createObjectURL(blob);
			const a = document.createElement("a");
			a.href = url;
			a.download = res.name;
			a.click();
			// Revoking right away can cancel the download in some browsers.
			setTimeout(() => URL.revokeObjectURL(url), 60_000);
			toast(t("files.downloaded"));
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		}
	};

	const addToChat = (row: Row) => {
		const added = composer?.addPath({
			path: row.entry.path,
			ref: row.ref,
			name: row.entry.name,
			isDir: row.entry.isDir,
		});
		if (!added) toast(t("files.noComposer"));
	};

	const windowsPaths = cwd.includes("\\") && !cwd.includes("/");
	const trimmedModalName = modalName.trim();
	const isValidModalPath = (() => {
		if (!trimmedModalName) return true;
		if (modal?.kind === "newFile" || modal?.kind === "newFolder") {
			const segments = trimmedModalName.split(/[\\/]/);
			return segments.length > 0 && segments.every((seg) => isValidFileName(seg, windowsPaths));
		}
		return isValidFileName(trimmedModalName, windowsPaths);
	})();
	const nameError =
		modal && modal.kind !== "delete" && trimmedModalName && !isValidModalPath ? t("files.invalidName") : undefined;

	const submitModal = async () => {
		if (!modal || busy || nameError || stale()) return;
		setBusy(true);
		try {
			if (modal.kind === "newFile" || modal.kind === "newFolder") {
				const name = modalName.trim();
				if (!name) return;
				const target = joinPath(modal.dir, name);
				if (modal.kind === "newFile") {
					const { path } = await getClient().request("fs.createFile", { path: target, operationId: operationId() });
					if (stale()) return;
					setExpanded(cwd, modal.dir, true);
					files?.open({ target: path, literal: true });
				} else {
					await getClient().request("fs.createDir", { path: target, operationId: operationId() });
					if (stale()) return;
					setExpanded(cwd, modal.dir, true);
				}
			} else if (modal.kind === "rename") {
				const name = modalName.trim();
				if (!name || name === modal.entry.name) {
					setModal(undefined);
					return;
				}
				const to = joinPath(parentDir(modal.entry.path), name);
				const { path } = await getClient().request("fs.rename", {
					from: modal.entry.path,
					to,
					operationId: operationId(),
				});
				if (stale()) return;
				moveWorkspacePath(cwd, modal.entry.path, path);
				toast(t("files.renamed"));
			} else if (modal.kind === "delete") {
				for (const entry of modal.entries) {
					if (useTrash) await trashLocalPath(entry.path);
					else await getClient().request("fs.delete", { path: entry.path, operationId: operationId() });
					if (stale()) return;
					removeWorkspacePath(cwd, entry.path);
					if (clipboard) {
						const remaining = clipboard.items.filter((i) => !under(i.path, entry.path));
						setClipboard(remaining.length ? { ...clipboard, items: remaining } : undefined);
					}
				}
				setSelectedPaths(new Set());
				// Backend operations already emit fs_changed; native trash bypasses the backend.
				if (useTrash) refresh();
				toast(t(useTrash ? "files.trashed" : "files.deleted"));
			}
			setModal(undefined);
		} catch (error) {
			toast.error(error instanceof Error ? error.message : String(error));
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-8 shrink-0 items-center gap-1 border-b pr-1.5 pl-3">
				<span className="min-w-0 flex-1 truncate text-xs font-medium text-muted-foreground" title={cwd}>
					{basename(cwd)}
				</span>
				{selectedPaths.size > 1 && (
					<button
						type="button"
						onClick={() => setSelectedPaths(new Set())}
						className="shrink-0 rounded bg-primary/15 px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/25"
						title={t("common.cancel")}
					>
						{t("files.selectedCount", { count: selectedPaths.size })}
					</button>
				)}
				{canGlobalSearch && files && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("files.searchInFiles")}
						title={t("files.searchInFiles")}
						onClick={() => setSearchTarget(files)}
					>
						<Search />
					</Button>
				)}
				{activeFileResolved && root && under(activeFileResolved, root) && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("files.revealActive")}
						title={t("files.revealActive")}
						onClick={() => void revealActiveFile()}
					>
						<Crosshair />
					</Button>
				)}
				<Button
					variant={filterOpen ? "secondary" : "ghost"}
					size="icon-xs"
					aria-label={t("files.toggleFilter")}
					title={t("files.toggleFilter")}
					onClick={() => {
						setFilterOpen((v) => {
							if (v) setFilterQuery("");
							return !v;
						});
					}}
				>
					<Filter />
				</Button>
				<Button
					variant={hideIgnored ? "secondary" : "ghost"}
					size="icon-xs"
					aria-label={t(hideIgnored ? "files.showIgnored" : "files.hideIgnored")}
					title={t(hideIgnored ? "files.showIgnored" : "files.hideIgnored")}
					onClick={() => setHideIgnored((v) => !v)}
				>
					{hideIgnored ? <EyeOff /> : <Eye />}
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("files.newFile")}
					disabled={!connected}
					title={t("files.newFile")}
					onClick={() => openCreateModal("newFile", cwd)}
				>
					<FilePlus />
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("files.newFolder")}
					disabled={!connected}
					title={t("files.newFolder")}
					onClick={() => openCreateModal("newFolder", cwd)}
				>
					<FolderPlus />
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("files.collapseAll")}
					title={t("files.collapseAll")}
					onClick={() => collapseAll(cwd)}
				>
					<ListCollapse />
				</Button>
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("files.refresh")}
					title={t("files.refresh")}
					onClick={refresh}
				>
					<RotateCw />
				</Button>
			</div>
			{filterOpen && (
				<div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
					<Input
						autoFocus
						value={filterQuery}
						onChange={(e) => setFilterQuery(e.target.value)}
						placeholder={t("files.filterPlaceholder")}
						onKeyDown={(e) => {
							if (e.key === "Escape") {
								e.preventDefault();
								setFilterQuery("");
								setFilterOpen(false);
							}
						}}
						className="h-6 min-w-0 flex-1 px-2 text-xs"
					/>
					{filterQuery && (
						<Button variant="ghost" size="icon-xs" className="h-6 w-6" onClick={() => setFilterQuery("")}>
							<X className="size-3.5" />
						</Button>
					)}
				</div>
			)}
			<ContextMenu>
				<ContextMenuTrigger asChild>
					{/* biome-ignore lint/a11y/noStaticElementInteractions: keyboard navigation and drop target for file tree */}
					<div
						className="flex min-h-0 flex-1 flex-col outline-none"
						// biome-ignore lint/a11y/noNoninteractiveTabindex: tree container needs focus for keyboard navigation
						tabIndex={0}
						onKeyDown={(e) => {
							if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
							const idx = focusedPath ? rows.findIndex((r) => r.entry.path === focusedPath) : -1;
							const current = idx >= 0 ? rows[idx] : undefined;
							const mod = e.metaKey || e.ctrlKey;
							if (e.key === "ArrowDown") {
								e.preventDefault();
								const nextIdx = Math.min(rows.length - 1, idx + 1);
								const next = rows[nextIdx];
								if (next) {
									setFocusedPath(next.entry.path);
									vlistRef.current?.scrollToIndex(nextIdx, { align: "nearest" });
								}
							} else if (e.key === "ArrowUp") {
								e.preventDefault();
								const prevIdx = idx <= 0 ? 0 : idx - 1;
								const prev = rows[prevIdx];
								if (prev) {
									setFocusedPath(prev.entry.path);
									vlistRef.current?.scrollToIndex(prevIdx, { align: "nearest" });
								}
							} else if (e.key === "ArrowRight" && current?.entry.isDir) {
								e.preventDefault();
								if (!current.expanded) {
									setExpanded(cwd, current.entry.path, true);
								} else if (rows[idx + 1] && rows[idx + 1]!.depth > current.depth) {
									setFocusedPath(rows[idx + 1]!.entry.path);
								}
							} else if (e.key === "ArrowLeft" && current) {
								e.preventDefault();
								if (current.entry.isDir && current.expanded) {
									setExpanded(cwd, current.entry.path, false);
								} else {
									const p = parentDir(current.entry.path);
									const pIdx = rows.findIndex((r) => r.entry.path === p);
									if (pIdx >= 0) {
										setFocusedPath(p);
										vlistRef.current?.scrollToIndex(pIdx, { align: "nearest" });
									}
								}
							} else if (e.key === "Enter" && current) {
								e.preventDefault();
								if (current.entry.isDir) {
									setExpanded(cwd, current.entry.path, !current.expanded);
								} else {
									files?.open({ target: current.entry.path, literal: true });
								}
							} else if (e.key === "F2" && current) {
								e.preventDefault();
								setModalName(current.entry.name);
								setModal({ kind: "rename", entry: current.entry });
							} else if (e.key === "Escape" && selectedPaths.size > 0) {
								e.preventDefault();
								setSelectedPaths(new Set());
							} else if ((e.key === "Delete" || e.key === "Backspace") && (selectedPaths.size > 1 || current)) {
								e.preventDefault();
								const targets = actionTargets(current);
								if (targets.length > 0) setModal({ kind: "delete", entries: targets.map((r) => r.entry) });
							} else if (mod && e.key.toLowerCase() === "c" && (selectedPaths.size > 1 || current)) {
								e.preventDefault();
								const targets = actionTargets(current);
								if (targets.length > 0) {
									setClipboard({
										mode: "copy",
										items: targets.map((r) => ({ path: r.entry.path, name: r.entry.name })),
									});
								}
							} else if (mod && e.key.toLowerCase() === "x" && (selectedPaths.size > 1 || current)) {
								e.preventDefault();
								const targets = actionTargets(current);
								if (targets.length > 0) {
									setClipboard({
										mode: "cut",
										items: targets.map((r) => ({ path: r.entry.path, name: r.entry.name })),
									});
								}
							} else if (mod && e.key.toLowerCase() === "v" && clipboard) {
								e.preventDefault();
								const targetDir = current?.entry.isDir
									? current.entry.path
									: current
										? parentDir(current.entry.path)
										: cwd;
								void handlePaste(targetDir);
							}
						}}
						onDragOver={(e) => {
							if (hasDraggedPath(e.dataTransfer)) {
								e.preventDefault();
								e.dataTransfer.dropEffect = "move";
							}
						}}
						onDrop={(e) => {
							const dragged = readDraggedPath(e.dataTransfer);
							setDropTargetDir(undefined);
							if (dragged && root) {
								e.preventDefault();
								void moveEntry(dragged.path, root);
							}
						}}
					>
						{!rootDir || (rootDir.status === "loading" && !rootDir.entries) ? (
							<p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
						) : rootDir.status === "error" ? (
							<p className="px-4 py-6 text-center text-sm text-destructive">{rootDir.message}</p>
						) : rows.length === 0 ? (
							<p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("files.emptyDir")}</p>
						) : (
							<VList
								ref={vlistRef}
								data={rows}
								className="flex-1 py-1 text-sm"
								role="tree"
								aria-label={t("files.tree")}
							>
								{(row) => (
									<TreeRow
										key={row.entry.path}
										row={row}
										active={row.entry.path === activeFileResolved}
										selected={selectedPaths.has(row.entry.path)}
										focused={row.entry.path === focusedPath}
										dropTarget={dropTargetDir === row.entry.path}
										onDragOverDir={(e) => {
											if (!row.entry.isDir) return;
											if (!hasDraggedPath(e.dataTransfer)) return;
											e.preventDefault();
											e.stopPropagation();
											e.dataTransfer.dropEffect = "move";
											setDropTargetDir(row.entry.path);
										}}
										onDragLeaveDir={() => {
											if (dropTargetDir === row.entry.path) setDropTargetDir(undefined);
										}}
										onDropDir={(e) => {
											if (!row.entry.isDir) return;
											const dragged = readDraggedPath(e.dataTransfer);
											setDropTargetDir(undefined);
											if (!dragged || dragged.path === row.entry.path || under(row.entry.path, dragged.path)) return;
											e.preventDefault();
											e.stopPropagation();
											if (selectedPaths.size > 1 && selectedPaths.has(dragged.path)) {
												const targets = actionTargets();
												void (async () => {
													for (const tRow of targets) {
														if (tRow.entry.path !== row.entry.path && !under(row.entry.path, tRow.entry.path)) {
															await moveEntry(tRow.entry.path, row.entry.path);
														}
													}
													setSelectedPaths(new Set());
												})();
											} else {
												void moveEntry(dragged.path, row.entry.path);
											}
										}}
										onActivate={(e) => {
											setFocusedPath(row.entry.path);
											if (e.metaKey || e.ctrlKey) {
												e.preventDefault();
												setSelectedPaths((prev) => {
													const next = new Set(prev);
													if (next.has(row.entry.path)) next.delete(row.entry.path);
													else next.add(row.entry.path);
													return next;
												});
												selectionAnchor.current = row.entry.path;
												return;
											}
											if (e.shiftKey) {
												e.preventDefault();
												const anchor = selectionAnchor.current ?? focusedPath ?? row.entry.path;
												const aIdx = rows.findIndex((r) => r.entry.path === anchor);
												const bIdx = rows.findIndex((r) => r.entry.path === row.entry.path);
												if (aIdx >= 0 && bIdx >= 0) {
													const [start, end] = aIdx <= bIdx ? [aIdx, bIdx] : [bIdx, aIdx];
													setSelectedPaths(new Set(rows.slice(start, end + 1).map((r) => r.entry.path)));
												} else {
													setSelectedPaths(new Set([row.entry.path]));
												}
												return;
											}
											setSelectedPaths(new Set());
											selectionAnchor.current = row.entry.path;
											if (row.entry.isDir) {
												setExpanded(cwd, row.entry.path, !row.expanded);
											} else {
												files?.open({ target: row.entry.path, literal: true });
											}
										}}
										menu={
											<ContextMenuContent>
												{row.entry.isDir ? (
													<>
														<ContextMenuItem onSelect={() => openCreateModal("newFile", row.entry.path)}>
															{t("files.newFile")}
														</ContextMenuItem>
														<ContextMenuItem onSelect={() => openCreateModal("newFolder", row.entry.path)}>
															{t("files.newFolder")}
														</ContextMenuItem>
														{clipboard && (
															<ContextMenuItem onSelect={() => void handlePaste(row.entry.path)}>
																{t("files.paste")}
															</ContextMenuItem>
														)}
													</>
												) : (
													<>
														<ContextMenuItem
															disabled={!files}
															onSelect={() => files?.open({ target: row.entry.path, literal: true })}
														>
															{t("files.open")}
														</ContextMenuItem>
														{history && (
															<ContextMenuItem onSelect={() => history.open(row.entry.path, files?.signal)}>
																{t("files.viewGitHistory")}
															</ContextMenuItem>
														)}
													</>
												)}
												<ContextMenuSeparator />
												<ContextMenuItem
													onSelect={() => {
														const targets = actionTargets(row);
														setClipboard({
															mode: "cut",
															items: targets.map((r) => ({ path: r.entry.path, name: r.entry.name })),
														});
													}}
												>
													{t("files.cut")}
												</ContextMenuItem>
												<ContextMenuItem
													onSelect={() => {
														const targets = actionTargets(row);
														setClipboard({
															mode: "copy",
															items: targets.map((r) => ({ path: r.entry.path, name: r.entry.name })),
														});
													}}
												>
													{t("files.copy")}
												</ContextMenuItem>
												<ContextMenuItem onSelect={() => openRenameModal(row.entry)}>
													{t("files.rename")}
												</ContextMenuItem>
												<ContextMenuItem
													variant="destructive"
													onSelect={() => {
														const targets = actionTargets(row);
														setModal({ kind: "delete", entries: targets.map((r) => r.entry) });
													}}
												>
													{t("files.delete")}
												</ContextMenuItem>
												<ContextMenuSeparator />
												<ContextMenuItem onSelect={() => copyText(row.entry.path)}>
													{t("files.copyAbsolutePath")}
												</ContextMenuItem>
												<ContextMenuItem onSelect={() => copyText(row.ref)}>
													{t("files.copyRelativePath")}
												</ContextMenuItem>
												<ContextMenuSeparator />
												<ContextMenuItem
													onSelect={() => {
														for (const r of actionTargets(row)) addToChat(r);
													}}
												>
													{t("files.addToChat")}
												</ContextMenuItem>
												{terminal && (
													<ContextMenuItem
														onSelect={() =>
															terminal.open(row.entry.isDir ? row.entry.path : parentDir(row.entry.path), files?.signal)
														}
													>
														{t("files.openInTerminal")}
													</ContextMenuItem>
												)}
												{(isLocalDesktop || !row.entry.isDir) && <ContextMenuSeparator />}
												{isLocalDesktop ? (
													<>
														<ContextMenuItem onSelect={() => void openLocalPath(row.entry.path)}>
															{t("files.openInSystem")}
														</ContextMenuItem>
														<ContextMenuItem onSelect={() => void revealLocalPath(row.entry.path)}>
															{t("files.revealInExplorer")}
														</ContextMenuItem>
													</>
												) : (
													!row.entry.isDir && (
														<ContextMenuItem onSelect={() => void handleDownload(row.entry.path)}>
															{t("files.download")}
														</ContextMenuItem>
													)
												)}
											</ContextMenuContent>
										}
									/>
								)}
							</VList>
						)}
					</div>
				</ContextMenuTrigger>
				<ContextMenuContent>
					<ContextMenuItem disabled={!connected} onSelect={() => openCreateModal("newFile", cwd)}>
						{t("files.newFile")}
					</ContextMenuItem>
					<ContextMenuItem disabled={!connected} onSelect={() => openCreateModal("newFolder", cwd)}>
						{t("files.newFolder")}
					</ContextMenuItem>
					{clipboard && (
						<ContextMenuItem disabled={!connected} onSelect={() => void handlePaste(cwd)}>
							{t("files.paste")}
						</ContextMenuItem>
					)}
					{terminal && (
						<ContextMenuItem onSelect={() => terminal.open(cwd, files?.signal)}>
							{t("files.openInTerminal")}
						</ContextMenuItem>
					)}
					{isLocalDesktop && (
						<ContextMenuItem onSelect={() => void revealLocalPath(cwd)}>{t("files.revealInExplorer")}</ContextMenuItem>
					)}
					<ContextMenuSeparator />
					<ContextMenuItem onSelect={refresh}>{t("files.refresh")}</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
			{rootDir?.status === "ready" && rootDir.truncated && (
				<p className="shrink-0 border-t px-3 py-1 text-xs text-muted-foreground">{t("files.dirTruncated")}</p>
			)}
			<Dialog open={!!modal} onOpenChange={(open) => !open && setModal(undefined)}>
				<DialogContent className="sm:max-w-sm">
					<DialogHeader>
						<DialogTitle>
							{modal?.kind === "newFile"
								? t("files.newFile")
								: modal?.kind === "newFolder"
									? t("files.newFolder")
									: modal?.kind === "rename"
										? t("files.rename")
										: modal?.kind === "delete"
											? modal.entries.length > 1
												? t(useTrash ? "files.trashMultiTitle" : "files.deleteMultiTitle", {
														count: modal.entries.length,
													})
												: t(useTrash ? "files.trashConfirmTitle" : "files.deleteConfirmTitle", {
														name: modal.entries[0]?.name ?? "",
													})
											: ""}
						</DialogTitle>
						{modal?.kind === "delete" && (
							<DialogDescription>
								{modal.entries.length > 1
									? t(useTrash ? "files.trashMultiDesc" : "files.deleteMultiDesc", {
											count: modal.entries.length,
										})
									: t(useTrash ? "files.trashConfirmDesc" : "files.deleteConfirmDesc", {
											name: modal.entries[0]?.name ?? "",
										})}
							</DialogDescription>
						)}
					</DialogHeader>
					{modal && modal.kind !== "delete" && (
						<Input
							ref={modalInputRef}
							autoFocus
							value={modalName}
							onChange={(e) => setModalName(e.target.value)}
							placeholder={t("files.namePlaceholder")}
							aria-invalid={!!nameError}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									void submitModal();
								}
							}}
						/>
					)}
					{nameError && <p className="-mt-2 text-xs text-destructive">{nameError}</p>}
					<DialogFooter>
						<Button variant="outline" onClick={() => setModal(undefined)} disabled={busy}>
							{t("common.cancel")}
						</Button>
						<Button
							variant={modal?.kind === "delete" ? "destructive" : "default"}
							onClick={() => void submitModal()}
							disabled={!connected || busy || (modal?.kind !== "delete" && (!modalName.trim() || !!nameError))}
						>
							{modal?.kind === "delete"
								? t(useTrash ? "files.confirmTrash" : "files.confirmDelete")
								: modal?.kind === "rename"
									? t("files.rename")
									: t("files.create")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			{canGlobalSearch && files && (
				<GlobalSearch
					files={files}
					open={searchTarget === files}
					onOpenChange={(open) => setSearchTarget(open ? files : undefined)}
				/>
			)}
		</div>
	);
}

function TreeRow({
	row,
	active,
	selected,
	focused,
	dropTarget,
	onDragOverDir,
	onDragLeaveDir,
	onDropDir,
	onActivate,
	menu,
}: {
	row: Row;
	active: boolean;
	selected: boolean;
	focused: boolean;
	dropTarget: boolean;
	onDragOverDir: (e: React.DragEvent) => void;
	onDragLeaveDir: () => void;
	onDropDir: (e: React.DragEvent) => void;
	onActivate: (e: React.MouseEvent) => void;
	menu: ReactNode;
}) {
	const { t } = useTranslation();
	const { entry, depth, expanded, dir } = row;
	const DirIcon = expanded ? FolderOpen : Folder;
	return (
		<>
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<button
						type="button"
						role="treeitem"
						aria-expanded={entry.isDir ? expanded : undefined}
						aria-selected={active || selected || focused}
						title={row.ref}
						draggable
						onDragStart={(e) =>
							setDraggedPath(e.dataTransfer, { path: entry.path, ref: row.ref, name: entry.name, isDir: entry.isDir })
						}
						onDragOver={onDragOverDir}
						onDragLeave={onDragLeaveDir}
						onDrop={onDropDir}
						onClick={onActivate}
						className={cn(
							"flex h-6 w-full items-center gap-1 pr-2 text-left hover:bg-muted focus-visible:bg-muted focus-visible:outline-none data-[state=open]:bg-muted",
							active && "bg-accent font-medium text-accent-foreground",
							selected && !active && "bg-primary/15 text-foreground",
							focused && !active && !selected && "bg-muted/80",
							dropTarget && "ring-1 ring-primary ring-inset bg-primary/10",
						)}
						style={{ paddingLeft: `${0.5 + depth * 0.875}rem` }}
					>
						<ChevronRight
							className={cn(
								"size-3.5 shrink-0 text-muted-foreground transition-transform",
								!entry.isDir && "invisible",
								expanded && "rotate-90",
							)}
						/>
						{entry.isDir ? (
							<DirIcon className="size-4 shrink-0 text-muted-foreground" />
						) : (
							<FileIcon name={entry.name} className="size-4 shrink-0" />
						)}
						<span className={cn("min-w-0 truncate", entry.ignored && "text-muted-foreground")}>{entry.name}</span>
						{entry.isSymlink && (
							<Link2 className="size-3 shrink-0 text-muted-foreground" aria-label={t("files.symlink")} />
						)}
						{expanded && dir?.status === "loading" && !dir.entries && (
							<span className="ml-auto shrink-0 text-xs text-muted-foreground">{t("common.loading")}</span>
						)}
					</button>
				</ContextMenuTrigger>
				{menu}
			</ContextMenu>
			{expanded && dir?.status === "error" && (
				<p
					className="truncate py-0.5 pr-2 text-xs text-destructive"
					style={{ paddingLeft: `${2.25 + (depth + 1) * 0.875}rem` }}
					title={dir.message}
				>
					{dir.message}
				</p>
			)}
			{expanded && dir?.status === "ready" && dir.truncated && (
				<p
					className="py-0.5 pr-2 text-xs text-muted-foreground"
					style={{ paddingLeft: `${2.25 + (depth + 1) * 0.875}rem` }}
				>
					{t("files.dirTruncated")}
				</p>
			)}
		</>
	);
}

/** Client-generated id that makes a retried file operation run once (see fs.manage in the protocol). */
function operationId(): string {
	return crypto.randomUUID();
}
