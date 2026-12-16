import { AgentClientError, type FileContent } from "@argonium/shared";
import { Text } from "@codemirror/state";
import type { TFunction } from "i18next";
import {
	ArrowLeft,
	Copy,
	FileText,
	FolderTree,
	Maximize2,
	MessageSquarePlus,
	Minimize2,
	RotateCw,
	Save,
	Search,
	Undo2,
	WrapText,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { CodeEditor, type CodeEditorHandle } from "@/components/CodeEditor";
import { ConflictDiff } from "@/components/ConflictDiff";
import { DiffStat, DiffView } from "@/components/DiffView";
import { FileIcon } from "@/components/FileIcon";
import { FilePathMenuItems } from "@/components/FileLink";
import { FileTree } from "@/components/FileTree";
import { ImageContextMenu } from "@/components/Images";
import { Markdown } from "@/components/Markdown";
import { ReviewCommentsTray } from "@/components/ReviewComments";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { editorInMain } from "@/gui/adapters/file-navigation";
import { createEditorState } from "@/lib/code-editor";
import { detectEol, normalizeEol } from "@/lib/editor-text";
import { setDraggedPath } from "@/lib/file-drag";
import { formatBytes, isMarkdownPath, resolveFileLinkPaths } from "@/lib/file-links";
import { coalescer, watchFileTree } from "@/lib/file-tree-refresh";
import { basename, displayPath } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import type { MainPaneProps } from "@/slots/registry";
import { getClient, useApp } from "@/stores/app";
import {
	agentRunningIn,
	type Baseline,
	createDraft,
	type Draft,
	discardDraft,
	draftKey,
	draftPrefix,
	getDraft,
	getEditorState,
	patchDraft,
	replaceDoc,
	type SaveResult,
	saveDraft,
	useEditorDrafts,
} from "@/stores/editor-drafts";
import {
	fileWorkspace,
	type OpenFile,
	toggleWordWrap,
	useFileWordWrap,
	useFileWorkspace,
} from "@/stores/file-workspace";
import { useSidePanel } from "@/stores/side-panel";

type Load = { status: "loading" } | { status: "ready"; content: FileContent } | { status: "error"; message: string };
type Reload = { key: string; doc: Text; draft: Draft };

function saveError(t: TFunction, result: Extract<SaveResult, { ok: false }>): string {
	if (result.reason === "offline") return t("editor.saveOffline");
	if (result.reason === "conflict") return t("editor.conflictNotSaved");
	if (result.reason === "deleted") return t("editor.deletedTitle");
	return t("editor.saveFailed", { error: result.message || t("chat.requestFailed") });
}

async function saveWithFeedback(t: TFunction, key: string, options: { force?: boolean; file?: string } = {}) {
	const { connection, environment } = useApp.getState();
	const result = await saveDraft(key, { force: options.force });
	if (!result.ok && result.reason !== "stale" && getDraft(key)) {
		// A dropped socket rejects pending writes *and* changes connection before this continuation runs.
		const current = useApp.getState();
		if (
			environment?.id === current.environment?.id &&
			(connection === current.connection || result.reason === "offline")
		)
			toast.error(saveError(t, result), { description: options.file });
	}
	return result;
}

/** Reopening the same path reuses the tab key but changes its nonce; a rename changes the key. */
function stillOpen(cwd: string, key: string, nonce: number) {
	return fileWorkspace(useFileWorkspace.getState(), cwd).files.some((tab) => tab.key === key && tab.nonce === nonce);
}

/**
 * The files tab of the side panel (decisions D22, D26): the cwd's file tree and the files opened from
 * it or from the conversation, switched with a second row of tabs. Text files open in an editor
 * (decisions D42) whose unsaved buffers outlive the tabs' views.
 */
export function FilesTab({ cwd }: { cwd: string }) {
	const id = useApp((s) => s.activeSessionId);
	const editorExpanded = useSidePanel((s) => editorInMain(s, cwd, id));
	if (editorExpanded) {
		return <FileTree cwd={cwd} />;
	}
	return <FileWorkspace cwd={cwd} />;
}

export function FileEditorMainView(main: MainPaneProps) {
	return <FileWorkspace cwd={main.session.cwd} main={main} />;
}

function FileWorkspace({ cwd, main }: { cwd: string; main?: MainPaneProps }) {
	const session = main?.session;
	const expanded = !!main;
	const { t } = useTranslation();
	const connected = useApp((s) => s.connection?.status === "connected");
	const files = useFileWorkspace((s) => fileWorkspace(s, cwd).files);
	const active = useFileWorkspace((s) => fileWorkspace(s, cwd).active);
	const setActiveFile = useFileWorkspace((s) => s.setActiveFile);
	const closeFile = useFileWorkspace((s) => s.closeFile);
	const reorderFile = useFileWorkspace((s) => s.reorderFile);
	// The comment tray lives in the side panel; while the editor is in the main area with the panel hidden it
	// is shown here instead, so comments can still be sent.
	const panelOpen = useSidePanel((s) => s.open);
	const hasSidePanel = useSlot("sidePanel.tab").length > 0;
	const panelVisible = panelOpen && hasSidePanel;
	const file = files.find((x) => x.key === active) ?? (expanded ? files[0] : undefined);
	// Paths of this cwd's buffers with unsaved edits, as one string so the tab row re-renders only when it changes.
	const prefix = draftPrefix(cwd);
	const dirtyPaths = useEditorDrafts((s) => {
		return Object.entries(s.drafts)
			.filter(([key, draft]) => key.startsWith(prefix) && draft.dirty)
			.map(([, draft]) => draft.path)
			.join("\0");
	});
	const dirty = useMemo(() => new Set(dirtyPaths ? dirtyPaths.split("\0") : []), [dirtyPaths]);
	// Dirty tabs waiting for "save / discard / cancel", one dialog at a time (Close All can queue several).
	const [closingQueue, setClosingQueue] = useState<OpenFile[]>([]);
	const closing = closingQueue[0];
	const nextClosing = () => setClosingQueue((queue) => queue.slice(1));
	const cancelClosing = () => setClosingQueue([]);
	const [closingBusy, setClosingBusy] = useState(false);
	const [draggingKey, setDraggingKey] = useState<string>();
	const [dragOverKey, setDragOverKey] = useState<string>();

	const requestClose = (targets: OpenFile[]) => {
		const closingKeys = new Set(targets.map((x) => x.key));
		const remaining = files.filter((f) => !closingKeys.has(f.key));
		const asked = new Set<string>();
		const ask: OpenFile[] = [];
		for (const x of targets) {
			// A dirty file still open in a tab that stays needs no prompt: its buffer lives on there.
			const resolved = x.resolved;
			if (resolved && dirty.has(resolved) && !remaining.some((f) => f.resolved === resolved)) {
				if (!asked.has(resolved)) {
					asked.add(resolved);
					ask.push(x);
					continue;
				}
			}
			closeFile(cwd, x.key);
		}
		if (ask.length) setClosingQueue((queue) => [...queue, ...ask.filter((x) => !queue.some((q) => q.key === x.key))]);
	};

	const closeWith = async (action: "save" | "discard") => {
		if (!closing?.resolved) return;
		if (!stillOpen(cwd, closing.key, closing.nonce)) return cancelClosing();
		const key = prefix + closing.resolved;
		if (action === "save") {
			setClosingBusy(true);
			const { connection } = useApp.getState();
			const result = await saveWithFeedback(t, key);
			setClosingBusy(false);
			if (connection !== useApp.getState().connection || !stillOpen(cwd, closing.key, closing.nonce))
				return cancelClosing();
			if (!result.ok) {
				cancelClosing();
				setActiveFile(cwd, closing.key);
				return;
			}
			if (getDraft(key)?.dirty) return cancelClosing();
		} else discardDraft(key);
		closeFile(cwd, closing.key);
		nextClosing();
	};

	const saveAll = () => {
		for (const path of dirty) {
			const key = prefix + path;
			if (getDraft(key)?.saving) continue;
			void saveWithFeedback(t, key, { file: basename(path) });
		}
	};

	const hasApproval = (session?.pendingInteractions.length ?? 0) > 0;
	const isRunning = session?.status === "running";

	return (
		<>
			<div className="flex h-9 shrink-0 items-stretch border-b">
				<div className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]" role="tablist">
					{expanded ? (
						<button
							type="button"
							title={hasApproval ? t("editor.pendingApproval") : t("editor.backToChat")}
							onClick={main.back}
							className="flex shrink-0 items-center gap-1.5 border-r px-3 text-xs font-medium text-muted-foreground hover:bg-muted/50 hover:text-foreground"
						>
							<ArrowLeft className="size-3.5" />
							<span>{t("editor.backToChat")}</span>
							{hasApproval ? (
								<span className="size-2 rounded-full bg-amber-500" />
							) : isRunning ? (
								<span className="size-2 animate-pulse rounded-full bg-primary" />
							) : null}
						</button>
					) : (
						<button
							type="button"
							role="tab"
							aria-selected={!file}
							aria-label={t("files.tree")}
							title={t("files.tree")}
							onClick={() => setActiveFile(cwd, undefined)}
							className={cn(
								"flex shrink-0 items-center border-r px-3 text-muted-foreground hover:text-foreground",
								!file && "bg-muted/60 text-foreground",
							)}
						>
							<FolderTree className="size-4" />
						</button>
					)}
					{files.map((x) => {
						const selected = x.key === file?.key;
						const name = basename(x.target);
						const unsaved = !!x.resolved && dirty.has(x.resolved);
						const { absolutePath, relativePath, fileName } = resolveFileLinkPaths(x.resolved ?? x.target, x.cwd ?? cwd);
						return (
							<ContextMenu key={x.key}>
								<ContextMenuTrigger asChild>
									{/* biome-ignore lint/a11y/noStaticElementInteractions: draggable tab wrapper for reordering and composer drop */}
									<div
										draggable
										onDragStart={(e) => {
											setDraggingKey(x.key);
											setDraggedPath(e.dataTransfer, {
												path: absolutePath,
												ref: relativePath,
												name: fileName,
												isDir: false,
											});
											e.dataTransfer.effectAllowed = "copyMove";
										}}
										onDragOver={(e) => {
											if (!draggingKey || draggingKey === x.key) return;
											e.preventDefault();
											e.dataTransfer.dropEffect = "move";
											if (dragOverKey !== x.key) setDragOverKey(x.key);
										}}
										onDragLeave={(e) => {
											if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
											if (dragOverKey === x.key) setDragOverKey(undefined);
										}}
										onDrop={(e) => {
											if (!draggingKey || draggingKey === x.key) return;
											e.preventDefault();
											reorderFile(cwd, draggingKey, x.key);
											setDraggingKey(undefined);
											setDragOverKey(undefined);
										}}
										onDragEnd={() => {
											setDraggingKey(undefined);
											setDragOverKey(undefined);
										}}
										className={cn(
											"group flex max-w-48 shrink-0 items-center border-r text-sm text-muted-foreground hover:text-foreground",
											selected && "bg-muted/60 text-foreground",
											draggingKey === x.key && "opacity-50",
											dragOverKey === x.key && "ring-1 ring-inset ring-primary/60",
										)}
									>
										<button
											type="button"
											role="tab"
											aria-selected={selected}
											title={x.target}
											onClick={() => setActiveFile(cwd, x.key)}
											onAuxClick={(e) => {
												if (e.button === 1) requestClose([x]);
											}}
											className="flex h-full min-w-0 items-center gap-1.5 pr-1 pl-2.5"
										>
											<FileIcon name={name} className="size-3.5 shrink-0" />
											<span className="truncate">{name}</span>
										</button>
										<button
											type="button"
											aria-label={t("files.closeTab", { file: name })}
											title={unsaved ? t("editor.unsaved") : t("files.close")}
											onClick={() => requestClose([x])}
											className={cn(
												"group/close relative mr-1 rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100",
												(selected || unsaved) && "opacity-100",
											)}
										>
											{unsaved && (
												<span className="absolute inset-0 m-auto size-2 rounded-full bg-foreground/70 group-hover/close:hidden" />
											)}
											<X className={cn("size-3.5", unsaved && "invisible group-hover/close:visible")} />
										</button>
									</div>
								</ContextMenuTrigger>
								<ContextMenuContent>
									<ContextMenuItem onSelect={() => requestClose([x])}>{t("files.close")}</ContextMenuItem>
									<ContextMenuItem
										disabled={files.length <= 1}
										onSelect={() => requestClose(files.filter((other) => other.key !== x.key))}
									>
										{t("files.closeOthers")}
									</ContextMenuItem>
									<ContextMenuItem
										disabled={files.at(-1)?.key === x.key}
										onSelect={() => {
											const idx = files.findIndex((f) => f.key === x.key);
											if (idx >= 0) requestClose(files.slice(idx + 1));
										}}
									>
										{t("files.closeRight")}
									</ContextMenuItem>
									<ContextMenuItem
										onSelect={() => {
											for (const f of files) {
												if (!f.resolved || !dirty.has(f.resolved)) closeFile(cwd, f.key);
											}
										}}
									>
										{t("files.closeSaved")}
									</ContextMenuItem>
									<ContextMenuItem onSelect={() => requestClose(files)}>{t("files.closeAll")}</ContextMenuItem>
									<FilePathMenuItems target={x.resolved ?? x.target} cwd={x.cwd ?? cwd} />
								</ContextMenuContent>
							</ContextMenu>
						);
					})}
				</div>
				{dirty.size > 1 && (
					<div className="flex shrink-0 items-center border-l px-1.5">
						<Button
							variant="ghost"
							size="xs"
							className="h-6 gap-1 px-2 text-xs"
							disabled={!connected}
							onClick={saveAll}
						>
							<Save className="size-3.5" />
							{t("files.saveAll")}
						</Button>
					</div>
				)}
				{expanded && (
					<div className="flex shrink-0 items-center border-l px-1.5">
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("editor.collapseToPanel")}
							title={t("editor.collapseToPanel")}
							onClick={main.restore}
						>
							<Minimize2 />
						</Button>
					</div>
				)}
			</div>
			{!expanded && (
				<div className={cn("flex min-h-0 flex-1 flex-col", file && "hidden")}>
					<FileTree cwd={cwd} visible={!file} />
				</div>
			)}
			{file && <FilePanelContent key={file.key} file={file} sessionCwd={cwd} expanded={expanded} />}
			{expanded && !panelVisible && <ReviewCommentsTray cwd={cwd} />}
			<Dialog open={!!closing} onOpenChange={(open) => !open && !closingBusy && cancelClosing()}>
				<DialogContent showCloseButton={false}>
					<DialogHeader>
						<DialogTitle>{t("editor.closeDirtyTitle", { file: closing ? basename(closing.target) : "" })}</DialogTitle>
						<DialogDescription>{t("editor.closeDirtyDesc")}</DialogDescription>
					</DialogHeader>
					<DialogFooter>
						<Button variant="outline" onClick={cancelClosing} disabled={closingBusy}>
							{t("common.cancel")}
						</Button>
						<Button variant="outline" onClick={() => void closeWith("discard")} disabled={closingBusy}>
							{t("editor.dontSave")}
						</Button>
						<Button onClick={() => void closeWith("save")} disabled={closingBusy || !connected}>
							{t("editor.save")}
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
	);
}

