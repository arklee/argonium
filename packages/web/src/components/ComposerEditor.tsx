import { defaultKeymap, history, historyKeymap, insertNewline } from "@codemirror/commands";
import { Compartment, EditorSelection, EditorState, Prec } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap, placeholder, WidgetType } from "@codemirror/view";
import { ClipboardPaste, Folder, X } from "lucide-react";
import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { FileIcon } from "@/components/FileIcon";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { type ComposerEdit, textEdit } from "@/lib/composer-completion";
import {
	buildComposerDoc,
	type ComposerTag,
	composerDocExtension,
	composerTags,
	fileTag,
	getTags,
	insertWithTags,
	type PlacedTag,
	type SerializedComposerDoc,
	serializeComposerDoc,
	serializeState,
	tagToken,
} from "@/lib/composer-doc";
import type { FileAttachment } from "@/lib/file-attachments";
import { hasDraggedPath } from "@/lib/file-drag";
import { isLargePaste, type Paste, pasteMarker } from "@/lib/pastes";
import { cn } from "@/lib/utils";

const ARGON_CLIPBOARD_MIME = "application/x-argon-composer";

function TagPill({ tag, onOpen, onDelete }: { tag: ComposerTag; onOpen: () => void; onDelete: () => void }) {
	const isPaste = tag.kind === "paste";
	const label = isPaste ? tag.marker.replace(/^\[|\]$/g, "") : tag.name;
	return (
		// biome-ignore lint/a11y/useKeyWithClickEvents: tag pills sit inside CodeMirror's atomic widget
		// biome-ignore lint/a11y/noStaticElementInteractions: click opens preview/file while delete button stops propagation
		<span
			title={isPaste ? tag.text.slice(0, 300) : tag.ref}
			onClick={(e) => {
				e.preventDefault();
				onOpen();
			}}
			className={cn(
				"inline-flex cursor-pointer select-none items-center gap-1 rounded-md border px-1.5 py-0.5 align-baseline text-xs font-medium leading-none transition-colors",
				isPaste
					? "border-primary/20 bg-primary/10 text-primary hover:bg-primary/15"
					: "border-border bg-muted/70 text-foreground hover:bg-muted",
			)}
		>
			{isPaste ? (
				<ClipboardPaste className="size-3 shrink-0" />
			) : tag.isDir ? (
				<Folder className="size-3 shrink-0 text-muted-foreground" />
			) : (
				<FileIcon name={tag.name} className="size-3 shrink-0" />
			)}
			<span className={cn("truncate", isPaste ? "max-w-48" : "max-w-44")}>{label}</span>
			<button
				type="button"
				aria-label={label}
				onMouseDown={(e) => e.preventDefault()}
				onClick={(e) => {
					e.stopPropagation();
					onDelete();
				}}
				className={cn(
					"ml-0.5 rounded-sm p-0.5",
					isPaste
						? "text-primary/70 hover:bg-primary/15 hover:text-primary"
						: "text-muted-foreground hover:bg-background/70 hover:text-foreground",
				)}
			>
				<X className="size-2.5" />
			</button>
		</span>
	);
}

class TagWidget extends WidgetType {
	private root?: Root;
	constructor(
		readonly tag: ComposerTag,
		readonly onOpen: (tag: ComposerTag) => void,
	) {
		super();
	}
	override eq(other: TagWidget): boolean {
		return other.tag === this.tag;
	}
	toDOM(view: EditorView): HTMLElement {
		const dom = document.createElement("span");
		dom.className = "inline-block px-1 align-baseline";
		dom.addEventListener("mousedown", (e) => e.preventDefault());
		const onDelete = () => {
			const pos = view.posAtDOM(dom);
			const found = getTags(view.state).find((t) => t.from === pos && t.tag === this.tag);
			if (!found) return;
			view.dispatch({ changes: { from: found.from, to: found.to }, userEvent: "delete" });
			view.focus();
		};
		this.root = createRoot(dom);
		this.root.render(<TagPill tag={this.tag} onOpen={() => this.onOpen(this.tag)} onDelete={onDelete} />);
		return dom;
	}
	override destroy(): void {
		const root = this.root;
		this.root = undefined;
		// Unmounting while React renders warns; the widget may be destroyed from inside a render.
		queueMicrotask(() => root?.unmount());
	}
	override ignoreEvent(): boolean {
		return true;
	}
}

