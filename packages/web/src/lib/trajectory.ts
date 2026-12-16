import type { SessionTreeNodeSummary, SessionTreeStepSummary, SessionTreeSummary, UsageInfo } from "@argonium/shared";
import { cacheHitPercent, nodeContextTokens } from "./tree-stats";
import { buildTurnTimeline } from "./tree-steps";

export interface BranchOption {
	nodeId: string;
	tailEntryId: string;
	latestLeafEntryId: string;
	preview: string;
	timestamp: number;
	turnCount: number;
	isActive: boolean;
	label?: string;
}

export interface ActiveTrajectoryRow {
	node: SessionTreeNodeSummary;
	turnNumber?: number;
	contextTokens?: number;
	contextDelta?: number;
	durationMs?: number;
	siblings?: BranchOption[];
	activeSiblingIndex?: number;
}

export interface OutlineRow {
	node: SessionTreeNodeSummary;
	/** Indentation level: grows only below a branch point, so a linear conversation stays flat. */
	depth: number;
	turnNumber?: number;
	contextTokens?: number;
}

export interface SessionTrajectoryStats {
	turnCount: number;
	llmCallCount: number;
	toolCallCount: number;
	totalDurationMs: number;
	usage?: UsageInfo;
	cacheHitPercent?: number;
	lastCompactionAt?: number;
	branchCount: number;
}

export interface TimelineSpan {
	id: string;
	nodeId: string;
	stepId?: string;
	toolCallId?: string;
	kind: "llm" | "tool";
	/** Tool name for tool spans; LLM spans carry `requestIndex` and are labelled by the UI. */
	label?: string;
	/** 1-based index of the LLM request within its turn. */
	requestIndex?: number;
	durationMs: number;
	isError?: boolean;
}

/** Walk down a branch from `startId`, picking the latest child at each split until reaching a leaf. */
export function latestLeafOf(byId: ReadonlyMap<string, SessionTreeNodeSummary>, startId: string): string {
	let current: SessionTreeNodeSummary | undefined = byId.get(startId);
	if (!current) return startId;
	const visited = new Set<string>([current.id]);
	while (current.childIds.length > 0) {
		const children: SessionTreeNodeSummary[] = current.childIds
			.map((id) => byId.get(id))
			.filter((n): n is SessionTreeNodeSummary => Boolean(n && !visited.has(n.id)));
		if (children.length === 0) break;
		children.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));
		const next: SessionTreeNodeSummary | undefined = children[children.length - 1];
		if (!next) break;
		visited.add(next.id);
		current = next;
	}
	return current.tailEntryId;
}

function countSubtreeTurns(byId: ReadonlyMap<string, SessionTreeNodeSummary>, startId: string): number {
	const stack = [startId];
	const visited = new Set<string>();
	let turns = 0;
	while (stack.length > 0) {
		const id = stack.pop();
		if (!id || visited.has(id)) continue;
		visited.add(id);
		const node = byId.get(id);
		if (!node) continue;
		if (node.kind === "turn") turns += 1;
		for (const childId of node.childIds) stack.push(childId);
	}
	return turns;
}

function branchPreviewOf(node: SessionTreeNodeSummary): string {
	return node.userPreview ?? node.assistantPreview ?? node.label ?? "";
}

function nodeDurationMs(node: SessionTreeNodeSummary): number | undefined {
	let total = 0;
	let hasAny = false;
	for (const step of node.steps) {
		if (typeof step.durationMs === "number" && Number.isFinite(step.durationMs) && step.durationMs > 0) {
			total += step.durationMs;
			hasAny = true;
		}
	}
	if (hasAny) return total;
	if (node.steps.length >= 2) {
		const first = node.steps[0]?.timestamp ?? 0;
		const last = node.steps[node.steps.length - 1]?.timestamp ?? 0;
		if (first > 0 && last > first) return last - first;
	}
	return undefined;
}

function buildBranchOptions(
	byId: ReadonlyMap<string, SessionTreeNodeSummary>,
	siblingIds: readonly string[],
	activeNodeId: string,
): { siblings: BranchOption[]; activeSiblingIndex: number } {
	const sorted = siblingIds
		.map((id) => byId.get(id))
		.filter((n): n is SessionTreeNodeSummary => Boolean(n))
		.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));

	const siblings: BranchOption[] = sorted.map((node) => ({
		nodeId: node.id,
		tailEntryId: node.tailEntryId,
		latestLeafEntryId: latestLeafOf(byId, node.id),
		preview: branchPreviewOf(node),
		timestamp: node.timestamp,
		turnCount: countSubtreeTurns(byId, node.id),
		isActive: node.id === activeNodeId,
		label: node.label,
	}));
	const activeSiblingIndex = Math.max(
		0,
		siblings.findIndex((option) => option.isActive),
	);
	return { siblings, activeSiblingIndex };
}

