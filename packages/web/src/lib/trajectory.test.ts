import type { SessionTreeNode, SessionTreeSnapshot, SessionTreeSummary, UsageInfo } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { requestSummary, subagentResultHandles } from "@/components/inspector/labels";
import {
	buildActiveTrajectory,
	buildOutlineRows,
	buildTimelineSpans,
	computeSessionTrajectoryStats,
	filterTrajectoryNodes,
	latestLeafOf,
} from "./trajectory";
import { buildTurnTimeline } from "./tree-steps";

function makeUsage(overrides: Partial<UsageInfo> = {}): UsageInfo {
	return {
		input: 100,
		output: 50,
		cacheRead: 300,
		cacheWrite: 100,
		totalTokens: 550,
		costTotal: 0.01,
		...overrides,
	};
}

function makeNode(id: string, parentId: string | null, overrides: Partial<SessionTreeNode> = {}): SessionTreeNode {
	return {
		id,
		parentId,
		childIds: [],
		kind: "turn",
		entryIds: [id],
		headEntryId: id,
		tailEntryId: id,
		timestamp: 1000,
		toolCallCount: 0,
		llmCallCount: 1,
		steps: [
			{ entryId: `${id}-u`, kind: "user", timestamp: 1000, preview: `Prompt ${id}` },
			{
				entryId: `${id}-a`,
				kind: "llm_call",
				timestamp: 1500,
				preview: `Reply ${id}`,
				durationMs: 500,
				usage: makeUsage(),
			},
		],
		totalUsage: makeUsage(),
		isOnActivePath: true,
		isActiveLeaf: false,
		...overrides,
	};
}

