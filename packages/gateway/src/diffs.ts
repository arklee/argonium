/**
 * What a file-changing tool call does to its file, in the display format clients render (lines start with "+", "-"
 * or " ", then a line number): a preview worked out before the call runs, for the approval card and for `write`,
 * whose result reports no diff of its own.
 */

import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import type { FileDiff } from "@argonium/shared";
import { canonical } from "./exec/policy.ts";
import { fileToolPath } from "./file-operations.ts";

declare const Bun: {
	diff: {
		lines(before: string, after: string): { value: string; added: boolean; removed: boolean }[];
	};
};

const MAX_BYTES = 1024 * 1024;
const CONTEXT = 4;

/** A cheap identity check for one pending file approval, including creation and replacement. */
export function approvalFileVersion(path: string): string | undefined {
	try {
		const target = canonical(path);
		const stat = statSync(path, { bigint: true, throwIfNoEntry: false });
		if (!stat) return JSON.stringify([target, "missing"]);
		if (!stat.isFile()) return;
		return JSON.stringify([
			target,
			String(stat.dev),
			String(stat.ino),
			String(stat.size),
			String(stat.mtimeNs),
			String(stat.ctimeNs),
		]);
	} catch {
		return;
	}
}

/** Changed lines with a few unchanged ones around them; "..." stands for what is left out. */
export function displayDiff(before: string, after: string): string {
	if (before === after) return "";
	const width = String(Math.max(before.split("\n").length, after.split("\n").length)).length;
	const number = (line: number) => String(line).padStart(width, " ");
	const parts = Bun.diff.lines(before, after);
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
		const file = fileToolPath(cwd, input.path);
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
 * Persist the display diffs that are missing from the durable transcript. A write has no diff in its
 * result, and a script lists its nested calls without their results. Undo handles never go to this file.
 */
export function openPreviews(file: string): {
	get(toolCallId: string): FileDiff[] | undefined;
	storeNested(toolCallId: string, diffs: FileDiff[]): void;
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
	function store(id: string, diffs: FileDiff[], persist: boolean) {
		previews.set(id, diffs);
		if (previews.size > MAX_KEPT) previews.delete(previews.keys().next().value as string);
		if (persist) {
			try {
				appendFileSync(file, `${JSON.stringify({ id, diffs })}\n`);
			} catch {
				// Display history must not turn an already completed edit into a failed call.
			}
		}
	}
	return {
		get: (toolCallId) => previews.get(toolCallId),
		storeNested(id, diffs) {
			if (diffs.every(({ diff }) => Buffer.byteLength(diff) <= MAX_BYTES)) store(id, diffs, true);
		},
		take(toolCallId, call, cwd) {
			const known = previews.get(toolCallId);
			if (known) return known;
			const diffs = previewDiffs(call, cwd);
			if (!diffs) return undefined;
			store(toolCallId, diffs, call.name === "write");
			return diffs;
		},
	};
}
