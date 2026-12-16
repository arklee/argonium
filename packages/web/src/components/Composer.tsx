import type { SessionState } from "@argonium/shared";
import { ArrowUp, CornerDownRight, Pencil, Square, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AnsiBlock } from "@/components/AnsiBlock";
import { AttachmentStrip, useAttachments } from "@/components/Attachments";
import { ComposerAddMenu } from "@/components/ComposerAddMenu";
import { ComposerEditor, type ComposerEditorHandle } from "@/components/ComposerEditor";
import { ContextMeter } from "@/components/ContextMeter";
import { DictationButton } from "@/components/DictationButton";
import { ExtensionWidgets } from "@/components/ExtensionWidgets";
import { openMcpPanel } from "@/components/McpPanel";
import { ProcessBar } from "@/components/ProcessBar";
import { ModelPicker, ThinkingPicker } from "@/components/SessionControls";
import { SlashCompletionMenu, useSlashCompletion } from "@/components/SlashCompletion";
import { Button } from "@/components/ui/button";
import { matchBuiltin } from "@/lib/builtin-commands";
import { commandDraft } from "@/lib/command-draft";
import { editedText, type Suggestion } from "@/lib/composer-completion";
import { registerComposer, useComposerTarget } from "@/lib/composer-insert";
import { draftKey, loadDraft, saveDraft } from "@/lib/drafts";
import {
	type FileAttachment,
	fileReference,
	hydrateFileAttachment,
	serializePromptWithFiles,
	toPersistedFileAttachment,
} from "@/lib/file-attachments";
import { hasDraggedPath, readDraggedPath } from "@/lib/file-drag";
import { targetOf } from "@/lib/folderless";
import { collapseLargeBlocks, expandPastes, type Paste, rememberSentFold } from "@/lib/pastes";
import { mac, shortcutLabels } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import { useApp } from "@/stores/app";

