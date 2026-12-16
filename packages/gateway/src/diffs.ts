/**
 * What a file-changing tool call does to its file, in the display format clients render (lines start with "+", "-"
 * or " ", then a line number): a preview worked out before the call runs, for the approval card and for `write`,
 * whose result reports no diff of its own.
 */

import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import type { FileDiff } from "@argonium/shared";
import { diffLines } from "diff";

const MAX_BYTES = 1024 * 1024;
const CONTEXT = 4;

/** Changed lines with a few unchanged ones around them; "..." stands for what is left out. */
export function displayDiff(before: string, after: string): string {
	const width = String(Math.max(before.split("\n").length, after.split("\n").length)).length;
	const number = (line: number) => String(line).padStart(width, " ");
	const parts = diffLines(before, after);
	const output: string[] = [];
	let oldLine = 1;
	let newLine = 1;
	for (const [index, part] of parts.entries()) {
		const lines = part.value.split("\n");
		if (lines[lines.length - 1] === "") lines.pop();
		if (part.added) for (const line of lines) output.push(`+${number(newLine++)} ${line}`);
		else if (part.removed) for (const line of lines) output.push(`-${number(oldLine++)} ${line}`);
		else {
			// Unchanged text shows only next to a change: its first lines after one, its last lines before one.
			const head = index > 0 ? CONTEXT : 0;
			const tail = index < parts.length - 1 ? CONTEXT : 0;
			const all = head + tail >= lines.length;
			for (const [offset, line] of lines.entries()) {
				if (all || offset < head || offset >= lines.length - tail) output.push(` ${number(oldLine + offset)} ${line}`);
				else if (offset === head) output.push(` ${"".padStart(width, " ")} ...`);
			}
			oldLine += lines.length;
			newLine += lines.length;
		}
	}
	return output.join("\n");
}

export function previewDiffs(call: { name: string; arguments: unknown }, cwd: string): FileDiff[] | undefined {
	const input = (call.arguments ?? {}) as { path?: unknown; content?: unknown; edits?: unknown };
	if (typeof input.path !== "string" || (call.name !== "write" && call.name !== "edit")) return undefined;
	try {
		const file = resolve(cwd, input.path);
		const exists = existsSync(file);
		if (exists && statSync(file).size > MAX_BYTES) return undefined;
		const before = exists ? readFileSync(file, "utf8").replace(/^﻿/, "").replace(/\r\n/g, "\n") : "";
		let after = before;
		if (call.name === "write") {
			if (typeof input.content !== "string") return undefined;
			after = input.content.replace(/\r\n/g, "\n");
		} else {
			if (!Array.isArray(input.edits)) return undefined;
			for (const edit of input.edits as { oldText?: unknown; newText?: unknown }[]) {
				if (typeof edit.oldText !== "string" || typeof edit.newText !== "string") return undefined;
				const at = after.indexOf(edit.oldText);
				// The tool matches more loosely than this; an edit this cannot place simply has no preview.
				if (at === -1) return undefined;
				after = after.slice(0, at) + edit.newText + after.slice(at + edit.oldText.length);
			}
		}
		const diff = displayDiff(before, after);
		return diff ? [{ path: input.path, diff }] : undefined;
	} catch {
		return undefined;
	}
}

const MAX_KEPT = 2000;

/**
 * Previews by tool call id. `write` reports no diff when it has run and the old content is gone by then, so its
 * previews are also appended to `file` and read back at start; the newest MAX_KEPT are kept.
 */
export function openPreviews(file: string): {
	get(toolCallId: string): FileDiff[] | undefined;
	take(toolCallId: string, call: { name: string; arguments: unknown }, cwd: string): FileDiff[] | undefined;
} {
	const previews = new Map<string, FileDiff[]>();
	if (existsSync(file)) {
		const lines = readFileSync(file, "utf8").split("\n").filter(Boolean);
		const kept = lines.slice(-MAX_KEPT);
		for (const line of kept) {
			try {
				const { id, diffs } = JSON.parse(line) as { id: string; diffs: FileDiff[] };
				previews.set(id, diffs);
			} catch {
				// A line cut off by a crash.
			}
		}
		if (kept.length < lines.length) writeFileSync(file, `${kept.join("\n")}\n`);
	}
	return {
		get: (toolCallId) => previews.get(toolCallId),
		take(toolCallId, call, cwd) {
			const known = previews.get(toolCallId);
			if (known) return known;
			const diffs = previewDiffs(call, cwd);
			if (!diffs) return undefined;
			previews.set(toolCallId, diffs);
			if (previews.size > MAX_KEPT) previews.delete(previews.keys().next().value as string);
			if (call.name === "write") appendFileSync(file, `${JSON.stringify({ id: toolCallId, diffs })}\n`);
			return diffs;
		},
	};
}