describe("trajectory helpers", () => {
	it("builds active trajectory with turn numbers, context deltas, and branch siblings", () => {
		const root = makeNode("t1", null, {
			childIds: ["t2a", "t2b"],
			timestamp: 1000,
			steps: [
				{ entryId: "t1-u", kind: "user", timestamp: 1000, preview: "Start" },
				{
					entryId: "t1-a",
					kind: "llm_call",
					timestamp: 1400,
					preview: "Ok",
					durationMs: 400,
					usage: makeUsage({ totalTokens: 1000 }),
				},
			],
		});
		const t2a = makeNode("t2a", "t1", {
			childIds: ["t3a"],
			timestamp: 2000,
			isOnActivePath: false,
			userPreview: "Branch A",
		});
		const t3a = makeNode("t3a", "t2a", {
			timestamp: 3000,
			isOnActivePath: false,
			tailEntryId: "t3a-tail",
		});
		const t2b = makeNode("t2b", "t1", {
			timestamp: 2500,
			isOnActivePath: true,
			isActiveLeaf: true,
			userPreview: "Branch B",
			steps: [
				{ entryId: "t2b-u", kind: "user", timestamp: 2500, preview: "Branch B" },
				{
					entryId: "t2b-a",
					kind: "llm_call",
					timestamp: 3100,
					preview: "Done B",
					durationMs: 600,
					usage: makeUsage({ totalTokens: 1600 }),
				},
			],
		});

		const snapshot: SessionTreeSnapshot = {
			sessionId: "s1",
			activeLeafId: "t2b",
			rootIds: ["t1"],
			nodes: [root, t2a, t3a, t2b],
			branchCount: 2,
		};

		const rows = buildActiveTrajectory(snapshot);
		expect(rows).toHaveLength(2);
		expect(rows[0]?.turnNumber).toBe(1);
		expect(rows[0]?.contextTokens).toBe(1000);
		expect(rows[0]?.contextDelta).toBeUndefined();
		expect(rows[0]?.siblings).toBeUndefined();

		expect(rows[1]?.node.id).toBe("t2b");
		expect(rows[1]?.turnNumber).toBe(2);
		expect(rows[1]?.contextTokens).toBe(1600);
		expect(rows[1]?.contextDelta).toBe(600);
		expect(rows[1]?.siblings).toHaveLength(2);
		expect(rows[1]?.activeSiblingIndex).toBe(1);
		expect(rows[1]?.siblings?.[0]?.latestLeafEntryId).toBe("t3a-tail");
		expect(rows[1]?.siblings?.[0]?.turnCount).toBe(2);

		const byId = new Map(snapshot.nodes.map((n) => [n.id, n]));
		expect(latestLeafOf(byId, "t2a")).toBe("t3a-tail");
	});

	it("resolves activeLeafId as an entry id inside the leaf node", () => {
		// Real snapshots: node ids are head entry ids, activeLeafId is the leaf (tail) entry id.
		const t1 = makeNode("t1", null, { childIds: ["t2"], entryIds: ["t1", "t1-x"], tailEntryId: "t1-x" });
		const t2 = makeNode("t2", "t1", { entryIds: ["t2", "t2-x", "t2-tail"], tailEntryId: "t2-tail" });
		const rows = buildActiveTrajectory({
			sessionId: "s-leaf",
			activeLeafId: "t2-tail",
			rootIds: ["t1"],
			nodes: [t1, t2],
			branchCount: 1,
		});
		expect(rows.map((r) => r.node.id)).toEqual(["t1", "t2"]);
	});

	it("flattens full tree into outline rows with indentation depth", () => {
		const root = makeNode("r", null, { childIds: ["c1", "c2"], timestamp: 100 });
		const c1 = makeNode("c1", "r", { childIds: ["g1"], timestamp: 200 });
		const g1 = makeNode("g1", "c1", { timestamp: 300 });
		const c2 = makeNode("c2", "r", { timestamp: 400 });

		const snapshot: SessionTreeSnapshot = {
			sessionId: "s2",
			activeLeafId: "c2",
			rootIds: ["r"],
			nodes: [root, c1, g1, c2],
			branchCount: 2,
		};

		const outline = buildOutlineRows(snapshot);
		// Depth grows only below the branch point at r; the single child g1 stays level with c1.
		expect(outline.map((r) => [r.node.id, r.depth, r.turnNumber])).toEqual([
			["r", 0, 1],
			["c1", 1, 2],
			["g1", 1, 3],
			["c2", 1, 2],
		]);
	});

	it("keeps a linear conversation flat in the outline", () => {
		const ids = Array.from({ length: 30 }, (_, i) => `t${i}`);
		const nodes = ids.map((id, i) =>
			makeNode(id, i === 0 ? null : (ids[i - 1] ?? null), {
				childIds: i < ids.length - 1 ? [ids[i + 1] ?? ""] : [],
				timestamp: 100 + i,
			}),
		);
		const outline = buildOutlineRows({
			sessionId: "linear",
			activeLeafId: "t29",
			rootIds: ["t0"],
			nodes,
			branchCount: 1,
		});
		expect(outline).toHaveLength(30);
		expect(outline.every((r) => r.depth === 0)).toBe(true);
		expect(outline[29]?.turnNumber).toBe(30);
	});

	it("computes cumulative session trajectory stats including compaction timestamp", () => {
		const t1 = makeNode("t1", null, { childIds: ["cmp"], timestamp: 1000, toolCallCount: 2 });
		const cmp = makeNode("cmp", "t1", {
			kind: "compaction",
			childIds: ["t2"],
			timestamp: 2000,
			llmCallCount: 0,
			totalUsage: undefined,
			steps: [{ entryId: "cmp-s", kind: "compaction", timestamp: 2000, preview: "Compacted" }],
		});
		const t2 = makeNode("t2", "cmp", {
			timestamp: 3000,
			isActiveLeaf: true,
			toolCallCount: 1,
		});

		const snapshot: SessionTreeSnapshot = {
			sessionId: "s3",
			activeLeafId: "t2",
			rootIds: ["t1"],
			nodes: [t1, cmp, t2],
			branchCount: 1,
		};

		const stats = computeSessionTrajectoryStats(snapshot);
		expect(stats.turnCount).toBe(2);
		expect(stats.llmCallCount).toBe(2);
		expect(stats.toolCallCount).toBe(3);
		expect(stats.totalDurationMs).toBe(1000);
		expect(stats.lastCompactionAt).toBe(2000);
		expect(stats.cacheHitPercent).toBe(60);
		expect(stats.usage?.costTotal).toBeCloseTo(0.02);
	});

	it("filters trajectory rows and extracts timeline spans", () => {
		const t1 = makeNode("t1", null, {
			userPreview: "Fix vitest config",
			steps: [
				{
					entryId: "a1",
					kind: "llm_call",
					timestamp: 1000,
					preview: "Checking",
					durationMs: 300,
					toolCalls: [{ id: "c1", name: "bash", argsJson: '{"command":"npm test"}' }],
				},
				{
					entryId: "r1",
					kind: "tool_result",
					timestamp: 1350,
					preview: "ok",
					toolCallId: "c1",
					durationMs: 200,
					toolNames: ["bash"],
				},
			],
		});

		const full = {
			sessionId: "s4",
			activeLeafId: "t1",
			rootIds: ["t1"],
			nodes: [t1],
			branchCount: 1,
		};
		const summary: SessionTreeSummary = {
			...full,
			nodes: [
				{
					...t1,
					steps: [{ ...t1.steps[0]!, toolCalls: [{ id: "c1", name: "bash", argsHint: "npm test" }] }, t1.steps[1]!],
				},
			],
		};
		const rows = buildActiveTrajectory(full);
		const compact = buildActiveTrajectory(summary);
		for (const query of ["bash", "checking", "config", "nonexistent"]) {
			expect(filterTrajectoryNodes(compact, query).map((r) => r.node.id)).toEqual(
				filterTrajectoryNodes(rows, query).map((r) => r.node.id),
			);
		}
		expect(buildTimelineSpans(compact)).toEqual(buildTimelineSpans(rows));
		for (const row of [...rows, ...compact]) {
			const [request] = buildTurnTimeline(row.node.steps);
			if (request?.type !== "llm") throw new Error("expected a request");
			expect(request.calls[0]?.result?.entryId).toBe("r1");
			expect(requestSummary(request.calls)).toEqual({ tools: "bash", args: "npm test", script: false });
		}

		expect(filterTrajectoryNodes(rows, "bash")).toHaveLength(1);
		expect(filterTrajectoryNodes(rows, "nonexistent")).toHaveLength(0);

		const spans = buildTimelineSpans(rows);
		expect(spans).toHaveLength(2);
		expect(spans[0]?.kind).toBe("llm");
		expect(spans[0]?.requestIndex).toBe(1);
		expect(spans[1]?.kind).toBe("tool");
		expect(spans[1]?.label).toBe("bash");
	});

	it("uses subagent handles from summaries even past the preview", () => {
		const node = makeNode("n", null, {
			kind: "entry",
			steps: [
				{
					kind: "custom",
					entryId: "n",
					timestamp: 0,
					preview: "<subagent_notification>…",
					fullText: '<subagent_notification><agent handle="a&amp;b">',
				},
			],
		});
		const step = node.steps[0]!;
		expect(
			subagentResultHandles({
				...node,
				steps: [
					{
						kind: step.kind,
						entryId: step.entryId,
						timestamp: step.timestamp,
						preview: step.preview,
						subagentHandles: ["a&amp;b"],
					},
				],
			}),
		).toEqual(subagentResultHandles(node));
	});
});