function tagDecorations(onOpen: (tag: ComposerTag) => void) {
	return EditorView.decorations.compute([composerTags], (state): DecorationSet => {
		const ranges = getTags(state).map(({ from, to, tag }) =>
			Decoration.replace({ widget: new TagWidget(tag, onOpen) }).range(from, to),
		);
		return Decoration.set(ranges);
	});
}

const composerTheme = EditorView.theme({
	"&": { fontSize: "inherit", backgroundColor: "transparent" },
	"&.cm-focused": { outline: "none" },
	".cm-scroller": { fontFamily: "inherit", lineHeight: "inherit", overflow: "visible" },
	".cm-content": { padding: "0", caretColor: "currentColor" },
	".cm-line": { padding: "0" },
	".cm-placeholder": { color: "color-mix(in oklab, var(--muted-foreground) 70%, transparent)" },
});

/** The tags (with the text) of the selection, for the clipboard. */
function selectionClip(state: EditorState): { text: string; tags: PlacedTag[] } | undefined {
	const { from, to } = state.selection.main;
	if (from === to) return undefined;
	return { text: state.sliceDoc(from, to), tags: getTags(state, from, to) };
}

function writeClipboard(view: EditorView, event: ClipboardEvent, isCut: boolean): boolean {
	const clip = selectionClip(view.state);
	if (!clip || !event.clipboardData) return false;
	event.preventDefault();
	event.clipboardData.setData("text/plain", serializeComposerDoc(clip.text, clip.tags).expanded);
	event.clipboardData.setData(ARGON_CLIPBOARD_MIME, JSON.stringify(clip));
	if (isCut) view.dispatch(view.state.replaceSelection(""), { userEvent: "delete.cut", scrollIntoView: true });
	return true;
}

function readClip(raw: string): { text: string; tags: PlacedTag[] } | undefined {
	try {
		const value = JSON.parse(raw) as { text?: unknown; tags?: unknown };
		if (typeof value.text !== "string" || !Array.isArray(value.tags)) return undefined;
		const text = value.text;
		const tags = (value.tags as PlacedTag[]).filter(
			(t) =>
				typeof t?.from === "number" &&
				typeof t.to === "number" &&
				t.tag &&
				(t.tag.kind === "paste" || t.tag.kind === "file") &&
				text.slice(t.from, t.to) === tagToken(t.tag),
		);
		return { text, tags };
	} catch {
		return undefined;
	}
}

/** The character before / after `pos`, a tag counting as one non-letter. */
function charAround(state: EditorState, pos: number, side: -1 | 1): string {
	if (side < 0 ? pos <= 0 : pos >= state.doc.length) return "";
	let inTag = false;
	state.field(composerTags).between(pos, pos, (from, to) => {
		if (side < 0 ? to === pos : from === pos) inTag = true;
	});
	if (inTag) return "￼";
	return side < 0 ? state.sliceDoc(pos - 1, pos) : state.sliceDoc(pos, pos + 1);
}

export interface ComposerEditorChange extends SerializedComposerDoc {
	cursor: number;
}

export interface ComposerEditorHandle {
	focus: () => void;
	isFocused: () => boolean;
	insertText: (text: string, opts?: { spacer?: boolean; latinSpacing?: boolean; focus?: boolean }) => void;
	applyCompletion: (expectedText: string, edit: ComposerEdit) => void;
	insertFile: (file: FileAttachment) => void;
	replaceContent: (text: string, pastes?: readonly Paste[], files?: readonly FileAttachment[]) => void;
	setCursor: (pos: number) => void;
	clear: () => void;
	getSnapshot: () => SerializedComposerDoc;
}

export interface ComposerEditorProps {
	id?: string;
	initialText?: string;
	initialPastes?: readonly Paste[];
	initialFiles?: readonly FileAttachment[];
	placeholder?: string;
	autoFocus?: boolean;
	className?: string;
	onChange?: (snapshot: ComposerEditorChange) => void;
	onCursorChange?: (cursor: number) => void;
	onKeyDown?: (event: KeyboardEvent) => boolean;
	onPasteFiles?: (files: File[]) => void;
}