/**
 * Build the ordered list of nodes along the currently active branch from root to leaf,
 * enriching each node with turn numbers, context deltas, durations, and sibling branch options.
 */
export function buildActiveTrajectory(snapshot: SessionTreeSummary | undefined): ActiveTrajectoryRow[] {
	if (!snapshot || snapshot.nodes.length === 0) return [];
	const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));

	const activeChain: SessionTreeNodeSummary[] = [];
	// `activeLeafId` is a pi entry id, not a node id: find the node that holds it.
	const leafEntryId = snapshot.activeLeafId;
	const leafNode =
		snapshot.nodes.find((n) => n.isActiveLeaf) ??
		(leafEntryId ? snapshot.nodes.find((n) => n.id === leafEntryId || n.entryIds.includes(leafEntryId)) : undefined);
	if (leafNode) {
		const visited = new Set<string>();
		let cursor: SessionTreeNodeSummary | undefined = leafNode;
		while (cursor && !visited.has(cursor.id)) {
			visited.add(cursor.id);
			activeChain.push(cursor);
			cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
		}
		activeChain.reverse();
	} else {
		// Fallback: follow isOnActivePath from roots.
		const visited = new Set<string>();
		let levelIds = snapshot.rootIds;
		while (levelIds.length > 0) {
			const active =
				levelIds.map((id) => byId.get(id)).find((n): n is SessionTreeNodeSummary => Boolean(n?.isOnActivePath)) ??
				byId.get(levelIds[0] ?? "");
			if (!active || visited.has(active.id)) break;
			visited.add(active.id);
			activeChain.push(active);
			levelIds = active.childIds;
		}
	}

	const rows: ActiveTrajectoryRow[] = [];
	let turnCounter = 0;
	let previousContextTokens: number | undefined;

	for (const node of activeChain) {
		let turnNumber: number | undefined;
		if (node.kind === "turn") {
			turnCounter += 1;
			turnNumber = turnCounter;
		}

		const contextTokens = nodeContextTokens(node);
		const contextDelta =
			contextTokens !== undefined && previousContextTokens !== undefined
				? contextTokens - previousContextTokens
				: undefined;
		if (contextTokens !== undefined) {
			previousContextTokens = contextTokens;
		} else if (node.kind === "compaction") {
			previousContextTokens = undefined;
		}

		const parentSiblingIds = node.parentId ? (byId.get(node.parentId)?.childIds ?? []) : snapshot.rootIds;
		const siblingMeta = parentSiblingIds.length > 1 ? buildBranchOptions(byId, parentSiblingIds, node.id) : undefined;

		rows.push({
			node,
			turnNumber,
			contextTokens,
			contextDelta,
			durationMs: nodeDurationMs(node),
			siblings: siblingMeta?.siblings,
			activeSiblingIndex: siblingMeta?.activeSiblingIndex,
		});
	}

	return rows;
}

/**
 * Flatten the full session tree into a single-column vertical outline with indentation guides.
 */
export function buildOutlineRows(snapshot: SessionTreeSummary | undefined): OutlineRow[] {
	if (!snapshot || snapshot.nodes.length === 0) return [];
	const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
	const rows: OutlineRow[] = [];
	const visited = new Set<string>();
	const sortByTime = (ids: readonly string[]) =>
		ids
			.map((id) => byId.get(id))
			.filter((n): n is SessionTreeNodeSummary => Boolean(n))
			.sort((a, b) => a.timestamp - b.timestamp || a.id.localeCompare(b.id));

	// Iterative pre-order walk: long linear sessions are deep chains.
	const stack: Array<{ node: SessionTreeNodeSummary; depth: number; turnBase: number }> = sortByTime(snapshot.rootIds)
		.reverse()
		.map((node) => ({ node, depth: 0, turnBase: 0 }));
	while (stack.length > 0) {
		const frame = stack.pop();
		if (!frame || visited.has(frame.node.id)) continue;
		const { node, depth, turnBase } = frame;
		visited.add(node.id);

		const nextTurn = node.kind === "turn" ? turnBase + 1 : turnBase;
		rows.push({
			node,
			depth,
			turnNumber: node.kind === "turn" ? nextTurn : undefined,
			contextTokens: nodeContextTokens(node),
		});

		const children = sortByTime(node.childIds);
		const childDepth = children.length > 1 ? depth + 1 : depth;
		for (let i = children.length - 1; i >= 0; i--) {
			const child = children[i];
			if (child) stack.push({ node: child, depth: childDepth, turnBase: nextTurn });
		}
	}

	return rows;
}

