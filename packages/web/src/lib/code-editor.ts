import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import {
	bracketMatching,
	foldGutter,
	foldKeymap,
	indentOnInput,
	type LanguageSupport,
	StreamLanguage,
	type StreamParser,
	syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { Compartment, EditorState, type Extension, RangeSetBuilder, StateEffect, StateField } from "@codemirror/state";
import {
	crosshairCursor,
	Decoration,
	type DecorationSet,
	drawSelection,
	dropCursor,
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	highlightSpecialChars,
	keymap,
	lineNumbers,
	rectangularSelection,
} from "@codemirror/view";
import { classHighlighter } from "@lezer/highlight";
import { commentLineNumberHandlers, editorComments } from "@/lib/editor-comments";
import { languageFor } from "@/lib/file-links";

/**
 * CodeMirror 6 setup for the side panel's editor (decisions D42, docs/editor.md). Compartments are shared
 * by every editor state, so a state kept in the drafts store can be remounted and reconfigured with the
 * current settings (word wrap, read-only, the save key) without rebuilding it.
 */
export const languageCompartment = new Compartment();
export const wrapCompartment = new Compartment();
export const readOnlyCompartment = new Compartment();
export const commandsCompartment = new Compartment();

/** Lines marked by a file link's anchor (D22): 1-based, inclusive; undefined clears. */
export const setTargetLines = StateEffect.define<{ first: number; last: number } | undefined>();

const targetLine = Decoration.line({ class: "cm-argon-target" });

const targetLines = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, tr) {
		let next = value.map(tr.changes);
		for (const effect of tr.effects) {
			if (!effect.is(setTargetLines)) continue;
			if (!effect.value) {
				next = Decoration.none;
				continue;
			}
			const builder = new RangeSetBuilder<Decoration>();
			const last = Math.min(effect.value.last, tr.state.doc.lines);
			for (let n = Math.max(1, effect.value.first); n <= last; n++) {
				const line = tr.state.doc.line(n);
				builder.add(line.from, line.from, targetLine);
			}
			next = builder.finish();
		}
		return next;
	},
	provide: (field) => EditorView.decorations.from(field),
});

/** Colors come from the app's CSS variables, so the editor follows the theme and its color schemes. */
const argonTheme = EditorView.theme({
	"&": { height: "100%", backgroundColor: "transparent", color: "var(--foreground)" },
	"&.cm-focused": { outline: "none" },
	".cm-scroller": {
		fontFamily: "var(--code-font)",
		fontSize: "var(--code-font-size)",
		lineHeight: "1.25rem",
	},
	".cm-content": { padding: "0.5rem 0", caretColor: "var(--foreground)" },
	".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--foreground)" },
	"&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection":
		{ backgroundColor: "color-mix(in oklab, var(--primary) 22%, transparent)" },
	".cm-gutters": {
		backgroundColor: "var(--background)",
		color: "color-mix(in oklab, var(--muted-foreground) 60%, transparent)",
		border: "none",
	},
	".cm-lineNumbers .cm-gutterElement": { padding: "0 0.25rem 0 0.5rem", minWidth: "1.5rem" },
	".cm-activeLine": { backgroundColor: "color-mix(in oklab, var(--muted) 45%, transparent)" },
	".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--foreground)" },
	".cm-argon-target": { backgroundColor: "color-mix(in oklab, var(--color-amber-500) 15%, transparent)" },
	".cm-foldGutter .cm-gutterElement": { padding: "0 0.125rem", cursor: "pointer" },
	".cm-argon-fold-open": { opacity: 0, transition: "opacity 120ms" },
	".cm-gutters:hover .cm-argon-fold-open": { opacity: 1 },
	".cm-line": { paddingLeft: "0.25rem" },
	".cm-foldPlaceholder": {
		backgroundColor: "var(--muted)",
		border: "none",
		color: "var(--muted-foreground)",
		padding: "0 0.25rem",
	},
	".cm-matchingBracket, &.cm-focused .cm-matchingBracket": {
		backgroundColor: "color-mix(in oklab, var(--primary) 18%, transparent)",
		outline: "1px solid color-mix(in oklab, var(--primary) 40%, transparent)",
	},
	".cm-searchMatch": { backgroundColor: "color-mix(in oklab, var(--color-amber-400) 35%, transparent)" },
	".cm-searchMatch-selected": { backgroundColor: "color-mix(in oklab, var(--color-amber-500) 70%, transparent)" },
	".cm-selectionMatch": { backgroundColor: "color-mix(in oklab, var(--primary) 12%, transparent)" },
	".cm-panels": { backgroundColor: "var(--background)", color: "var(--foreground)" },
	".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
	".cm-panel.cm-search": {
		display: "flex",
		flexWrap: "wrap",
		alignItems: "center",
		gap: "0.25rem",
		padding: "0.25rem 2rem 0.25rem 0.5rem",
		fontFamily: "inherit",
		fontSize: "calc(var(--ui-font-size) - 1px)",
		backgroundColor: "color-mix(in oklab, var(--muted) 30%, transparent)",
	},
	".cm-panel.cm-search br": { flexBasis: "100%", height: "0" },
	".cm-panel.cm-search label": { display: "inline-flex", alignItems: "center", gap: "0.25rem", fontSize: "inherit" },
	".cm-textfield": {
		height: "1.5rem",
		minWidth: "8rem",
		borderRadius: "0.25rem",
		border: "1px solid var(--border)",
		backgroundColor: "var(--background)",
		color: "var(--foreground)",
		padding: "0 0.5rem",
		fontSize: "inherit",
		outline: "none",
	},
	".cm-textfield:focus": { boxShadow: "0 0 0 1px var(--ring)" },
	".cm-button": {
		height: "1.5rem",
		borderRadius: "0.25rem",
		border: "none",
		backgroundImage: "none",
		backgroundColor: "transparent",
		color: "var(--muted-foreground)",
		padding: "0 0.5rem",
		fontSize: "inherit",
		textTransform: "none",
	},
	".cm-button:hover": { backgroundColor: "var(--muted)", color: "var(--foreground)" },
	".cm-panel.cm-search [name=close]": {
		top: "0.25rem",
		right: "0.5rem",
		fontSize: "1rem",
		color: "var(--muted-foreground)",
		cursor: "pointer",
	},
	".cm-tooltip": {
		backgroundColor: "var(--popover)",
		color: "var(--popover-foreground)",
		border: "1px solid var(--border)",
		borderRadius: "0.375rem",
	},
	".cm-tooltip-autocomplete > ul > li[aria-selected]": {
		backgroundColor: "var(--accent)",
		color: "var(--accent-foreground)",
	},
});

