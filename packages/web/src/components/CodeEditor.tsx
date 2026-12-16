import { openSearchPanel } from "@codemirror/search";
import { EditorSelection } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { renderCommentWidget } from "@/components/ReviewComments";
import {
	commandsCompartment,
	commandsExtension,
	languageCompartment,
	loadLanguage,
	readOnlyCompartment,
	readOnlyExtension,
	setTargetLines,
	wrapCompartment,
	wrapExtension,
} from "@/lib/code-editor";
import {
	type CommentActions,
	commentLines,
	commentsAreVisible,
	commentsCompartment,
	commentsExtension,
	linesText,
	selectedLines,
	setCommentsVisible,
	setEditorComments,
} from "@/lib/editor-comments";
import {
	attachView,
	getDraft,
	getEditorState,
	getScrollTop,
	patchDraft,
	setScrollTop,
	storeEditorState,
} from "@/stores/editor-drafts";
import { addComment, updateComment, useReviewComments } from "@/stores/review-comments";

export interface CodeEditorHandle {
	openSearch(): void;
	focus(): void;
	/** Start a review comment on the lines of the selection. */
	commentSelection(): void;
}

/** Bring the buffer's comment positions and visibility in line with the store. */
function showComments(view: EditorView, key: string) {
	const state = useReviewComments.getState();
	const specs = state.comments.flatMap((c) =>
		c.source === "file" && c.draftKey === key ? [{ id: c.id, startLine: c.startLine, endLine: c.endLine }] : [],
	);
	const visible = !state.collapsed;
	const shown = commentLines(view.state);
	const sameSpecs = shown.length === specs.length && specs.every((s, i) => shown[i]?.id === s.id);
	const sameVisible = commentsAreVisible(view.state) === visible;
	if (sameSpecs && sameVisible) return;
	view.dispatch({
		effects: [
			...(sameSpecs ? [] : [setEditorComments.of(specs)]),
			...(sameVisible ? [] : [setCommentsVisible.of(visible)]),
		],
	});
}

/** Write where the buffer's comments are now back to the store (they move with edits). */
function recordComments(view: EditorView) {
	const comments = useReviewComments.getState().comments;
	for (const lines of commentLines(view.state)) {
		const comment = comments.find((c) => c.id === lines.id);
		if (comment?.source !== "file") continue;
		if (comment.startLine !== lines.startLine || comment.endLine !== lines.endLine) {
			updateComment(lines.id, { startLine: lines.startLine, endLine: lines.endLine });
		}
	}
}

/**
 * The CodeMirror view of one buffer in the drafts store (decisions D42). The buffer must exist before this
 * mounts; the view takes over its state and hands it back on unmount, so undo history, selection and scroll
 * position survive switching tabs.
 */
export const CodeEditor = forwardRef<
	CodeEditorHandle,
	{
		draftKey: string;
		path: string;
		readOnly: boolean;
		wordWrap: boolean;
		/** Scroll once per open, after loading the file and mapping the current comment positions. */
		target?: { first: number; last: number; nonce: number } | { commentId: string; nonce: number };
		onSave?: () => void;
		/** CodeMirror's UI strings (search panel, folding), translated. */
		phrases: Record<string, string>;
		/** The session cwd whose review comments this buffer's comments join. */
		commentsCwd: string;
	}
