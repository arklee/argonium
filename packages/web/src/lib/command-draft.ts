/**
 * Put `/<name> ` in front of a draft for the composer's "+" menu. A command already at the start is replaced
 * and the rest of the draft becomes its arguments. An empty name asks for command completion instead: the
 * caret goes into the command already there, or onto a new "/" in front of the draft.
 * `text` is undefined when the draft is left as it is.
 */
export function commandDraft(draft: string, name: string): { text?: string; cursor: number } {
	// "/path/to/x" is prose, not a command: a command name has no further slash.
	const current = /^\/[^\s/]*(?=\s|$)/.exec(draft)?.[0];
	const rest = (current ? draft.slice(current.length) : draft).replace(/^\s+/, "");
	if (!name) {
		if (current) return { cursor: current.length };
		return { text: rest ? `/ ${rest}` : "/", cursor: 1 };
	}
	const text = `/${name} ${rest}`;
	return { text, cursor: text.length };
}
