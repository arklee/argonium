import type { FileDiff } from "@argonium/shared";

/** Only fold replacements at the very same numbered lines. Context and gaps must also match. */
export function combineReplacements(parts: readonly FileDiff[]): string | undefined {
	if (parts.length < 2) return;
	const result = parts[0]!.diff.split("\n");
	const original = new Map<number, string>();
	const pattern = /^([+-])\s*(\d+) (.*)$/;
	let previous = new Map<number, string>();
	for (const [step, part] of parts.entries()) {
		const lines = part.diff.split("\n");
		if (lines.length !== result.length) return;
		const removed = new Set<number>();
		const added = new Map<number, string>();
		for (const [i, line] of lines.entries()) {
			const match = pattern.exec(line);
			if (!match) {
				if (line !== result[i] || !/^ (?:\s*\d+ |\s*\.\.\.$)/.test(line)) return;
				continue;
			}
			const number = Number(match[2]);
			const value = match[3]!;
			const first = pattern.exec(result[i]!);
			if (!number || first?.[1] !== match[1] || first?.[2] !== match[2]) return;
			if (match[1] === "-") {
				if (removed.has(number) || (step && previous.get(number) !== value)) return;
				removed.add(number);
				if (!step) original.set(number, value);
			} else {
				if (added.has(number) || !removed.has(number)) return;
				added.set(number, value);
				result[i] = line;
			}
		}
		if (!added.size || added.size !== removed.size) return;
		previous = added;
	}
	// Keep the history visible when a change was cancelled, or only a newline changed.
	for (const [number, value] of previous) if (original.get(number) === value) return;
	return result.join("\n");
}
