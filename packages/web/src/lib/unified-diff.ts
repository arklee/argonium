/**
 * Convert a unified diff (git.diff) into the display format DiffView and DiffStat read (pi's:
 * "+12 text", "-12 text", " 12 text", anything else a separator). Text only: no paths are touched.
 */
export function unifiedToDisplay(diff: string): string {
	const out: string[] = [];
	let oldLine = 0;
	let newLine = 0;
	let inHunk = false;
	for (const line of diff.split("\n")) {
		const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line);
		if (hunk) {
			oldLine = Number(hunk[1]);
			newLine = Number(hunk[2]);
			inHunk = true;
			// A separator between hunks; the first one needs none.
			if (out.length > 0) out.push(hunk[3]?.trim() || "…");
			continue;
		}
		if (!inHunk) {
			// File headers (diff --git, index, ---/+++, mode lines) are left out; notes such as
			// "Binary files … differ" or the backend's "Diff exceeds 1 MiB" stay as separators.
			if (
				/^(diff --git |index |--- |\+\+\+ |(old|new|deleted file|new file) mode |similarity index |rename (from|to) |copy (from|to) )/.test(
					line,
				)
			)
				continue;
			if (line.trim()) out.push(line.trim());
			continue;
		}
		if (line.startsWith("+")) out.push(`+${newLine++} ${line.slice(1)}`);
		else if (line.startsWith("-")) out.push(`-${oldLine++} ${line.slice(1)}`);
		else if (line.startsWith(" ")) {
			out.push(` ${newLine} ${line.slice(1)}`);
			oldLine++;
			newLine++;
		} else if (line.startsWith("diff --git ")) inHunk = false;
		// "\ No newline at end of file" and the trailing empty line are dropped.
	}
	return out.join("\n");
}
