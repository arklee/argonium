import type { FileNavigation } from "@/gui/adapters/file-navigation";

const FILE_LINK_RE =
	/(?<![\w:/-])((?:\/|~\/|\.\.?\/)?(?:[\w.-]+\/)*[\w.-]+\.[A-Za-z0-9]{1,10}(?::\d+(?::\d+)?)?)(?![\w/-])/g;

/** xterm may activate this link much later. Never look up a different target on click. */
export function terminalFileLinks(line: string, y: number, files: FileNavigation) {
	const links = [];
	for (const match of line.matchAll(FILE_LINK_RE)) {
		const text = match[1];
		if (!text) continue;
		const x = match.index + 1;
		links.push({
			range: { start: { x, y }, end: { x: x + text.length - 1, y } },
			text,
			activate() {
				files.open({ target: text });
			},
		});
	}
	return links.length ? links : undefined;
}
