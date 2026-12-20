import { Compartment, type EditorState, Facet, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import {
	Decoration,
	type DecorationSet,
	EditorView,
	GutterMarker,
	gutterLineClass,
	ViewPlugin,
	type ViewUpdate,
	WidgetType,
} from "@codemirror/view";

/**
 * Review comments in the side panel's editor (decisions D42 phase two). The review-comments store owns the
 * comments; an editor state keeps where each one sits as positions mapped through every change, so a comment
 * stays on its lines while the buffer is edited (by the user or by a reload from disk). The panel reads the
 * lines back with `commentLines` and renders each comment's box (React) into a block widget.
 */

export interface EditorCommentSpec {
	id: string;
	startLine: number;
	endLine: number;
}

/** What the panel provides: reconfigured through `commentsCompartment` on every mount. */
export interface CommentActions {
	/** Start a comment on lines `startLine`–`endLine` (1-based, inclusive). */
	add(startLine: number, endLine: number): void;
	/** Render the box of comment `id` into `dom`; returns the cleanup. `remeasure` after its height changes. */
	render(dom: HTMLElement, id: string, remeasure: () => void): () => void;
}

export const commentsCompartment = new Compartment();

const commentActions = Facet.define<CommentActions, CommentActions | undefined>({ combine: (values) => values[0] });

export function commentsExtension(actions: CommentActions | undefined) {
	return actions ? commentActions.of(actions) : [];
}

/** The comments the buffer shows: ids it already places keep their mapped positions; new ids start at their lines. */
export const setEditorComments = StateEffect.define<EditorCommentSpec[]>();

/** Whether inline comment boxes are shown (line highlights and gutter dots stay either way). */
export const setCommentsVisible = StateEffect.define<boolean>();

const commentsVisible = StateField.define<boolean>({
	create: () => true,
	update(value, tr) {
		for (const effect of tr.effects) {
			if (effect.is(setCommentsVisible)) return effect.value;
		}
		return value;
	},
});

export function commentsAreVisible(state: EditorState): boolean {
	return state.field(commentsVisible, false) ?? true;
}

interface Anchor {
	id: string;
	/** Positions inside the first and last line. */
	from: number;
	to: number;
}

function anchorFor(state: EditorState, spec: EditorCommentSpec): Anchor {
	const lines = state.doc.lines;
	const first = Math.min(Math.max(spec.startLine, 1), lines);
	const last = Math.min(Math.max(spec.endLine, first), lines);
	return { id: spec.id, from: state.doc.line(first).from, to: state.doc.line(last).from };
}

const anchors = StateField.define<Anchor[]>({
	create: () => [],
	update(value, tr) {
		let next = value;
		if (tr.docChanged) {
			next = value.map((a) => {
				const from = tr.changes.mapPos(a.from, 1);
				return { id: a.id, from, to: Math.max(from, tr.changes.mapPos(a.to, 1)) };
			});
		}
		for (const effect of tr.effects) {
			if (!effect.is(setEditorComments)) continue;
			const known = new Map(next.map((a) => [a.id, a]));
			next = effect.value.map((spec) => known.get(spec.id) ?? anchorFor(tr.state, spec));
		}
		return next;
	},
});

/** Where the buffer's comments are now. */
export function commentLines(state: EditorState): EditorCommentSpec[] {
	const field = state.field(anchors, false);
	if (!field) return [];
	return field.map((a) => ({
		id: a.id,
		startLine: state.doc.lineAt(a.from).number,
		endLine: state.doc.lineAt(a.to).number,
	}));
}

/** The text of lines `startLine`–`endLine`. */
export function linesText(state: EditorState, startLine: number, endLine: number): string {
	const doc = state.doc;
	const first = Math.min(Math.max(startLine, 1), doc.lines);
	const last = Math.min(Math.max(endLine, first), doc.lines);
	return doc.sliceString(doc.line(first).from, doc.line(last).to);
}

/** Lines the main selection covers; a selection ending at a line start leaves that line out. */
export function selectedLines(state: EditorState): { startLine: number; endLine: number } {
	const { from, to } = state.selection.main;
	const startLine = state.doc.lineAt(from).number;
	const end = state.doc.lineAt(to);
	const endLine = to > from && to === end.from && end.number > startLine ? end.number - 1 : end.number;
	return { startLine, endLine };
}

const cleanups = new WeakMap<HTMLElement, () => void>();

class CommentWidget extends WidgetType {
	constructor(readonly id: string) {
		super();
	}
	override eq(other: CommentWidget) {
		return other.id === this.id;
	}
	toDOM(view: EditorView) {
		const dom = document.createElement("div");
		dom.className = "cm-argon-comment";
		const actions = view.state.facet(commentActions);
		if (actions)
			cleanups.set(
				dom,
				actions.render(dom, this.id, () => view.requestMeasure()),
			);
		return dom;
	}
	override destroy(dom: HTMLElement) {
		cleanups.get(dom)?.();
		cleanups.delete(dom);
	}
	override get estimatedHeight() {
		return 64;
	}
	override ignoreEvent() {
		return true;
	}
}

const commentedLine = Decoration.line({ class: "cm-argon-commented" });

const decorations = EditorView.decorations.compute([anchors, commentsVisible], (state): DecorationSet => {
	const builder = new RangeSetBuilder<Decoration>();
	const items: { pos: number; deco: Decoration }[] = [];
	const visible = state.field(commentsVisible);
	for (const a of state.field(anchors)) {
		const first = state.doc.lineAt(a.from).number;
		const last = state.doc.lineAt(a.to);
		for (let n = first; n <= last.number; n++) items.push({ pos: state.doc.line(n).from, deco: commentedLine });
		if (visible) {
			items.push({
				pos: last.to,
				deco: Decoration.widget({ widget: new CommentWidget(a.id), block: true, side: 1 }),
			});
		}
	}
	// Line decorations before widgets at the same position, as RangeSetBuilder wants them sorted.
	items.sort((x, y) => x.pos - y.pos || x.deco.startSide - y.deco.startSide);
	for (const item of items) builder.add(item.pos, item.pos, item.deco);
	return builder.finish();
});

class CommentedLineGutterMarker extends GutterMarker {
	override elementClass = "cm-argon-commented-gutter";
}
const commentedLineGutterMarker = new CommentedLineGutterMarker();

const commentedGutterClass = gutterLineClass.compute([anchors], (state) => {
	const builder = new RangeSetBuilder<GutterMarker>();
	const positions = new Set<number>();
	for (const a of state.field(anchors)) {
		positions.add(state.doc.lineAt(a.from).from);
	}
	for (const pos of Array.from(positions).sort((x, y) => x - y)) {
		builder.add(pos, pos, commentedLineGutterMarker);
	}
	return builder.finish();
});

export const commentLineNumberHandlers = {
	mousedown(view: EditorView, line: { from: number }, event: Event) {
		const actions = view.state.facet(commentActions);
		if (!actions || (event as MouseEvent).button !== 0) return false;
		const clicked = view.state.doc.lineAt(line.from).number;
		const selection = selectedLines(view.state);
		const head = view.state.doc.lineAt(view.state.selection.main.head).number;
		if ((event as MouseEvent).shiftKey) {
			actions.add(Math.min(head, clicked), Math.max(head, clicked));
		} else if (
			selection.endLine > selection.startLine &&
			clicked >= selection.startLine &&
			clicked <= selection.endLine
		) {
			actions.add(selection.startLine, selection.endLine);
		} else {
			actions.add(clicked, clicked);
		}
		return true;
	},
};

const commentViewport = ViewPlugin.fromClass(
	class {
		private observer: ResizeObserver;
		constructor(private view: EditorView) {
			this.sync();
			this.observer = new ResizeObserver(() => this.sync());
			this.observer.observe(view.scrollDOM);
		}
		update(update: ViewUpdate) {
			if (update.geometryChanged) this.sync();
		}
		sync() {
			const gutterWidth = this.view.dom.querySelector(".cm-gutters")?.getBoundingClientRect().width ?? 0;
			const commentWidth = Math.max(220, Math.floor(this.view.scrollDOM.clientWidth - gutterWidth));
			// On the outer element: CodeMirror owns the content element's style attribute (tab-size) and
			// watches it for mutations; the variables inherit down to the comment widgets either way.
			this.view.dom.style.setProperty("--cm-argon-gutter-width", `${gutterWidth}px`);
			this.view.dom.style.setProperty("--cm-argon-comment-width", `${commentWidth}px`);
		}
		destroy() {
			this.observer.disconnect();
		}
	},
);

const commentsTheme = EditorView.theme({
	".cm-lineNumbers .cm-gutterElement": {
		position: "relative",
		cursor: "pointer",
	},
	".cm-lineNumbers .cm-gutterElement.cm-argon-commented-gutter::before": {
		content: '""',
		position: "absolute",
		left: "2px",
		top: "50%",
		transform: "translateY(-50%)",
		width: "0.3rem",
		height: "0.3rem",
		borderRadius: "9999px",
		backgroundColor: "var(--primary)",
	},
	".cm-lineNumbers .cm-gutterElement:hover": {
		color: "transparent",
	},
	".cm-lineNumbers .cm-gutterElement.cm-argon-commented-gutter:hover::before": {
		display: "none",
	},
	".cm-lineNumbers .cm-gutterElement:hover::after": {
		content: '"+"',
		position: "absolute",
		left: "50%",
		top: "50%",
		transform: "translate(-50%, -50%)",
		display: "flex",
		alignItems: "center",
		justifyContent: "center",
		width: "0.95rem",
		height: "0.95rem",
		borderRadius: "0.25rem",
		border: "1px solid var(--border)",
		backgroundColor: "var(--muted)",
		color: "var(--foreground)",
		fontSize: "calc(var(--ui-font-size) - 1px)",
		fontWeight: "500",
		lineHeight: "1",
	},
	".cm-argon-commented": { backgroundColor: "color-mix(in oklab, var(--primary) 8%, transparent)" },
	".cm-argon-comment": {
		position: "sticky",
		left: "var(--cm-argon-gutter-width, 0px)",
		width: "var(--cm-argon-comment-width, 100%)",
		maxWidth: "100%",
		boxSizing: "border-box",
		padding: "0.375rem 0.75rem 0.5rem 0.5rem",
		fontFamily: "var(--font-sans)",
		fontSize: "var(--ui-font-size)",
		lineHeight: "1.4",
		whiteSpace: "normal",
	},
});

/** The static part, in every editor state; the actions come from `commentsCompartment`. */
export const editorComments = [
	commentsCompartment.of([]),
	anchors,
	commentsVisible,
	decorations,
	commentedGutterClass,
	commentViewport,
	commentsTheme,
];
