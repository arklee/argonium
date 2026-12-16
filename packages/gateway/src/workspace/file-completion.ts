/**
 * `@file` completion, delegated to pi-tui's CombinedAutocompleteProvider so matching, quoting and directory handling
 * are those of pi's editor. It searches with `fd`; without fd, a name typed after `@` is matched against the
 * directory's file listing instead (the one `fs.findFiles` uses), and paths are completed one directory at a time.
 */

import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CompletionItem } from "@argonium/shared";
import { CombinedAutocompleteProvider } from "@earendil-works/pi-tui";
import { type FileFinder, toolDirs } from "./find-files.ts";

const fdCache = new Map<string, string | null>();

export function resetFdCache(home: string): void {
	fdCache.delete(home);
}

export function findFd(home: string): string | null {
	const names = process.platform === "win32" ? ["fd.exe", "fdfind.exe"] : ["fd", "fdfind"];
	for (const name of names) {
		const found = toolDirs(home)
			.map((dir) => join(dir, name))
			.find(existsSync);
		if (found) return found;
	}
	return null;
}

function fdPath(home: string): string | null {
	const cached = fdCache.get(home);
	if (cached !== undefined) return cached;
	const found = findFd(home);
	fdCache.set(home, found);
	return found;
}

export interface FileCompletion {
	/** The `@...` text before the cursor that the chosen value replaces. */
	prefix: string;
	items: (CompletionItem & { isDirectory: boolean })[];
}

/** Suggestions for the `@` reference that ends at the end of `textBeforeCursor`, if there is one. */
export async function completeFile(
	textBeforeCursor: string,
	cwd: string,
	home: string,
	signal: AbortSignal,
	finder?: FileFinder,
): Promise<FileCompletion | undefined> {
	const fd = fdPath(home);
	// `@name` with no fd: pi's provider would only list the top directory, so search the whole tree by name.
	const bare = fd ? undefined : /(?:^|\s)(@([^\s"/\\]+))$/.exec(textBeforeCursor);
	if (bare && finder) {
		const { files } = await finder.find(cwd, bare[2]!, 50);
		if (files.length > 0) {
			return {
				prefix: bare[1]!,
				items: files.map((file) => ({
					value: /\s/.test(file.relative) ? `@"${file.relative}" ` : `@${file.relative} `,
					label: file.name,
					description: file.relative,
					isDirectory: false,
				})),
			};
		}
	}
	const lines = textBeforeCursor.split("\n");
	const cursorLine = lines.length - 1;
	const cursorCol = lines[cursorLine]?.length ?? 0;
	const provider = new CombinedAutocompleteProvider([], cwd, fd);
	const result = await provider.getSuggestions(lines, cursorLine, cursorCol, { signal });
	if (!result?.prefix.startsWith("@")) return undefined;
	return {
		prefix: result.prefix,
		items: result.items.slice(0, 50).map((item) => ({
			value: item.value,
			label: item.label,
			description: item.description,
			isDirectory: item.label.endsWith("/"),
		})),
	};
}
