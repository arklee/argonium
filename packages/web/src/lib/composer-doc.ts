/**
 * The composer's document model on CodeMirror 6 (decisions D42).
 *
 * The editor text is the marker form itself: a large paste stands as its marker (`[paste #1 +12 lines]`) and an
 * inline file as its `@ref`. Which ranges are tags (and what they carry) lives in `composerTags`, a range set
 * mapped through every change, so a marker the user types by hand stays plain text. Tags are atomic: the view
 * draws them as pills, and an edit that cuts into one drops it.
 */

import { invertedEffects } from "@codemirror/commands";
import {
	type ChangeSpec,
	type EditorState,
	RangeSet,
	RangeValue,
	StateEffect,
	StateField,
	type Transaction,
} from "@codemirror/state";
import { type FileAttachment, type FileAttachmentSource, fileReference } from "@/lib/file-attachments";
import type { Paste } from "@/lib/pastes";

export interface ComposerPasteAttr {
	id: number;
	text: string;
	marker: string;
}

export interface ComposerFileAttr {
	id: string;
	name: string;
	ref: string;
	openPath: string;
	isDir: boolean;
	source: FileAttachmentSource;
}

export type ComposerTag = ({ kind: "paste" } & ComposerPasteAttr) | ({ kind: "file" } & ComposerFileAttr);

/** A tag at `[from, to)` of some text. */
export interface PlacedTag {
	from: number;
	to: number;
	tag: ComposerTag;
}

/** The text a tag stands as in the document. */
export function tagToken(tag: ComposerTag): string {
	return tag.kind === "paste" ? tag.marker : fileReference(tag.ref, tag.isDir);
}

/** What a tag becomes in the prompt sent to the model. */
export function tagExpansion(tag: ComposerTag): string {
	return tag.kind === "paste" ? tag.text : fileReference(tag.ref, tag.isDir);
}

export function pasteTag(paste: Paste): ComposerTag {
	return { kind: "paste", id: paste.id, text: paste.text, marker: paste.marker };
}

export function fileTag(
	file: Pick<FileAttachment, "id" | "name" | "ref" | "openPath" | "isDir" | "source">,
): ComposerTag {
	return {
		kind: "file",
		id: file.id,
		name: file.name,
		ref: file.ref,
		openPath: file.openPath,
		isDir: file.isDir,
		source: file.source,
	};
}

/**
 * Find the tags in marker-form `text`: every occurrence of an active paste's marker and of a ready file's `@ref`,
 * scanning left to right and preferring the longer token where two start at the same offset.
 */
export function buildComposerDoc(
	text: string,
	pastes: readonly Paste[],
	files: readonly FileAttachment[] = [],
): { text: string; tags: PlacedTag[] } {
	// Normalize before locating tags: CodeMirror counts CRLF as one document position.
	text = text.replace(/\r\n?/g, "\n");
	const candidates: ComposerTag[] = [
		...pastes.map(pasteTag),
		...files.filter((f) => f.status === "ready" && f.ref.length > 0).map(fileTag),
	];
	const tags: PlacedTag[] = [];
	let pos = 0;
	while (pos < text.length && candidates.length > 0) {
		let best: PlacedTag | undefined;
		for (const tag of candidates) {
			const token = tagToken(tag);
			if (!token) continue;
			const at = text.indexOf(token, pos);
			if (at === -1) continue;
			if (!best || at < best.from || (at === best.from && token.length > best.to - best.from)) {
				best = { from: at, to: at + token.length, tag };
			}
		}
		if (!best) break;
		tags.push(best);
		pos = best.to;
	}
	return { text, tags };
}

export interface SerializedComposerDoc {
	text: string;
	expanded: string;
	pastes: Paste[];
	files: FileAttachment[];
}

/** Marker-form text, the expanded prompt, and the pastes and files of `text` with `tags` (sorted, non-overlapping). */
export function serializeComposerDoc(text: string, tags: readonly PlacedTag[]): SerializedComposerDoc {
	let expanded = "";
	let pos = 0;
	const pastes: Paste[] = [];
	const files: FileAttachment[] = [];
	const seenPastes = new Set<number>();
	const seenFiles = new Set<string>();
	for (const { from, to, tag } of tags) {
		expanded += text.slice(pos, from) + tagExpansion(tag);
		pos = to;
		if (tag.kind === "paste") {
			if (!seenPastes.has(tag.id)) {
				seenPastes.add(tag.id);
				pastes.push({ id: tag.id, text: tag.text, marker: tag.marker });
			}
		} else if (tag.id && !seenFiles.has(tag.id)) {
			seenFiles.add(tag.id);
			files.push({
				id: tag.id,
				name: tag.name,
				ref: tag.ref,
				openPath: tag.openPath || tag.ref,
				isDir: tag.isDir,
				source: tag.source,
				status: "ready",
			});
		}
	}
	expanded += text.slice(pos);
	return { text, expanded, pastes, files };
}

