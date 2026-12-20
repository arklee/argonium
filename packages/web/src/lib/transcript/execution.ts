import type { SubagentRecord, ToolCallState } from "@argonium/shared";
import { childToolsOf, displayFor } from "@/tools/registry";
import type { AssistantItem, CallRef, Tools, Turn } from "./types";

export interface ExecutionCall {
	call: CallRef;
	rowKey: string;
	parentName?: string;
}

export interface ExecutionRequest {
	number: number;
	item: AssistantItem;
	calls: ExecutionCall[];
}

// projectSegments replaces the turn whenever any of its calls or descendants changes.
const cache = new WeakMap<Turn, ExecutionRequest[]>();

/** Chat folds polls and sometimes omits a script wrapper. Use it for navigation, not as the trace. */
export function executionRequests(turn: Turn, tools: Tools): ExecutionRequest[] {
	const cached = cache.get(turn);
	if (cached) return cached;
	const rows = new Map<string, { key: string; completion?: CallRef["completion"] }>();
	const remember = (call: CallRef, key: string) => rows.set(call.toolCallId, { key, completion: call.completion });
	for (const entry of turn.entries) {
		if (entry.type === "pinned") remember(entry.call, `pinned-${entry.key}`);
		if (entry.type === "group") {
			for (const step of entry.group.steps)
				if (step.type !== "thought") remember(step.call, `group-${entry.group.key}`);
		}
	}
	const requests = turn.items.map((item, index) => {
		const calls: ExecutionCall[] = [];
		const seen = new Set<string>();
		function append(call: CallRef, parentName?: string, fallback = item.id) {
			const id = call.toolCallId;
			if (seen.has(id)) return;
			seen.add(id);
			const children = childToolsOf(tools, id);
			const row = rows.get(id);
			if (row?.completion) call.completion = row.completion;
			const rowKey = row?.key ?? (children[0] && rows.get(children[0].toolCallId)?.key) ?? fallback;
			calls.push({ call, rowKey, parentName });
			for (const { toolCallId, name, args, display, source } of children)
				append(
					{ toolCallId, name, args, display: display ?? { kind: "generic", title: name }, source },
					call.name,
					rowKey,
				);
		}
		for (const block of item.blocks) {
			if (block.type !== "toolCall") continue;
			const tool = tools[block.toolCallId];
			// The chat fallback stringifies generic arguments. Keep those in the detail page only.
			const display = block.display ?? tool?.display ?? { kind: "generic", title: block.name };
			append({
				...block,
				display: displayFor(block.name, tool?.args ?? block.args, display, block.argsText),
				source: block.source ?? tool?.source,
			});
		}
		return { number: index + 1, item, calls };
	});
	cache.set(turn, requests);
	return requests;
}

export function filterRequests(
	requests: ExecutionRequest[],
	tools: Tools,
	agents: ReadonlyMap<string, SubagentRecord>,
	search: string,
	onlyFailed: boolean,
) {
	let failures = 0;
	let direct = 0;
	let nested = 0;
	const visible: ExecutionRequest[] = [];
	for (const request of requests) {
		const { item } = request;
		const modelMatch = !search || [item.model, item.provider].some((s) => s?.toLowerCase().includes(search));
		const modelError = modelMatch && (item.stopReason === "error" || !!item.errorMessage);
		if (modelError) failures++;
		const calls = request.calls.filter(({ call, parentName }) => {
			const tool = tools[call.toolCallId];
			if (!modelMatch && !matchesCall(call, search) && !tool?.recordedSource?.toLowerCase().includes(search))
				return false;
			const failed = failedCall(tool, agents.get(call.toolCallId));
			if (failed) failures++;
			if (onlyFailed && !failed) return false;
			if (parentName !== undefined) nested++;
			else direct++;
			return true;
		});
		if (calls.length || (onlyFailed ? modelError : modelMatch)) visible.push({ ...request, calls });
	}
	return { requests: visible, failures, direct, nested };
}

/** Search actual targets, including directories and multiline commands. Avoid indexing outputs and file contents. */
export function matchesCall(call: CallRef, query: string) {
	const d = call.display;
	const contains = (s?: string) => s?.toLowerCase().includes(query) ?? false;
	const description = (call.args as { description?: unknown } | null)?.description;
	if (typeof description === "string" && contains(description)) return true;
	if (!query || contains(call.name) || contains(call.toolCallId) || contains(call.source)) return true;
	if (contains(d.title) || contains(d.summary)) return true;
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