/** Aggregate cumulative stats along the active branch from root to active leaf. */
export function computeSessionTrajectoryStats(snapshot: SessionTreeSummary | undefined): SessionTrajectoryStats {
	if (!snapshot || snapshot.nodes.length === 0) {
		return {
			turnCount: 0,
			llmCallCount: 0,
			toolCallCount: 0,
			totalDurationMs: 0,
			branchCount: snapshot?.branchCount ?? 0,
		};
	}

	const rows = buildActiveTrajectory(snapshot);
	let turnCount = 0;
	let llmCallCount = 0;
	let toolCallCount = 0;
	let totalDurationMs = 0;
	let lastCompactionAt: number | undefined;
	let usage: UsageInfo | undefined;

	for (const { node, durationMs } of rows) {
		if (node.kind === "turn") turnCount += 1;
		if (node.kind === "compaction" && node.timestamp > 0) {
			lastCompactionAt = Math.max(lastCompactionAt ?? 0, node.timestamp);
		}
		llmCallCount += node.llmCallCount;
		toolCallCount += node.toolCallCount;
		if (durationMs) totalDurationMs += durationMs;

		if (node.totalUsage) {
			usage ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, costTotal: 0 };
			usage.input += node.totalUsage.input;
			usage.output += node.totalUsage.output;
			usage.cacheRead += node.totalUsage.cacheRead;
			usage.cacheWrite += node.totalUsage.cacheWrite;
			usage.totalTokens += node.totalUsage.totalTokens;
			usage.costTotal += node.totalUsage.costTotal;
		}
	}

	return {
		turnCount,
		llmCallCount,
		toolCallCount,
		totalDurationMs,
		usage,
		cacheHitPercent: usage ? cacheHitPercent(usage) : undefined,
		lastCompactionAt,
		branchCount: snapshot.branchCount,
	};
}

function stepMatchesQuery(step: SessionTreeStepSummary, q: string): boolean {
	if (step.preview.toLowerCase().includes(q)) return true;
	if (step.label?.toLowerCase().includes(q)) return true;
	if (step.model?.toLowerCase().includes(q)) return true;
	if (step.toolNames?.some((name) => name.toLowerCase().includes(q))) return true;
	if (step.toolCalls?.some((call) => call.name.toLowerCase().includes(q))) return true;
	return false;
}

/** Check whether a node matches a user search query. */
export function nodeMatchesQuery(node: SessionTreeNodeSummary, query: string): boolean {
	const q = query.trim().toLowerCase();
	if (!q) return true;
	if (node.userPreview?.toLowerCase().includes(q)) return true;
	if (node.assistantPreview?.toLowerCase().includes(q)) return true;
	if (node.label?.toLowerCase().includes(q)) return true;
	if (node.model?.toLowerCase().includes(q)) return true;
	return node.steps.some((step) => stepMatchesQuery(step, q));
}

/** Filter a list of trajectory nodes by search query. */
export function filterTrajectoryNodes<T extends { node: SessionTreeNodeSummary }>(
	rows: readonly T[],
	query: string,
): T[] {
	const q = query.trim().toLowerCase();
	if (!q) return [...rows];
	return rows.filter((row) => nodeMatchesQuery(row.node, q));
}

/**
 * Extract ordered LLM and tool execution spans for the expanded timeline overview bar.
 * Spans are laid out by duration only; a missing duration falls back to a small fixed width.
 */
export function buildTimelineSpans(rows: readonly ActiveTrajectoryRow[]): TimelineSpan[] {
	const spans: TimelineSpan[] = [];

	for (const { node } of rows) {
		const timeline = buildTurnTimeline(node.steps);
		let llmIndex = 0;
		for (const item of timeline) {
			if (item.type === "llm") {
				llmIndex += 1;
				spans.push({
					id: `${node.id}:${item.step.entryId}`,
					nodeId: node.id,
					stepId: item.step.entryId,
					kind: "llm",
					requestIndex: llmIndex,
					durationMs: item.step.durationMs && item.step.durationMs > 0 ? item.step.durationMs : 400,
					isError: item.step.isError || item.step.aborted,
				});

				for (const paired of item.calls) {
					spans.push({
						id: `${node.id}:${paired.call.id}`,
						nodeId: node.id,
						stepId: paired.result?.entryId ?? item.step.entryId,
						toolCallId: paired.call.id,
						kind: "tool",
						label: paired.call.name,
						durationMs: paired.result?.durationMs && paired.result.durationMs > 0 ? paired.result.durationMs : 250,
						isError: paired.result?.isError,
					});
				}
			} else if (item.step.kind === "tool_result") {
				spans.push({
					id: `${node.id}:${item.step.entryId}`,
					nodeId: node.id,
					stepId: item.step.entryId,
					kind: "tool",
					label: item.step.toolNames?.[0],
					durationMs: item.step.durationMs && item.step.durationMs > 0 ? item.step.durationMs : 250,
					isError: item.step.isError,
				});
			}
		}
	}

	return spans;
}
