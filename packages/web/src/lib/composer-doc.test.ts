import { history, redo, undo } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { editedText, mentionAtCursor, textEdit } from "@/lib/composer-completion";
import {
	buildComposerDoc,
	composerDocExtension,
	getTags,
	insertWithTags,
	serializeComposerDoc,
	serializeState,
} from "@/lib/composer-doc";
import type { FileAttachment } from "@/lib/file-attachments";
import type { Paste } from "@/lib/pastes";

const pastes: Paste[] = [
	{ id: 1, text: "line 1\nline 2", marker: "[paste #1 +2 lines]" },
	{ id: 2, text: "long body", marker: "[paste #2 9 chars]" },
];

function stateOf(text: string, ps: readonly Paste[] = [], files: readonly FileAttachment[] = []) {
	const doc = buildComposerDoc(text, ps, files);
	return EditorState.create({ doc: doc.text, extensions: [composerDocExtension(doc.tags), history()] });
}

describe("composer-doc", () => {
	it("uses CodeMirror offsets for CRLF insertions and tags after line breaks", () => {
		const state = stateOf("a\r\n[paste #2 9 chars]", pastes);
		expect(serializeState(state).expanded).toBe("a\nlong body");
		const end = state.doc.length;
		const next = state.update(textEdit(end, end, "b\r\nc")).state;
		expect(next.selection.main.head).toBe(next.doc.length);
		expect(serializeState(next).expanded).toBe("a\nlong bodyb\nc");
	});

	it("completes a mention without replacing pasted content or inline file tags", () => {
		const file: FileAttachment = {
			id: "f",
			name: "a.ts",
			ref: "a.ts",
			openPath: "/a.ts",
			isDir: false,
			source: "workspace",
			status: "ready",
		};
		const text = "[paste #2 9 chars] ask (@rev)\n  @a.ts";
		const state = stateOf(text, pastes, [file]);
		const edit = mentionAtCursor(text, text.indexOf(")"))!.edit("reviewer");
		const next = state.update(edit).state;
		expect(serializeState(next)).toMatchObject({
			expanded: "long body ask (@reviewer)\n  @a.ts",
			pastes: [pastes[1]],
			files: [file],
		});
		expect(next.selection.main.head).toBe(next.doc.toString().indexOf(")"));
	});

	it.each([
		["@re", 3, true, "@reviewer "],
		[" @re\n    details", 4, false, " @reviewer\n    details"],
		["(@rev)", 5, false, "(@reviewer)"],
		["@review. Next", 3, true, "@reviewer. Next"],
		["@re  more", 3, true, "@reviewer  more"],
	])("preserves surrounding text and reports atStart for %s", (text, cursor, atStart, expected) => {
		const match = mentionAtCursor(text, cursor)!;
		expect(match.atStart).toBe(atStart);
		expect(editedText(text, match.edit("reviewer"))).toBe(expected);
	});

	it("round-trips plain multi-line text", () => {
		const doc = buildComposerDoc("hello\n\nworld", []);
		expect(doc.tags).toEqual([]);
		expect(serializeComposerDoc(doc.text, doc.tags)).toEqual({
			text: "hello\n\nworld",
			expanded: "hello\n\nworld",
			pastes: [],
			files: [],
		});
	});

	it("round-trips paste tags and expands them for sending", () => {
		const doc = buildComposerDoc("check [paste #1 +2 lines]\nand [paste #2 9 chars]!", pastes);
		expect(serializeComposerDoc(doc.text, doc.tags)).toEqual({
			text: "check [paste #1 +2 lines]\nand [paste #2 9 chars]!",
			expanded: "check line 1\nline 2\nand long body!",
			pastes,
			files: [],
		});
	});

	it("round-trips inline file tags mixed with text and paste tags", () => {
		const files: FileAttachment[] = [
			{
				id: "f1",
				name: "app.ts",
				ref: "src/app.ts",
				openPath: "src/app.ts",
				isDir: false,
				source: "workspace",
				status: "ready",
			},
			{
				id: "f2",
				name: "my file.ts",
				ref: "dir/my file.ts",
				openPath: "dir/my file.ts",
				isDir: false,
				source: "upload",
				status: "ready",
			},
		];
		const text = 'compare @src/app.ts with @"dir/my file.ts" using [paste #1 +2 lines]';
		const doc = buildComposerDoc(text, pastes.slice(0, 1), files);
		expect(serializeComposerDoc(doc.text, doc.tags)).toEqual({
			text,
			expanded: 'compare @src/app.ts with @"dir/my file.ts" using line 1\nline 2',
			pastes: pastes.slice(0, 1),
			files,
		});
	});

	it("maps tags through edits and leaves a hand-typed marker as text", () => {
		let state = stateOf("a [paste #1 +2 lines]", pastes);
		state = state.update({ changes: { from: 0, insert: "xx " } }).state;
		state = state.update({ changes: { from: state.doc.length, insert: " [paste #1 +2 lines]" } }).state;
		expect(getTags(state).map((t) => [t.from, t.to])).toEqual([[5, 24]]);
		expect(serializeState(state).expanded).toBe("xx a line 1\nline 2 [paste #1 +2 lines]");
	});

	it("drops a tag an edit cuts into", () => {
		let state = stateOf("[paste #2 9 chars]", pastes);
		state = state.update({ changes: { from: 3, to: 4 } }).state;
		expect(getTags(state)).toEqual([]);
		expect(serializeState(state).pastes).toEqual([]);
	});

	it("brings a deleted tag back on undo and removes it again on redo", () => {
		let state = stateOf("hi [paste #2 9 chars]", pastes);
		state = state.update({ changes: { from: 3, to: state.doc.length }, userEvent: "delete" }).state;
		expect(getTags(state)).toEqual([]);
		const run = (cmd: typeof undo) => {
			let next = state;
			cmd({ state, dispatch: (tr) => (next = tr.state) });
			state = next;
		};
		run(undo);
		expect(serializeState(state).expanded).toBe("hi long body");
		run(redo);
		expect(state.doc.toString()).toBe("hi ");
		expect(getTags(state)).toEqual([]);
	});

	it("inserts text carrying tags at an offset", () => {
		let state = stateOf("ab");
		const marker = "[paste #2 9 chars]";
		state = state.update(
			insertWithTags(1, 1, marker, [{ from: 0, to: marker.length, tag: { kind: "paste", ...pastes[1]! } }]),
		).state;
		expect(serializeState(state).expanded).toBe("along bodyb");
	});

	it("removes an inserted tag on undo and restores it on redo", () => {
		let state = stateOf("ab");
		const marker = "[paste #2 9 chars]";
		state = state.update(
			insertWithTags(1, 1, marker, [{ from: 0, to: marker.length, tag: { kind: "paste", ...pastes[1]! } }]),
		).state;
		expect(getTags(state)).toHaveLength(1);
		const run = (cmd: typeof undo) => {
			let next = state;
			cmd({ state, dispatch: (tr) => (next = tr.state) });
			state = next;
		};
		run(undo);
		expect(state.doc.toString()).toBe("ab");
		expect(getTags(state)).toEqual([]);
		run(redo);
		expect(serializeState(state).expanded).toBe("along bodyb");
		expect(getTags(state)).toHaveLength(1);
	});
});