class TagValue extends RangeValue {
	// Text typed right before or after a tag stays outside it.
	override startSide = 1;
	override endSide = -1;
	constructor(readonly tag: ComposerTag) {
		super();
	}
	override eq(other: RangeValue): boolean {
		return other instanceof TagValue && other.tag === this.tag;
	}
}

/** Mark ranges of the new document as tags (positions are in the document after the transaction's changes). */
export const addTags = StateEffect.define<PlacedTag[]>({
	map: (tags, mapping) =>
		tags
			.map(({ from, to, tag }) => ({ from: mapping.mapPos(from, 1), to: mapping.mapPos(to, -1), tag }))
			.filter((t) => t.from < t.to),
});

function toRangeSet(tags: readonly PlacedTag[]): RangeSet<TagValue> {
	return RangeSet.of(
		tags.map(({ from, to, tag }) => new TagValue(tag).range(from, to)),
		true,
	);
}

export const composerTags = StateField.define<RangeSet<TagValue>>({
	create: () => RangeSet.empty,
	update(value, tr) {
		let tags = value.map(tr.changes);
		const added = tr.effects.filter((e) => e.is(addTags)).flatMap((e) => e.value as PlacedTag[]);
		if (added.length > 0) {
			const fresh = toRangeSet(added);
			// A new tag replaces any old one it overlaps.
			tags = tags.update({
				filter: (from, to) => {
					let clash = false;
					fresh.between(from, to, (f, t) => {
						if (f < to && t > from) clash = true;
					});
					return !clash;
				},
				add: added.map(({ from, to, tag }) => new TagValue(tag).range(from, to)),
				sort: true,
			});
		}
		if (!tr.docChanged && added.length === 0) return tags;
		// Drop a tag whose text no longer is its token (an edit cut into it).
		const doc = tr.state.doc;
		return tags.update({ filter: (from, to, value) => doc.sliceString(from, to) === tagToken(value.tag) });
	},
});

/** Undo / redo bring tags back with the text they stood on. */
const restoreTags = invertedEffects.of((tr: Transaction) => {
	if (!tr.docChanged) return [];
	const lost: PlacedTag[] = [];
	const after = tr.state.field(composerTags);
	tr.startState.field(composerTags).between(0, tr.startState.doc.length, (from, to, value) => {
		let kept = false;
		const start = tr.changes.mapPos(from, 1);
		after.between(start, start, (f, _t, v) => {
			if (f === start && v.tag === value.tag) kept = true;
		});
		if (!kept) lost.push({ from, to, tag: value.tag });
	});
	return lost.length > 0 ? [addTags.of(lost)] : [];
});

/** The composer's tag state, starting with `initial` tags. */
export function composerDocExtension(initial: readonly PlacedTag[] = []) {
	return [composerTags.init(() => toRangeSet(initial)), restoreTags];
}

/** The tags of `state` (or of `[from, to)` of it, relative to `from`), sorted. */
export function getTags(state: EditorState, from = 0, to = state.doc.length): PlacedTag[] {
	const out: PlacedTag[] = [];
	state.field(composerTags).between(from, to, (f, t, value) => {
		if (f >= from && t <= to) out.push({ from: f - from, to: t - from, tag: value.tag });
	});
	return out;
}

export function serializeState(state: EditorState): SerializedComposerDoc {
	return serializeComposerDoc(state.doc.toString(), getTags(state));
}

/** A transaction spec that replaces `[from, to)` with `text` carrying `tags` (offsets relative to `text`). */
export function insertWithTags(
	from: number,
	to: number,
	text: string,
	tags: readonly PlacedTag[],
): { changes: ChangeSpec; effects: StateEffect<PlacedTag[]>[] } {
	return {
		changes: { from, to, insert: text },
		effects:
			tags.length > 0 ? [addTags.of(tags.map((t) => ({ from: t.from + from, to: t.to + from, tag: t.tag })))] : [],
	};
}