/** What an editor needs from the panel: reconfigured on every mount. */
export interface EditorCommands {
	save?: () => void;
	phrases?: Record<string, string>;
}

export function commandsExtension(commands: EditorCommands): Extension {
	return [
		commands.phrases ? EditorState.phrases.of(commands.phrases) : [],
		commands.save
			? keymap.of([
					{
						key: "Mod-s",
						preventDefault: true,
						run: () => {
							commands.save?.();
							return true;
						},
					},
				])
			: [],
	];
}

export function wrapExtension(wrap: boolean): Extension {
	return wrap ? EditorView.lineWrapping : [];
}

export function readOnlyExtension(readOnly: boolean): Extension {
	return [EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly)];
}

export function createEditorState(
	doc: string,
	options: { wrap: boolean; readOnly: boolean; commands: EditorCommands },
): EditorState {
	return EditorState.create({
		doc,
		extensions: [
			lineNumbers({ domEventHandlers: commentLineNumberHandlers }),
			editorComments,
			highlightActiveLineGutter(),
			highlightSpecialChars(),
			history(),
			foldGutter({
				markerDOM(open) {
					const span = document.createElement("span");
					span.className = open ? "cm-argon-fold-open" : "cm-argon-fold-closed";
					span.textContent = open ? "⌄" : "›";
					return span;
				},
			}),
			drawSelection(),
			dropCursor(),
			EditorState.allowMultipleSelections.of(true),
			indentOnInput(),
			syntaxHighlighting(classHighlighter),
			bracketMatching(),
			closeBrackets(),
			autocompletion({ activateOnTyping: false }),
			rectangularSelection(),
			crosshairCursor(),
			highlightActiveLine(),
			highlightSelectionMatches(),
			search({ top: true }),
			// The save key goes first so it wins over anything else bound to Mod-s.
			commandsCompartment.of(commandsExtension(options.commands)),
			keymap.of([
				...closeBracketsKeymap,
				...defaultKeymap,
				...searchKeymap,
				...historyKeymap,
				...foldKeymap,
				...completionKeymap,
				indentWithTab,
			]),
			languageCompartment.of([]),
			wrapCompartment.of(wrapExtension(options.wrap)),
			readOnlyCompartment.of(readOnlyExtension(options.readOnly)),
			targetLines,
			argonTheme,
		],
	});
}

const legacy = (load: () => Promise<StreamParser<unknown>>) => async () => StreamLanguage.define(await load());