/**
 * Bring the file's buffer in line with what fs.readFile just read. A clean buffer follows the disk; a buffer
 * with unsaved edits is never touched, and a change on disk under it becomes a conflict.
 */
function syncDraft(key: string, content: FileContent, options: { writable: boolean; wrap: boolean; reload: boolean }) {
	const raw = content.text ?? "";
	const text = normalizeEol(raw);
	const base: Baseline = { size: content.size, modifiedAt: content.modifiedAt, hash: content.hash };
	const readOnly = !options.writable || !!content.truncated;
	const draft = getDraft(key);
	if (!draft) {
		const state = createEditorState(text, { wrap: options.wrap, readOnly, commands: {} });
		createDraft(key, { path: content.path, base, baseDoc: state.doc, eol: detectEol(raw), readOnly }, state);
		return;
	}
	// Unsaved edits are never replaced from disk, even when the file grew past the size the editor can save
	// over (truncated): the draft stays writable and the change becomes a conflict, which can be overwritten.
	const keepEdits = draft.dirty && !options.reload;
	if (draft.readOnly !== readOnly && !(readOnly && keepEdits)) patchDraft(key, { readOnly });
	const sameAsBase = base.hash && draft.base.hash ? base.hash === draft.base.hash : text === draft.baseDoc.toString();
	if (sameAsBase && !options.reload) {
		// The disk is back to what the buffer started from: nothing to resolve, a save would go through.
		patchDraft(key, { base, deleted: false, conflict: undefined });
		return;
	}
	if (!keepEdits) {
		// The new baseline first, so the replacement below leaves the buffer clean.
		patchDraft(key, {
			base,
			baseDoc: Text.of(text.split("\n")),
			eol: detectEol(raw),
			conflict: undefined,
			deleted: false,
		});
		replaceDoc(key, text);
		return;
	}
	// A truncated disk copy is not worth comparing: the banner then offers reload and overwrite only.
	patchDraft(key, { conflict: content.truncated ? {} : { text, base }, deleted: false });
}

