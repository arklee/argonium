import type { SessionTreeNodeSummary, SessionTreeSummary, TranscriptItem, UsageInfo } from "@argonium/shared";

export interface TreePathStats {
	nodeCount: number;
	turnCount: number;
	llmCallCount: number;
	toolCallCount: number;
	usage?: UsageInfo;
	previousContextTokens?: number;
}

/** End-of-turn context size: the last LLM call's totalTokens in this node. */
export function nodeContextTokens(node: SessionTreeNodeSummary): number | undefined {
	for (let i = node.steps.length - 1; i >= 0; i--) {
		const step = node.steps[i];
		if (step?.kind === "llm_call" && step.usage?.totalTokens) {
			return step.usage.totalTokens;
		}
	}
	return undefined;
}

type PromptUsage = Pick<UsageInfo, "input" | "cacheRead" | "cacheWrite">;

/** Sum completed usage on the active branch, including history before compaction and summary calls. */
export function sessionUsage(items: readonly TranscriptItem[]): UsageInfo {
	const total: UsageInfo = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 };
	for (const item of items) {
		if (item.kind === "user" || (item.kind === "assistant" && item.streaming) || !item.usage) continue;
		total.input += item.usage.input;
		total.output += item.usage.output;
		total.cacheRead += item.usage.cacheRead;
		total.cacheWrite += item.usage.cacheWrite;
		total.totalTokens += item.usage.totalTokens;
		total.costTotal += item.usage.costTotal;
	}
	return total;
}

/** Display percentage of prompt tokens served from cache, or undefined when none. */
export function cacheHitPercent(usage: PromptUsage): number | undefined {
	const missed = usage.input + usage.cacheWrite;
	const totalInput = missed + usage.cacheRead;
	if (!Number.isFinite(totalInput) || missed < 0 || usage.cacheRead <= 0) return undefined;
	if (missed === 0) return 100;

	// Round the gap from 100, not the full percentage: even a single miss must survive rounding.
	let scale = 1;
	while (Math.round((-missed * 100 * scale) / totalInput) === 0) scale *= 10;
	return 100 + Math.round((-missed * 100 * scale) / totalInput) / scale;
}

/** Aggregate cumulative stats along the branch from the root down to `nodeId`. */
export function computePathStats(snapshot: SessionTreeSummary, nodeId: string): TreePathStats {
	const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
	const visited = new Set<string>();
	const stats: TreePathStats = {
		nodeCount: 0,
		turnCount: 0,
		llmCallCount: 0,
		toolCallCount: 0,
	};
	let usage: UsageInfo | undefined;

	let cursorId: string | null | undefined = nodeId;
	while (cursorId && !visited.has(cursorId)) {
		visited.add(cursorId);
		const node = byId.get(cursorId);
		if (!node) break;

		stats.nodeCount += 1;
		if (node.kind === "turn") stats.turnCount += 1;
		stats.llmCallCount += node.llmCallCount;
		stats.toolCallCount += node.toolCallCount;

		if (node.totalUsage) {
			usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 };
			usage.input += node.totalUsage.input;
			usage.output += node.totalUsage.output;
			usage.cacheRead += node.totalUsage.cacheRead;
			usage.cacheWrite += node.totalUsage.cacheWrite;
			usage.totalTokens += node.totalUsage.totalTokens;
			usage.costTotal += node.totalUsage.costTotal;
		}

		if (node.id !== nodeId && stats.previousContextTokens === undefined) {
			const ctx = nodeContextTokens(node);
			if (ctx !== undefined) stats.previousContextTokens = ctx;
		}

		cursorId = node.parentId;
	}

	if (usage) stats.usage = usage;
	return stats;
}
