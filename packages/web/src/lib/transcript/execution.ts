import type { SubagentRecord, ToolCallState } from "@argonium/shared";
import type { CallRef, Step, Turn } from "./types";

export interface ExecutionEntry {
	step: Step;
	/** Key of the corresponding transcript row, including for nested script calls. */
	rowKey: string;
}

const cache = new WeakMap<Turn, ExecutionEntry[]>();
export function executionEntries(turn: Turn) {
	const cached = cache.get(turn);
	if (cached) return cached;
	const entries: ExecutionEntry[] = [];
	for (const entry of turn.entries) {
		if (entry.type === "pinned")
			entries.push({ rowKey: `pinned-${entry.key}`, step: { type: "call", key: entry.key, call: entry.call } });
		if (entry.type === "group") {
			for (const step of entry.group.steps) entries.push({ rowKey: `group-${entry.group.key}`, step });
		}
	}
	cache.set(turn, entries);
	return entries;
}

/** Search actual targets, including directories and multiline commands. Avoid indexing outputs and file contents. */
export function matchesCall(call: CallRef, query: string) {
	const d = call.display;
	const contains = (s?: string) => s?.toLowerCase().includes(query) ?? false;
	const description = (call.args as { description?: unknown } | null)?.description;
	if (typeof description === "string" && contains(description)) return true;
	if (!query || contains(call.name) || contains(d.title) || contains(d.summary)) return true;
	switch (d.kind) {
		case "shell":
			return contains(d.command) || contains(d.cwd);
		case "script":
			return contains(d.source);
		case "search":
			return contains(d.path) || contains(d.pattern);
		case "file_read":
			return contains(d.path);
		case "file_change":
			return d.files.some((f) => contains(f.path) || contains(f.movePath));
		case "agent":
			return contains(d.description) || contains(d.agent);
		default:
			return false;
	}
}

export function failedCall(tool?: ToolCallState, agent?: SubagentRecord) {
	return (
		tool?.status === "error" ||
		tool?.status === "blocked" ||
		tool?.process?.status === "failed" ||
		agent?.status === "failed" ||
		agent?.status === "interrupted"
	);
}