function FilePanelContent({
	file,
	sessionCwd,
	expanded = false,
}: {
	file: OpenFile;
	sessionCwd: string;
	expanded?: boolean;
}) {
	const { t } = useTranslation();
	const homeDir = useApp((s) => s.environment?.homeDir);
	const sessionId = useApp((s) => s.activeSessionId);
	const [load, setLoad] = useState<Load>({ status: "loading" });
	const tab = file.view === "changes" && file.diffs?.length ? "changes" : "file";
	const setTab = (view: "file" | "changes") => useFileWorkspace.getState().setFileView(sessionCwd, file.key, { view });
	const setPreview = (preview: boolean) => useFileWorkspace.getState().setFileView(sessionCwd, file.key, { preview });
	const [compareNonce, setCompareNonce] = useState<number>();
	const comparing = compareNonce === file.nonce;
	const wordWrap = useFileWordWrap();
	const setResolved = useFileWorkspace((s) => s.setResolved);
	const closeFile = useFileWorkspace((s) => s.closeFile);
	const connection = useApp((s) => s.connection);
	const connected = connection?.status === "connected";
	const request = useRef(0);
	// Size and mtime of the content on screen: polling then costs a stat instead of a full read.
	const known = useRef<{ size: number; modifiedAt: number }>(undefined);
	// A poll must not supersede a deliberate reload. Permission to discard edits stays local to that read.
	const reloadRequest = useRef<{ id: number; refresh: boolean }>(undefined);
	const resolvedRef = useRef(file.resolved);
	resolvedRef.current = file.resolved;
	const editor = useRef<CodeEditorHandle>(null);
	const wrapRef = useRef(wordWrap);
	wrapRef.current = wordWrap;

	const fetchFile = useCallback(
		async function read(reload?: Reload): Promise<void> {
			if (connection?.status !== "connected" || connection !== useApp.getState().connection) return;
			if (reloadRequest.current?.id === request.current) {
				if (!reload) reloadRequest.current.refresh = true;
				return;
			}
			const id = ++request.current;
			if (reload) reloadRequest.current = { id, refresh: false };
			const currentRequest = () =>
				id === request.current &&
				connection === useApp.getState().connection &&
				// Typing changes the immutable document; a concurrent save changes the draft even without typing.
				(!reload || (getEditorState(reload.key)?.doc === reload.doc && getDraft(reload.key) === reload.draft)) &&
				stillOpen(sessionCwd, file.key, file.nonce);
			setLoad((current) => (current.status === "ready" ? current : { status: "loading" }));
			try {
				const content = await getClient().request("fs.readFile", {
					target: file.target,
					cwd: file.cwd,
					...(file.literal ? { literal: true } : {}),
					...(!reload && known.current ? { ifChanged: known.current } : {}),
				});
				if (!currentRequest()) return;
				if (reload && reload.key !== draftKey(sessionCwd, content.path)) return;
				known.current = { size: content.size, modifiedAt: content.modifiedAt };
				resolvedRef.current = content.path;
				setResolved(sessionCwd, file.key, content.path);
				if ("unchanged" in content) return;
				if (content.kind === "text" && content.text !== undefined) {
					syncDraft(draftKey(sessionCwd, content.path), content, {
						writable: useApp.getState().hasCapability("fs.write"),
						wrap: wrapRef.current,
						reload: !!reload,
					});
				}
				// Older backends always send the content: keep the state object when nothing changed.
				setLoad((current) =>
					current.status === "ready" &&
					Object.entries(content).every(([key, value]) =>
						key === "image"
							? current.content.image?.data === content.image?.data &&
								current.content.image?.mimeType === content.image?.mimeType
							: current.content[key as keyof FileContent] === value,
					) &&
					Object.keys(current.content).length === Object.keys(content).length
						? current
						: { status: "ready", content },
				);
			} catch (error) {
				if (!currentRequest()) return;
				known.current = undefined;
				const notFound = error instanceof AgentClientError && error.code === "not_found";
				// Unsaved edits of a file deleted on disk stay on screen, with a banner offering to recreate it.
				const resolvedPath = resolvedRef.current;
				if (notFound && resolvedPath) {
					const key = draftKey(sessionCwd, resolvedPath);
					const existing = getDraft(key);
					if (existing?.dirty) {
						patchDraft(key, { deleted: true, conflict: undefined });
						const content: FileContent = {
							path: resolvedPath,
							kind: "text",
							text: getEditorState(key)?.doc.toString() ?? "",
							...existing.base,
						};
						setLoad((current) => (current.status === "ready" ? current : { status: "ready", content }));
						return;
					}
				}
				setLoad({
					status: "error",
					message: notFound
						? t("files.notFound")
						: t("files.error", { error: error instanceof Error ? error.message : String(error) }),
				});
			} finally {
				if (reloadRequest.current?.id === id) {
					const { refresh } = reloadRequest.current;
					reloadRequest.current = undefined;
					if (refresh && request.current === id && stillOpen(sessionCwd, file.key, file.nonce)) void read();
				}
			}
		},
		[connection, file.target, file.cwd, file.literal, file.key, file.nonce, sessionCwd, setResolved, t],
	);

	useEffect(() => {
		if (!connected) return;
		// One read at a time; a refresh that lands mid-request reruns once afterwards.
		const reader = coalescer(fetchFile);
		reader.run(undefined);
		const stop = watchFileTree(
			getClient(),
			sessionCwd,
			(id) => useApp.getState().sessionStates[id]?.cwd,
			() => reader.run(undefined),
		);
		return () => {
			stop();
			reader.reset();
			request.current++;
			reloadRequest.current = undefined;
		};
	}, [connected, sessionCwd, fetchFile]);

	const content = load.status === "ready" ? load.content : undefined;
	// Only the backend interprets anchors. A line target needs source, not the rendered Markdown.
	const preview = file.preview ?? content?.line === undefined;
	const path = content?.path ?? file.target;
	const diffs = file.diffs?.length ? file.diffs : undefined;
	const markdown = content?.kind === "text" && isMarkdownPath(content.path);
	const hasText = tab === "file" && content?.kind === "text" && content.text !== undefined;
	const key = hasText ? draftKey(sessionCwd, content.path) : undefined;
	const draft = useEditorDrafts((s) => (key ? s.drafts[key] : undefined));
	const isCodeView = hasText && !!draft && !(markdown && preview);
	const writable = !!draft && !draft.readOnly;

	const phrases = useMemo(
		() => ({
			Find: t("editor.cm.find"),
			Replace: t("editor.cm.replace"),
			next: t("editor.cm.next"),
			previous: t("editor.cm.previous"),
			all: t("editor.cm.all"),
			"match case": t("editor.cm.matchCase"),
			regexp: t("editor.cm.regexp"),
			"by word": t("editor.cm.byWord"),
			replace: t("editor.cm.replaceOne"),
			"replace all": t("editor.cm.replaceAll"),
			close: t("editor.cm.close"),
			"Go to line": t("editor.cm.goToLine"),
			go: t("editor.cm.go"),
			"Folded lines": t("editor.cm.foldedLines"),
			"Unfolded lines": t("editor.cm.unfoldedLines"),
			"folded code": t("editor.cm.foldedCode"),
			unfold: t("editor.cm.unfold"),
			"Fold line": t("editor.cm.foldLine"),
			"Unfold line": t("editor.cm.unfoldLine"),
		}),
		[t],
	);

	const refetch = useCallback(() => {
		known.current = undefined;
		void fetchFile();
	}, [fetchFile]);

	// If a save from the close-tab dialog hit a conflict while this tab was active, fetch the disk copy for Compare.
	const missingConflictText = Boolean(draft?.conflict && draft.conflict.text === undefined && !draft.saving);
	useEffect(() => {
		if (connected && missingConflictText) refetch();
	}, [connected, missingConflictText, refetch]);

	const save = async (force = false) => {
		if (!key) return;
		const current = getDraft(key);
		if (!current || current.readOnly || current.saving) return;
		if (!force && !current.dirty && !current.deleted) return;
		if (!force && agentRunningIn(sessionCwd)) toast.warning(t("editor.agentRunning"));
		const result = await saveWithFeedback(t, key, { force });
		if (connection !== useApp.getState().connection || !stillOpen(sessionCwd, file.key, file.nonce)) return;
		if (result.ok) {
			known.current = { size: result.base.size, modifiedAt: result.base.modifiedAt };
			setCompareNonce(undefined);
		}
	};

	const reloadFromDisk = () => {
		if (!connected || !key) return;
		const doc = getEditorState(key)?.doc;
		const draft = getDraft(key);
		if (!doc || !draft || draft.saving) return;
		setCompareNonce(undefined);
		void fetchFile({ key, doc, draft });
	};

	const revert = () => {
		if (!key) return;
		const current = getDraft(key);
		if (!current) return;
		if (current.conflict) {
			reloadFromDisk();
			return;
		}
		replaceDoc(key, current.baseDoc.toString());
		editor.current?.focus();
	};

	const discardDeleted = () => {
		if (!key) return;
		discardDraft(key);
		closeFile(sessionCwd, file.key);
	};

	const currentText = () => (key ? getEditorState(key)?.doc.toString() : undefined) ?? content?.text;

	const copyContent = () => {
		const text = currentText();
		if (text === undefined) return;
		navigator.clipboard.writeText(text).then(
			() => toast(t("files.contentCopied")),
			() => toast.error(t("chat.copyFailed")),
		);
	};

	const readOnlyReason =
		draft?.readOnly && hasText
			? content?.truncated
				? t("files.truncated", { size: formatBytes(content.size) })
				: t("editor.readOnlyBackend")
			: undefined;

	return (
		<>
			<div className="flex h-9 shrink-0 items-center gap-1 border-b pr-1.5 pl-3">
				<FileText className="mr-1 size-4 shrink-0 text-muted-foreground" />
				<div className="flex min-w-0 flex-1 items-baseline gap-2" title={path}>
					<span className="shrink-0 truncate text-sm font-medium">{basename(path)}</span>
					<span className="min-w-0 truncate font-mono text-xs text-muted-foreground">{displayPath(path, homeDir)}</span>
				</div>
				{hasText && writable && draft.dirty && !draft.deleted && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("editor.revert")}
						title={t("editor.revert")}
						disabled={!!draft.conflict && (!connected || draft.saving)}
						onClick={revert}
					>
						<Undo2 />
					</Button>
				)}
				{hasText && writable && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("editor.save")}
						title={`${t("editor.save")} (${navigator.platform.startsWith("Mac") ? "⌘S" : "Ctrl+S"})`}
						disabled={!connected || !draft.dirty || draft.saving}
						className={cn(draft.dirty && "text-foreground")}
						onClick={() => void save()}
					>
						<Save />
					</Button>
				)}
				{isCodeView && (
					<>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("review.commentLines")}
							title={t("review.commentLines")}
							onClick={() => editor.current?.commentSelection()}
						>
							<MessageSquarePlus />
						</Button>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("files.find")}
							title={t("files.find")}
							onClick={() => editor.current?.openSearch()}
						>
							<Search />
						</Button>
						<Button
							variant="ghost"
							size="icon-xs"
							aria-label={t("files.wordWrap")}
							title={t("files.wordWrap")}
							aria-pressed={wordWrap}
							className={cn(wordWrap && "bg-muted text-foreground")}
							onClick={toggleWordWrap}
						>
							<WrapText />
						</Button>
					</>
				)}
				{hasText && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("files.copyContent")}
						title={t("files.copyContent")}
						onClick={copyContent}
					>
						<Copy />
					</Button>
				)}
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("files.refresh")}
					title={t("files.refresh")}
					disabled={!connected}
					onClick={() => void fetchFile()}
				>
					<RotateCw />
				</Button>
				{!expanded && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("editor.expandToMain")}
						title={t("editor.expandToMain")}
						data-expand-main
						onClick={() => sessionId && useSidePanel.getState().expandTab(sessionId, "files")}
					>
						<Maximize2 />
					</Button>
				)}
			</div>
			{(diffs || markdown || readOnlyReason) && (
				<div className="flex shrink-0 items-center gap-1 border-b px-2 py-1 text-xs">
					{diffs && (
						<>
							<TabButton active={tab === "file"} onClick={() => setTab("file")}>
								{t("files.file")}
							</TabButton>
							<TabButton active={tab === "changes"} onClick={() => setTab("changes")}>
								{t("files.changes")}
								<DiffStat diffs={diffs} />
							</TabButton>
						</>
					)}
					<div className="flex-1" />
					{readOnlyReason && tab === "file" && (
						<span className="truncate px-1 text-muted-foreground" title={readOnlyReason}>
							{readOnlyReason}
						</span>
					)}
					{markdown && tab === "file" && (
						<>
							<TabButton active={preview} onClick={() => setPreview(true)}>
								{t("files.preview")}
							</TabButton>
							<TabButton active={!preview} onClick={() => setPreview(false)}>
								{t("files.source")}
							</TabButton>
						</>
					)}
				</div>
			)}
			{hasText && draft?.conflict && !draft.readOnly && (
				<Banner tone="warning" title={t("editor.conflictTitle")} description={t("editor.conflictDesc")}>
					<Button size="xs" variant="outline" onClick={reloadFromDisk} disabled={!connected || draft.saving}>
						{t("editor.reload")}
					</Button>
					{draft.conflict.text !== undefined && (
						<Button size="xs" variant="outline" onClick={() => setCompareNonce(comparing ? undefined : file.nonce)}>
							{comparing ? t("editor.hideCompare") : t("editor.compare")}
						</Button>
					)}
					<Button size="xs" variant="destructive" onClick={() => void save(true)} disabled={!connected || draft.saving}>
						{t("editor.overwrite")}
					</Button>
				</Banner>
			)}
			{hasText && draft?.deleted && !draft.readOnly && (
				<Banner tone="warning" title={t("editor.deletedTitle")} description={t("editor.deletedDesc")}>
					<Button size="xs" variant="outline" onClick={discardDeleted}>
						{t("editor.discard")}
					</Button>
					<Button size="xs" onClick={() => void save(true)} disabled={!connected || draft.saving}>
						{t("editor.recreate")}
					</Button>
				</Banner>
			)}
			<div className="flex min-h-0 flex-1 flex-col">
				{tab === "changes" && diffs ? (
					<div className="space-y-3 overflow-auto p-3">
						{diffs.map((diff, i) => (
							// biome-ignore lint/suspicious/noArrayIndexKey: a patch may name the same path twice
							<div key={i} className="space-y-1">
								{diffs.length > 1 && (
									<div className="truncate font-mono text-xs text-muted-foreground">{diff.path}</div>
								)}
								<DiffView
									diff={diff.diff}
									review={{
										cwd: sessionCwd,
										path: diffs.length === 1 ? path : diff.path,
										// By the diff's own path, not its index: a new tool edit can shift the list.
										diffKey: `file:${sessionCwd}\0${path}\0${diff.path}`,
										label: t("review.agentEdit"),
									}}
								/>
							</div>
						))}
					</div>
				) : load.status === "loading" ? (
					<Message>{t("common.loading")}</Message>
				) : load.status === "error" ? (
					<Message tone="error">{load.message}</Message>
				) : content?.kind === "image" ? (
					content.image ? (
						<div className="flex flex-1 items-center justify-center overflow-auto bg-muted/30 p-4">
							<ImageContextMenu
								src={`data:${content.image.mimeType};base64,${content.image.data}`}
								filename={basename(content.path)}
							>
								<img
									alt={basename(content.path)}
									src={`data:${content.image.mimeType};base64,${content.image.data}`}
									className="max-w-full object-contain"
								/>
							</ImageContextMenu>
						</div>
					) : (
						<Message>{t("files.imageTooLarge", { size: formatBytes(content.size) })}</Message>
					)
				) : hasText && key && draft ? (
					comparing && draft.conflict?.text !== undefined ? (
						<ConflictDiff
							path={content.path}
							disk={draft.conflict.text}
							draft={currentText() ?? ""}
							diskLabel={t("editor.compareDisk")}
							draftLabel={t("editor.compareDraft")}
						/>
					) : markdown && preview ? (
						// biome-ignore lint/a11y/noStaticElementInteractions: scoped Ctrl/Cmd+A selection inside preview
						<div
							tabIndex={-1}
							className="overflow-auto px-5 py-4 outline-none"
							onKeyDown={(e) => {
								if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "a") {
									e.preventDefault();
									e.stopPropagation();
									const selection = window.getSelection();
									if (selection) {
										const range = document.createRange();
										range.selectNodeContents(e.currentTarget);
										selection.removeAllRanges();
										selection.addRange(range);
									}
								}
							}}
						>
							{/* The preview shows the buffer, unsaved edits included. */}
							<Markdown text={currentText() ?? ""} cwd={parentOf(content.path)} />
						</div>
					) : (
						<CodeEditor
							ref={editor}
							draftKey={key}
							path={content.path}
							readOnly={draft.readOnly}
							wordWrap={wordWrap}
							phrases={phrases}
							target={
								file.commentId
									? { commentId: file.commentId, nonce: file.nonce }
									: content.line !== undefined
										? { first: content.line, last: content.endLine ?? content.line, nonce: file.nonce }
										: undefined
							}
							onSave={() => void save()}
							commentsCwd={sessionCwd}
						/>
					)
				) : content && content.kind !== "text" ? (
					<Message>{t("files.binary", { size: formatBytes(content.size) })}</Message>
				) : null}
			</div>
		</>
	);
}