>(function CodeEditor({ draftKey, path, readOnly, wordWrap, target, onSave, phrases, commentsCwd }, ref) {
	const host = useRef<HTMLDivElement>(null);
	const view = useRef<EditorView>(undefined);
	const save = useRef(onSave);
	save.current = onSave;
	const comment = useRef<(startLine: number, endLine: number) => void>(() => {});
	comment.current = (startLine, endLine) => {
		const state = view.current?.state;
		if (!state) return;
		addComment({
			source: "file",
			cwd: commentsCwd,
			path,
			draftKey,
			startLine,
			endLine,
			snippet: linesText(state, startLine, endLine),
		});
	};

	useImperativeHandle(ref, () => ({
		openSearch: () => {
			if (!view.current) return;
			openSearchPanel(view.current);
		},
		focus: () => view.current?.focus(),
		commentSelection: () => {
			if (!view.current) return;
			const { startLine, endLine } = selectedLines(view.current.state);
			comment.current(startLine, endLine);
		},
	}));

	// biome-ignore lint/correctness/useExhaustiveDependencies: settings are applied by the effects below; the view is rebuilt only for another buffer
	useEffect(() => {
		const state = getEditorState(draftKey);
		if (!host.current || !state) return;
		const editor = new EditorView({
			state,
			parent: host.current,
			dispatch(tr, v) {
				v.update([tr]);
				if (tr.docChanged || tr.selection) storeEditorState(draftKey, v.state);
				if (tr.docChanged) recordComments(v);
			},
		});
		const actions: CommentActions = {
			add: (startLine, endLine) => comment.current(startLine, endLine),
			render: renderCommentWidget,
		};
		editor.dispatch({
			effects: [
				commentsCompartment.reconfigure(commentsExtension(actions)),
				wrapCompartment.reconfigure(wrapExtension(wordWrap)),
				readOnlyCompartment.reconfigure(readOnlyExtension(readOnly)),
				commandsCompartment.reconfigure(commandsExtension({ save: () => save.current?.(), phrases })),
			],
		});
		view.current = editor;
		attachView(draftKey, editor);
		// Positions mapped while the buffer was unmounted (a reload from disk) win over the stored lines.
		showComments(editor, draftKey);
		recordComments(editor);
		const unsubscribe = useReviewComments.subscribe(() => showComments(editor, draftKey));
		const scrollTop = getScrollTop(draftKey);
		const restore = scrollTop ? requestAnimationFrame(() => editor.scrollDOM.scrollTo({ top: scrollTop })) : undefined;
		const onScroll = () => setScrollTop(draftKey, editor.scrollDOM.scrollTop);
		editor.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			if (restore !== undefined) cancelAnimationFrame(restore);
			unsubscribe();
			editor.scrollDOM.removeEventListener("scroll", onScroll);
			attachView(draftKey, undefined);
			editor.destroy();
			view.current = undefined;
		};
	}, [draftKey]);

	useEffect(() => {
		let live = true;
		void loadLanguage(path).then((language) => {
			if (live && view.current) view.current.dispatch({ effects: languageCompartment.reconfigure(language ?? []) });
		});
		return () => {
			live = false;
		};
	}, [path]);

	useEffect(() => {
		view.current?.dispatch({ effects: wrapCompartment.reconfigure(wrapExtension(wordWrap)) });
	}, [wordWrap]);

	useEffect(() => {
		view.current?.dispatch({ effects: readOnlyCompartment.reconfigure(readOnlyExtension(readOnly)) });
	}, [readOnly]);

	useEffect(() => {
		view.current?.dispatch({
			effects: commandsCompartment.reconfigure(commandsExtension({ save: () => save.current?.(), phrases })),
		});
	}, [phrases]);

	const first = target && "first" in target ? target.first : undefined;
	const last = target && "last" in target ? target.last : undefined;
	const commentId = target && "commentId" in target ? target.commentId : undefined;
	const nonce = target?.nonce;
	useEffect(() => {
		const editor = view.current;
		if (!editor) return;
		if (first === undefined || last === undefined) {
			editor.dispatch({ effects: setTargetLines.of(undefined) });
			if (!commentId || nonce === undefined || getDraft(draftKey)?.targetNonce === nonce) return;
			const frame = requestAnimationFrame(() => {
				const lines = commentLines(editor.state).find((l) => l.id === commentId);
				if (!lines) return;
				const line = editor.state.doc.line(Math.min(lines.endLine, editor.state.doc.lines));
				editor.dispatch({ effects: EditorView.scrollIntoView(line.to, { y: "center" }) });
				patchDraft(draftKey, { targetNonce: nonce });
			});
			return () => cancelAnimationFrame(frame);
		}
		const draft = getDraft(draftKey);
		if (nonce === undefined || draft?.targetNonce === nonce) {
			editor.dispatch({ effects: setTargetLines.of({ first, last }) });
			return;
		}
		patchDraft(draftKey, { targetNonce: nonce });
		const doc = editor.state.doc;
		const line = doc.line(Math.min(Math.max(first, 1), doc.lines));
		editor.dispatch({
			effects: [setTargetLines.of({ first, last }), EditorView.scrollIntoView(line.from, { y: "center" })],
			selection: EditorSelection.cursor(line.from),
		});
	}, [draftKey, first, last, nonce, commentId]);

	return <div ref={host} className="min-h-0 flex-1 overflow-hidden select-text [&_.cm-editor]:h-full" />;
});