/** Language packages by the highlighting names of `languageFor`, loaded on demand. */
const LANGUAGES: Record<string, () => Promise<LanguageSupport | StreamLanguage<unknown>>> = {
	javascript: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
	jsx: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true })),
	typescript: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ typescript: true })),
	tsx: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ jsx: true, typescript: true })),
	js: () => import("@codemirror/lang-javascript").then((m) => m.javascript()),
	ts: () => import("@codemirror/lang-javascript").then((m) => m.javascript({ typescript: true })),
	json: () => import("@codemirror/lang-json").then((m) => m.json()),
	json5: () => import("@codemirror/lang-json").then((m) => m.json()),
	htm: () => import("@codemirror/lang-html").then((m) => m.html()),
	yml: () => import("@codemirror/lang-yaml").then((m) => m.yaml()),
	jsonc: () => import("@codemirror/lang-json").then((m) => m.json()),
	css: () => import("@codemirror/lang-css").then((m) => m.css()),
	scss: () => import("@codemirror/lang-css").then((m) => m.css()),
	less: () => import("@codemirror/lang-css").then((m) => m.css()),
	html: () => import("@codemirror/lang-html").then((m) => m.html()),
	vue: () => import("@codemirror/lang-html").then((m) => m.html()),
	svelte: () => import("@codemirror/lang-html").then((m) => m.html()),
	markdown: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
	mdx: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
	md: () => import("@codemirror/lang-markdown").then((m) => m.markdown()),
	python: () => import("@codemirror/lang-python").then((m) => m.python()),
	py: () => import("@codemirror/lang-python").then((m) => m.python()),
	rust: () => import("@codemirror/lang-rust").then((m) => m.rust()),
	rs: () => import("@codemirror/lang-rust").then((m) => m.rust()),
	go: () => import("@codemirror/lang-go").then((m) => m.go()),
	yaml: () => import("@codemirror/lang-yaml").then((m) => m.yaml()),
	sql: () => import("@codemirror/lang-sql").then((m) => m.sql()),
	xml: () => import("@codemirror/lang-xml").then((m) => m.xml()),
	svg: () => import("@codemirror/lang-xml").then((m) => m.xml()),
	c: () => import("@codemirror/lang-cpp").then((m) => m.cpp()),
	cpp: () => import("@codemirror/lang-cpp").then((m) => m.cpp()),
	java: () => import("@codemirror/lang-java").then((m) => m.java()),
	shellscript: legacy(() => import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell)),
	toml: legacy(() => import("@codemirror/legacy-modes/mode/toml").then((m) => m.toml)),
	docker: legacy(() => import("@codemirror/legacy-modes/mode/dockerfile").then((m) => m.dockerFile)),
	ruby: legacy(() => import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby)),
	rb: legacy(() => import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby)),
	lua: legacy(() => import("@codemirror/legacy-modes/mode/lua").then((m) => m.lua)),
	swift: legacy(() => import("@codemirror/legacy-modes/mode/swift").then((m) => m.swift)),
	kotlin: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.kotlin)),
	kt: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.kotlin)),
	csharp: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.csharp)),
	cs: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.csharp)),
	scala: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.scala)),
	make: legacy(() => import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell)),
	ini: legacy(() => import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties)),
	properties: legacy(() => import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties)),
	dotenv: legacy(() => import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties)),
	diff: legacy(() => import("@codemirror/legacy-modes/mode/diff").then((m) => m.diff)),
	patch: legacy(() => import("@codemirror/legacy-modes/mode/diff").then((m) => m.diff)),
	powershell: legacy(() => import("@codemirror/legacy-modes/mode/powershell").then((m) => m.powerShell)),
	ps1: legacy(() => import("@codemirror/legacy-modes/mode/powershell").then((m) => m.powerShell)),
	perl: legacy(() => import("@codemirror/legacy-modes/mode/perl").then((m) => m.perl)),
	r: legacy(() => import("@codemirror/legacy-modes/mode/r").then((m) => m.r)),
	nginx: legacy(() => import("@codemirror/legacy-modes/mode/nginx").then((m) => m.nginx)),
	protobuf: legacy(() => import("@codemirror/legacy-modes/mode/protobuf").then((m) => m.protobuf)),
	proto: legacy(() => import("@codemirror/legacy-modes/mode/protobuf").then((m) => m.protobuf)),
	haskell: legacy(() => import("@codemirror/legacy-modes/mode/haskell").then((m) => m.haskell)),
	hs: legacy(() => import("@codemirror/legacy-modes/mode/haskell").then((m) => m.haskell)),
	clojure: legacy(() => import("@codemirror/legacy-modes/mode/clojure").then((m) => m.clojure)),
	elixir: legacy(() => import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby)),
	erlang: legacy(() => import("@codemirror/legacy-modes/mode/erlang").then((m) => m.erlang)),
	groovy: legacy(() => import("@codemirror/legacy-modes/mode/groovy").then((m) => m.groovy)),
	julia: legacy(() => import("@codemirror/legacy-modes/mode/julia").then((m) => m.julia)),
	dart: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.dart)),
	objc: legacy(() => import("@codemirror/legacy-modes/mode/clike").then((m) => m.objectiveC)),
};

/** The language support for a file, or undefined for plain text (unknown or failed to load). */
export async function loadLanguage(path: string): Promise<Extension | undefined> {
	const name = languageFor(path, (language) => Object.hasOwn(LANGUAGES, language));
	const load = name ? LANGUAGES[name] : undefined;
	if (!load) return undefined;
	try {
		return await load();
	} catch {
		return undefined;
	}
}

/** A read-only, wrapped view in the editor's look (the conflict comparison). */
export function viewerExtensions(): Extension[] {
	return [
		lineNumbers(),
		highlightSpecialChars(),
		syntaxHighlighting(classHighlighter),
		EditorView.lineWrapping,
		readOnlyExtension(true),
		argonTheme,
	];
}