/** The directory of a backend path, for resolving links in a Markdown preview (string only, no IO). */
function parentOf(path: string): string {
	const index = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
	return index > 0 ? path.slice(0, index) : path;
}

function TabButton({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
	return (
		<button
			type="button"
			aria-pressed={active}
			onClick={onClick}
			className={cn(
				"flex items-center gap-1.5 rounded px-2 py-0.5 text-muted-foreground hover:bg-muted hover:text-foreground",
				active && "bg-muted font-medium text-foreground",
			)}
		>
			{children}
		</button>
	);
}

function Banner({
	title,
	description,
	children,
}: {
	tone: "warning";
	title: string;
	description: string;
	children: React.ReactNode;
}) {
	return (
		<div
			role="alert"
			className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b bg-amber-500/10 px-3 py-2 text-xs"
		>
			<div className="min-w-0 flex-1">
				<div className="font-medium text-foreground">{title}</div>
				<div className="text-muted-foreground">{description}</div>
			</div>
			<div className="flex shrink-0 items-center gap-1.5">{children}</div>
		</div>
	);
}

function Message({ tone, children }: { tone?: "error"; children: React.ReactNode }) {
	return (
		<p className={cn("px-6 py-10 text-center text-sm text-muted-foreground", tone === "error" && "text-destructive")}>
			{children}
		</p>
	);
}