export function Composer({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const environmentId = useApp((s) => s.environment?.id);
	const storedDraftKey = draftKey(session);
	const [initialDraft] = useState(() => loadDraft(environmentId, storedDraftKey));
	const [initialInlineFiles] = useState<FileAttachment[]>(() =>
		initialDraft.files
			.filter((f) => initialDraft.text.includes(fileReference(f.ref, f.isDir)))
			.map(hydrateFileAttachment),
	);
	const [initialStripFiles] = useState(() =>
		initialDraft.files.filter((f) => !initialDraft.text.includes(fileReference(f.ref, f.isDir))),
	);
	const [text, setText] = useState(initialDraft.text);
	const [pastes, setPastes] = useState<Paste[]>(initialDraft.pastes);
	const [inlineFiles, setInlineFiles] = useState<FileAttachment[]>(initialInlineFiles);
	const [expandedText, setExpandedText] = useState(() => expandPastes(initialDraft.text, initialDraft.pastes));
	const [sending, setSending] = useState(false);
	const [promoting, setPromoting] = useState(false);
	// Disconnected, or reconnected but this session is still catching up: no writes yet.
	const connected = useApp((s) => s.connection?.status === "connected" && !s.syncingSessions[session.sessionId]);
	const sendPrompt = useApp((s) => s.sendPrompt);
	const abort = useApp((s) => s.abort);
	const clearQueue = useApp((s) => s.clearQueue);
	const steerQueue = useApp((s) => s.steerQueue);
	const compact = useApp((s) => s.compact);
	const renameSession = useApp((s) => s.renameSession);
	const createSession = useApp((s) => s.createSession);
	const editorRef = useRef<ComposerEditorHandle>(null);
	const [cursor, setCursor] = useState(0);
	const fileInput = useRef<HTMLInputElement>(null);
	const [dragging, setDragging] = useState(false);
	const [settled, setSettled] = useState(false);
	useEffect(() => {
		const timer = setTimeout(() => setSettled(true), 300);
		return () => clearTimeout(timer);
	}, []);
	const attachments = useAttachments({
		initialFiles: initialStripFiles,
		onFileReady: (file) => {
			editorRef.current?.insertFile(file);
			return true;
		},
	});
	// Persist unsent text, folded pastes, and ready file attachments (debounced; flushed on unmount/key change).
	const latest = useRef({
		environmentId,
		key: storedDraftKey,
		text,
		pastes,
		files: [...attachments.readyFiles, ...inlineFiles],
	});
	latest.current = {
		environmentId,
		key: storedDraftKey,
		text,
		pastes,
		files: [...attachments.readyFiles, ...inlineFiles],
	};
	useEffect(() => {
		const persistedFiles = [...attachments.readyFiles, ...inlineFiles].map(toPersistedFileAttachment);
		const timer = setTimeout(() => saveDraft(environmentId, storedDraftKey, text, pastes, persistedFiles), 300);
		return () => clearTimeout(timer);
	}, [environmentId, storedDraftKey, text, pastes, attachments.readyFiles, inlineFiles]);
	useEffect(() => {
		const flush = () =>
			saveDraft(
				latest.current.environmentId,
				latest.current.key,
				latest.current.text,
				latest.current.pastes,
				latest.current.files.map(toPersistedFileAttachment),
			);
		window.addEventListener("pagehide", flush);
		return () => {
			window.removeEventListener("pagehide", flush);
			flush();
		};
	}, []);
	// Text handed over by the store (a fork's message): its large blocks fold like pastes.
	const draft = useApp((s) => s.composerDrafts[session.sessionId]);
	useEffect(() => {
		if (draft === undefined) return;
		const folded = collapseLargeBlocks(draft, 1);
		editorRef.current?.replaceContent(folded.text, folded.pastes);
		useApp.setState((s) => {
			const composerDrafts = { ...s.composerDrafts };
			delete composerDrafts[session.sessionId];
			return { composerDrafts };
		});
	}, [session.sessionId, draft]);
	// Extension writes (pi's setEditorText / pasteToEditor). A paste goes in verbatim at the caret, replacing the
	// selection: no spacer, which would break CJK text.
	const writes = useApp((s) => s.editorWrites[session.sessionId]);
	useEffect(() => {
		if (!writes?.length) return;
		useApp.setState((s) => {
			const editorWrites = { ...s.editorWrites };
			delete editorWrites[session.sessionId];
			return { editorWrites };
		});
		for (const write of writes) {
			if (write.op === "set") {
				const folded = collapseLargeBlocks(write.text, 1);
				editorRef.current?.replaceContent(folded.text, folded.pastes);
			} else {
				editorRef.current?.insertText(write.text);
			}
		}
		requestAnimationFrame(() => {
			editorRef.current?.focus();
		});
	}, [session.sessionId, writes]);
	// The backend keeps the latest draft for extensions' getEditorText.
	const reportEditorText = useApp((s) => s.reportEditorText);
	useEffect(() => {
		const timer = setTimeout(() => reportEditorText(session.sessionId, expandedText), 150);
		return () => clearTimeout(timer);
	}, [session.sessionId, expandedText, reportEditorText]);
	const target = useComposerTarget(session.cwd);
	const addBackendPath = attachments.addBackendPath;
	useEffect(() => {
		if (!target || target.sessionId !== session.sessionId) return;
		return registerComposer(target, {
			insert(text, mode) {
				const editor = editorRef.current;
				if (!editor) return false;
				editor.insertText(text, mode === "transcript" ? { latinSpacing: true } : { spacer: true });
				return true;
			},
			addPath(item, signal) {
				if (!editorRef.current) return false;
				editorRef.current.focus();
				void addBackendPath(item, signal);
				return true;
			},
			getText() {
				return editorRef.current?.getSnapshot().expanded ?? "";
			},
			setText(nextText) {
				const editor = editorRef.current;
				if (!editor) return false;
				const folded = collapseLargeBlocks(nextText, 1);
				editor.replaceContent(folded.text, folded.pastes);
				editor.focus();
				return true;
			},
			insertText(nextText) {
				const editor = editorRef.current;
				if (!editor) return false;
				editor.insertText(nextText);
				editor.focus();
				return true;
			},
		});
	}, [target, session.sessionId, addBackendPath]);
	const { suggestions, dismiss, extensionNames } = useSlashCompletion(session.sessionId, text, cursor);
	const [activeIndex, setActiveIndex] = useState(0);
	/** Whether the user moved the highlight since the text last changed. */
	const [navigated, setNavigated] = useState(false);
	// biome-ignore lint/correctness/useExhaustiveDependencies: reset the highlight when the list changes
	useEffect(() => {
		setActiveIndex(0);
		setNavigated(false);
	}, [suggestions.length, text]);

	const pick = (suggestion: Suggestion) => {
		editorRef.current?.applyCompletion(text, suggestion.edit);
		if (suggestion.kind === "mention") dismiss(suggestion.edit);
	};
	const insertCommand = (name: string) => {
		const editor = editorRef.current;
		if (!editor) return;
		const snap = editor.getSnapshot();
		const next = commandDraft(snap.text, name);
		if (next.text !== undefined) editor.replaceContent(next.text, snap.pastes, snap.files);
		editor.setCursor(next.cursor);
	};
	const running = session.status === "running";
	const queued = [...session.queue.steering, ...session.queue.followUp];
	const visibleStatusSlots = useSlot("composer.status", "session", session.sessionId);
	const visiblePillSlots = useSlot("composer.pill", "session", session.sessionId);
	const visibleActionSlots = useSlot("composer.action", "session", session.sessionId);

	const submit = async (behavior?: "steer" | "followUp") => {
		// Markers of folded pastes become the pasted text again: the model sees the original.
		const snapshot = editorRef.current?.getSnapshot() ?? { text, expanded: expandedText, pastes, files: inlineFiles };
		const expanded = snapshot.expanded.trim();
		const value = serializePromptWithFiles(expanded, attachments.readyFiles);
		const images = attachments.images;
		const hasAttachments = images.length > 0 || attachments.readyFiles.length > 0;
		if ((!value && images.length === 0) || sending || attachments.uploading || !connected) return;
		// The GUI has a real MCP manager; pi would only print a text status for a bare /mcp.
		if (!hasAttachments && value === "/mcp" && openMcpPanel(session.sessionId)) {
			editorRef.current?.clear();
			return;
		}
		const builtin = hasAttachments ? undefined : matchBuiltin(value, extensionNames);
		if (builtin?.kind === "unsupported") {
			toast.warning(t("composer.unsupportedCommand", { command: builtin.name }));
			return;
		}
		if (builtin?.kind === "argon") {
			editorRef.current?.clear();
			if (builtin.name === "compact") void compact(builtin.argument);
			else if (builtin.name === "name") {
				if (builtin.argument) void renameSession(builtin.argument);
				else toast.warning(t("composer.nameUsage"));
			} else if (builtin.name === "new") void createSession(targetOf(session)).catch(() => undefined);
			return;
		}
		setSending(true);
		// The message shows in the transcript at once, so it leaves the composer at once too.
		editorRef.current?.clear();
		// Clear now: sending gives a new session its path, which changes the draft key before the debounce runs.
		saveDraft(environmentId, storedDraftKey, "", [], []);
		try {
			await sendPrompt(
				value,
				running ? (behavior ?? "followUp") : undefined,
				images.map(({ mimeType, data }) => ({ mimeType, data })),
			);
			attachments.clear();
			rememberSentFold(expanded, snapshot.text.trim(), snapshot.pastes);
		} catch {
			// toast shown by the store; put the text back (unless something new was typed) so nothing is lost
			if (!editorRef.current?.getSnapshot().text) {
				editorRef.current?.replaceContent(snapshot.text, snapshot.pastes, snapshot.files);
			}
		} finally {
			setSending(false);
			editorRef.current?.focus();
		}
	};

	return (
		<div className="relative shrink-0">
			<div
				aria-hidden="true"
				className="pointer-events-none absolute inset-x-0 -top-6 h-6 bg-gradient-to-t from-background to-transparent"
			/>
			<div className="mx-auto w-full max-w-3xl px-6 pb-5">
				{session.processes && <ProcessBar sessionId={session.sessionId} processes={session.processes} />}
				{queued.length > 0 && (
					<div className="mb-2 flex items-start gap-2 rounded-xl border bg-muted/40 px-3 py-2">
						<div className="min-w-0 flex-1 space-y-0.5">
							<div className="text-xs font-medium text-muted-foreground">
								{session.queue.steering.length > 0 ? t("composer.queuedSteering") : t("composer.queuedFollowUp")}
							</div>
							{queued.map((q, i) => (
								<div
									// biome-ignore lint/suspicious/noArrayIndexKey: queue entries have no ids
									key={i}
									className="truncate text-sm"
									title={q}
								>
									{q}
								</div>
							))}
						</div>
						{session.queue.followUp.length > 0 && (
							<Button
								variant="ghost"
								size="xs"
								disabled={!connected || promoting}
								title={t("composer.steerQueueTooltip")}
								onClick={async () => {
									setPromoting(true);
									try {
										await steerQueue();
									} finally {
										setPromoting(false);
									}
								}}
							>
								<CornerDownRight />
								{t("composer.steerQueue")}
							</Button>
						)}
						<Button
							variant="ghost"
							size="xs"
							title={t("composer.restoreQueue")}
							onClick={async () => {
								const restored = await clearQueue();
								if (restored.length === 0) return;
								const combined = [...restored, text.trim()].filter(Boolean).join("\n\n");
								const folded = collapseLargeBlocks(combined, 1);
								editorRef.current?.replaceContent(folded.text, folded.pastes);
								editorRef.current?.focus();
							}}
						>
							<Pencil />
							{t("composer.editQueue")}
						</Button>
						<Button variant="ghost" size="icon-xs" title={t("composer.discardQueue")} onClick={() => void clearQueue()}>
							<X />
						</Button>
					</div>
				)}
				<ExtensionWidgets widgets={session.widgets} placement="aboveEditor" className="mb-2" />
				{visibleStatusSlots.map((entry) => {
					const Component = entry.component;
					return <Component key={entry.id} session={session} />;
				})}
				<div className="mb-2 flex flex-wrap items-center gap-1.5 empty:hidden">
					{visiblePillSlots.map((entry) => {
						const Component = entry.component;
						return <Component key={entry.id} session={session} />;
					})}
				</div>
				{/* biome-ignore lint/a11y/noStaticElementInteractions: drop target for files; the textarea and attach button are the accessible inputs */}
				<div
					className={cn(
						// One hairline border that darkens/lifts slightly on focus — no outer focus ring, which read as a grey
						// halo around the border (ChatGPT / Claude style). Dark mode elevates the surface above cards/bubbles
						// and scopes `--muted` lighter so inner hovers and chips don't darken against it.
						// Mix in oklab, not oklch: Chromium drops the hue of near-gray colors (chroma < ~0.02) to
						// `none`, which then renders as hue 0 and tints the result red.
						"relative rounded-[22px] border border-foreground/[0.08] bg-card shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_20px_-6px_rgb(0_0_0/0.07)] focus-within:border-foreground/[0.14] focus-within:shadow-[0_2px_6px_rgb(0_0_0/0.05),0_10px_28px_-6px_rgb(0_0_0/0.11)] dark:border-white/[0.05] dark:bg-[color-mix(in_oklab,var(--card)_91%,var(--foreground))] dark:[--muted:color-mix(in_oklab,var(--card)_78%,var(--foreground))] dark:shadow-[0_1px_2px_rgb(0_0_0/0.16),0_6px_18px_-6px_rgb(0_0_0/0.22)] dark:focus-within:border-white/[0.09] dark:focus-within:shadow-[0_2px_6px_rgb(0_0_0/0.2),0_8px_22px_-6px_rgb(0_0_0/0.28)]",
						// The composer remounts per session and focuses itself: animating that first focus flashes the border.
						settled && "transition-[border-color,box-shadow] duration-150",
						session.planMode?.active &&
							"border-primary/45 focus-within:border-primary/65 dark:border-primary/45 dark:focus-within:border-primary/65",
						dragging && "border-primary/50",
					)}
					onDragOver={(e) => {
						if (!e.dataTransfer.types.includes("Files") && !hasDraggedPath(e.dataTransfer)) return;
						e.preventDefault();
						e.dataTransfer.dropEffect = "copy";
						setDragging(true);
					}}
					onDragLeave={(e) => {
						if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
					}}
					onDrop={(e) => {
						const dragged = readDraggedPath(e.dataTransfer);
						if (dragged) {
							e.preventDefault();
							setDragging(false);
							editorRef.current?.focus();
							void attachments.addBackendPath(dragged);
							return;
						}
						if (e.dataTransfer.files.length === 0) return;
						e.preventDefault();
						setDragging(false);
						void attachments.addFiles([...e.dataTransfer.files]);
					}}
				>
					<AttachmentStrip
						images={attachments.images}
						files={attachments.files}
						onRemoveImage={attachments.removeImage}
						onRemoveFile={attachments.removeFile}
					/>
					<SlashCompletionMenu
						suggestions={suggestions}
						activeIndex={activeIndex}
						onHover={setActiveIndex}
						onPick={pick}
					/>
					<input
						ref={fileInput}
						type="file"
						multiple
						hidden
						onChange={(e) => {
							void attachments.addFiles([...(e.target.files ?? [])]);
							e.target.value = "";
						}}
					/>
					<ComposerEditor
						id="argon-composer"
						ref={editorRef}
						initialText={initialDraft.text}
						initialPastes={initialDraft.pastes}
						initialFiles={initialInlineFiles}
						placeholder={
							running ? t("composer.queueFollowUp", { shortcut: shortcutLabels.steer }) : t("composer.placeholder")
						}
						className="px-4 pt-4 pb-1.5 font-(family-name:--content-font) text-(length:--content-font-size) leading-relaxed"
						autoFocus
						onPasteFiles={(files) => void attachments.addFiles(files)}
						onChange={(snapshot) => {
							setText(snapshot.text);
							setExpandedText(snapshot.expanded);
							setPastes(snapshot.pastes);
							setInlineFiles(snapshot.files);
							setCursor(snapshot.cursor);
						}}
						onCursorChange={setCursor}
						onKeyDown={(e) => {
							const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
							if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "u") {
								e.preventDefault();
								fileInput.current?.click();
								return true;
							}
							if (suggestions.length > 0) {
								const current = suggestions[Math.min(activeIndex, suggestions.length - 1)];
								if (!e.altKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
									e.preventDefault();
									const step = e.key === "ArrowDown" ? 1 : -1;
									setActiveIndex((i) => (i + step + suggestions.length) % suggestions.length);
									setNavigated(true);
									return true;
								}
								if (e.key === "Escape") {
									e.preventDefault();
									dismiss();
									return true;
								}
								// Tab always accepts. Enter accepts a command name (unless already typed in full), but an
								// argument only after the user picked one, so "/cmd ⏎" still sends "/cmd".
								const enterAccepts =
									e.key === "Enter" &&
									!e.shiftKey &&
									current !== undefined &&
									(current.kind !== "argument" || navigated) &&
									editedText(text, current.edit).trimEnd() !== text.trimEnd();
								if (current && (e.key === "Tab" || enterAccepts)) {
									e.preventDefault();
									pick(current);
									return true;
								}
							}
							if (e.key === "Enter" && !e.shiftKey) {
								e.preventDefault();
								void submit(e.altKey ? "steer" : "followUp");
								return true;
							}
							return false;
						}}
					/>
					<div className="@container/toolbar flex items-center gap-2 px-2.5 pt-0.5 pb-2.5">
						<div className="flex shrink-0 items-center gap-0.5">
							<ComposerAddMenu
								session={session}
								onAttachFiles={() => fileInput.current?.click()}
								onInsertCommand={insertCommand}
								onFocusEditor={() => editorRef.current?.focus()}
							/>
							{visibleActionSlots.map((entry) => {
								const Component = entry.component;
								return <Component key={entry.id} session={session} />;
							})}
						</div>
						{/* Only the model name gives way when space runs out. */}
						<div className="flex min-w-0 flex-1 items-center justify-end gap-0.5">
							<ContextMeter session={session} />
							<ModelPicker session={session} />
							<ThinkingPicker session={session} />
						</div>
						<div className="flex shrink-0 items-center gap-1.5">
							<DictationButton sessionId={session.sessionId} />
							{running && (
								<Button
									variant="outline"
									size="icon-sm"
									className="rounded-full"
									onClick={() => void abort()}
									title={t("composer.stop")}
								>
									<Square className="fill-current" />
								</Button>
							)}
							<Button
								size="icon-sm"
								className={cn(
									"rounded-full transition-opacity",
									!text.trim() &&
										attachments.images.length === 0 &&
										attachments.readyFiles.length === 0 &&
										"opacity-35",
								)}
								disabled={
									!connected ||
									(!text.trim() && attachments.images.length === 0 && attachments.readyFiles.length === 0) ||
									sending ||
									attachments.uploading
								}
								onClick={() => void submit()}
								title={t("common.send")}
							>
								<ArrowUp />
							</Button>
						</div>
					</div>
				</div>
				{session.statusEntries.length > 0 && (
					<div className="mt-1.5 truncate px-3 text-xs text-muted-foreground">
						{session.statusEntries.map((s) => s.text).join(" · ")}
					</div>
				)}
				{session.extensionChrome?.footer?.length ? (
					// pi's setFooter: an extension's own footer, drawn as it would be in the terminal.
					<AnsiBlock lines={session.extensionChrome.footer} className="mt-1.5" />
				) : null}
				<ExtensionWidgets widgets={session.widgets} placement="belowEditor" className="mt-2" />
			</div>
		</div>
	);
}