export const ComposerEditor = forwardRef<ComposerEditorHandle, ComposerEditorProps>(function ComposerEditor(
	{
		id,
		initialText = "",
		initialPastes = [],
		initialFiles = [],
		placeholder: placeholderText = "",
		autoFocus = false,
		className,
		onChange,
		onCursorChange,
		onKeyDown,
		onPasteFiles,
	},
	ref,
) {
	const { t } = useTranslation();
	const [preview, setPreview] = useState<Paste>();
	const hostRef = useRef<HTMLDivElement>(null);
	const viewRef = useRef<EditorView | null>(null);
	const placeholderCompartment = useRef(new Compartment()).current;
	const nextPasteIdRef = useRef(Math.max(0, ...initialPastes.map((p) => p.id)) + 1);

	const files = useFileNavigation();
	const callbacks = useRef({ onChange, onCursorChange, onKeyDown, onPasteFiles, files });
	callbacks.current = { onChange, onCursorChange, onKeyDown, onPasteFiles, files };

	// The view is created once; later changes of the initial props are ignored, like an uncontrolled input.
	// biome-ignore lint/correctness/useExhaustiveDependencies: mount-only
	useEffect(() => {
		const host = hostRef.current;
		if (!host) return;
		const initial = buildComposerDoc(initialText, initialPastes, initialFiles);
		const onOpen = (tag: ComposerTag) => {
			if (tag.kind === "paste") setPreview({ id: tag.id, text: tag.text, marker: tag.marker });
			else if (tag.openPath && !callbacks.current.files?.open({ target: tag.openPath }))
				toast(t("gui.errors.unavailable"));
		};
		const insertPaste = (view: EditorView, plain: string) => {
			const pasteId = nextPasteIdRef.current++;
			const marker = pasteMarker(pasteId, plain);
			const { from, to } = view.state.selection.main;
			view.dispatch({
				...insertWithTags(from, to, marker, [
					{ from: 0, to: marker.length, tag: { kind: "paste", id: pasteId, text: plain, marker } },
				]),
				selection: { anchor: from + marker.length },
				userEvent: "input.paste",
				scrollIntoView: true,
			});
		};

		const state = EditorState.create({
			doc: initial.text,
			selection: autoFocus ? EditorSelection.cursor(initial.text.length) : undefined,
			extensions: [
				composerDocExtension(initial.tags),
				history(),
				Prec.highest(
					EditorView.domEventHandlers({
						keydown(event, view) {
							if (event.isComposing || event.keyCode === 229 || view.composing) return false;
							if (callbacks.current.onKeyDown?.(event)) {
								event.preventDefault();
								return true;
							}
							return false;
						},
						copy: (event, view) => writeClipboard(view, event, false),
						cut: (event, view) => writeClipboard(view, event, true),
						paste(event, view) {
							const data = event.clipboardData;
							if (!data) return false;
							const files = [...data.files];
							if (files.length > 0) {
								event.preventDefault();
								callbacks.current.onPasteFiles?.(files);
								return true;
							}
							const clip = readClip(data.getData(ARGON_CLIPBOARD_MIME));
							if (clip) {
								event.preventDefault();
								nextPasteIdRef.current = Math.max(
									nextPasteIdRef.current,
									...clip.tags.flatMap((t) => (t.tag.kind === "paste" ? [t.tag.id + 1] : [])),
								);
								const { from, to } = view.state.selection.main;
								view.dispatch({
									...insertWithTags(from, to, clip.text, clip.tags),
									selection: { anchor: from + clip.text.length },
									userEvent: "input.paste",
									scrollIntoView: true,
								});
								return true;
							}
							const plain = data.getData("text/plain").replace(/\r\n?/g, "\n");
							if (!isLargePaste(plain)) return false;
							event.preventDefault();
							insertPaste(view, plain);
							return true;
						},
						// Files and file-tree paths dropped here are attachments, handled by the composer around us.
						drop: (event) =>
							!!event.dataTransfer &&
							(event.dataTransfer.types.includes("Files") || hasDraggedPath(event.dataTransfer)),
					}),
				),
				keymap.of([{ key: "Shift-Enter", run: insertNewline }, ...defaultKeymap, ...historyKeymap]),
				placeholderCompartment.of(placeholder(placeholderText)),
				EditorView.lineWrapping,
				EditorView.contentAttributes.of({
					...(id ? { id } : {}),
					"aria-multiline": "true",
					autocorrect: "off",
					autocapitalize: "off",
				}),
				tagDecorations(onOpen),
				EditorView.atomicRanges.of((view) => view.state.field(composerTags)),
				composerTheme,
				EditorView.updateListener.of((update) => {
					if (update.docChanged) {
						callbacks.current.onChange?.({
							...serializeState(update.state),
							cursor: update.state.selection.main.head,
						});
					} else if (update.selectionSet) {
						callbacks.current.onCursorChange?.(update.state.selection.main.head);
					}
				}),
			],
		});
		const view = new EditorView({ state, parent: host });
		viewRef.current = view;
		if (autoFocus) view.focus();
		return () => {
			view.destroy();
			viewRef.current = null;
		};
	}, []);

	useEffect(() => {
		viewRef.current?.dispatch({ effects: placeholderCompartment.reconfigure(placeholder(placeholderText)) });
	}, [placeholderText, placeholderCompartment]);

	useImperativeHandle(
		ref,
		() => ({
			focus: () => viewRef.current?.focus(),
			isFocused: () => viewRef.current?.hasFocus ?? false,
			insertText: (insert, opts) => {
				const view = viewRef.current;
				if (!view) return;
				const { from, to } = view.state.selection.main;
				const prevChar = charAround(view.state, from, -1);
				const nextChar = charAround(view.state, to, 1);
				let lead = "";
				let trail = "";
				if (opts?.spacer && prevChar && !/\s$/.test(prevChar)) {
					lead = " ";
				} else if (opts?.latinSpacing) {
					const latin = /[A-Za-z0-9]/;
					if (latin.test(prevChar) && latin.test(insert[0] ?? "")) lead = " ";
					if (latin.test(nextChar) && latin.test(insert.at(-1) ?? "")) trail = " ";
				}
				view.dispatch({
					...textEdit(from, to, lead + insert + trail),
					userEvent: "input",
					scrollIntoView: true,
				});
				if (opts?.focus !== false) view.focus();
			},
			applyCompletion: (expectedText, edit) => {
				const view = viewRef.current;
				if (!view || view.state.doc.toString() !== expectedText) return;
				view.dispatch({ ...edit, userEvent: "input.complete", scrollIntoView: true });
				view.focus();
			},
			insertFile: (file) => {
				const view = viewRef.current;
				if (!view) return;
				const tag = fileTag(file);
				const token = tagToken(tag);
				const { from, to } = view.state.selection.main;
				view.dispatch({
					...insertWithTags(from, to, `${token} `, [{ from: 0, to: token.length, tag }]),
					selection: { anchor: from + token.length + 1 },
					userEvent: "input",
					scrollIntoView: true,
				});
			},
			replaceContent: (text, pastes = [], files = []) => {
				const view = viewRef.current;
				if (!view) return;
				nextPasteIdRef.current = Math.max(nextPasteIdRef.current, ...pastes.map((p) => p.id + 1), 1);
				const doc = buildComposerDoc(text, pastes, files);
				view.dispatch({
					...insertWithTags(0, view.state.doc.length, doc.text, doc.tags),
					selection: { anchor: doc.text.length },
				});
			},
			setCursor: (pos) => {
				const view = viewRef.current;
				if (!view) return;
				view.dispatch({ selection: { anchor: Math.max(0, Math.min(pos, view.state.doc.length)) } });
			},
			clear: () => {
				const view = viewRef.current;
				if (!view) return;
				view.dispatch({ changes: { from: 0, to: view.state.doc.length } });
			},
			getSnapshot: () => {
				const view = viewRef.current;
				return view ? serializeState(view.state) : { text: "", expanded: "", pastes: [], files: [] };
			},
		}),
		[],
	);

	return (
		<>
			{/* biome-ignore lint/a11y/noStaticElementInteractions: clicks on the padding focus the editor inside */}
			<div
				ref={hostRef}
				onMouseDown={(e) => {
					const view = viewRef.current;
					if (!view || view.contentDOM.contains(e.target as Node)) return;
					e.preventDefault();
					view.focus();
					if (e.target === hostRef.current) view.dispatch({ selection: { anchor: view.state.doc.length } });
				}}
				className={cn("max-h-64 min-h-14 w-full cursor-text overflow-y-auto bg-transparent", className)}
			/>
			<Dialog open={preview !== undefined} onOpenChange={(open) => !open && setPreview(undefined)}>
				<DialogContent className="max-w-3xl">
					<DialogTitle>{preview && t("composer.pastePreview", { id: preview.id })}</DialogTitle>
					<pre className="max-h-[60vh] overflow-auto rounded-md border bg-muted/40 p-3 font-mono fs-code leading-5 whitespace-pre-wrap break-all">
						{preview?.text}
					</pre>
				</DialogContent>
			</Dialog>
		</>
	);
});
