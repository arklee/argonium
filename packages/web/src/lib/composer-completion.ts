/** Positions and selection are CodeMirror offsets, with one character per line break. */
export function textEdit(from: number, to: number, text: string, caretOffset = 0) {
	const insert = text.replace(/\r\n?/g, "\n");
	return { changes: { from, to, insert }, selection: { anchor: from + insert.length + caretOffset } };
}

export type ComposerEdit = ReturnType<typeof textEdit>;

export interface Suggestion {
	key: string;
	label: string;
	description?: string;
	badge?: string;
	kind: "command" | "argument" | "file" | "mention";
	edit: ComposerEdit;
}

export function editedText(text: string, { changes: { from, to, insert } }: ComposerEdit) {
	return text.slice(0, from) + insert + text.slice(to);
}

/** Only replace the mention token, not closing punctuation, whitespace or subsequent lines. */
export function mentionAtCursor(text: string, cursor: number) {
	const match = /(?:^|[\s(["'])@([A-Za-z0-9][\w.-]*)?$/.exec(text.slice(0, cursor));
	if (!match) return;
	const query = match[1] ?? "";
	const from = cursor - query.length - 1;
	const suffix = /^[\w.-]*[\w-]/.exec(text.slice(cursor))?.[0] ?? "";
	const to = cursor + suffix.length;
	return {
		query,
		atStart: from === 0,
		edit: (name: string) => textEdit(from, to, `@${name}${to === text.length ? " " : ""}`, text[to] === " " ? 1 : 0),
	};
}
