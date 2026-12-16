import type { SessionTreeNode, SessionTreeSnapshot, UsageInfo } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { cacheHitPercent, computePathStats, nodeContextTokens, sessionUsage } from "./tree-stats";

function makeUsage(partial: Partial<UsageInfo> = {}): UsageInfo {
	return {
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		totalTokens: 0,
		costTotal: 0,
		...partial,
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
		timestamp: 1,
		toolCallCount: 0,
		llmCallCount: 0,
		steps: [],
		isOnActivePath: true,
		isActiveLeaf: false,
		...overrides,
	};
}

describe("nodeContextTokens", () => {
	it("returns the last llm_call step totalTokens rather than summing all steps", () => {
		const node = makeNode("t1", null, {
			steps: [
				{ entryId: "u1", kind: "user", timestamp: 1, preview: "hi" },
				{
					entryId: "a1",
					kind: "llm_call",
					timestamp: 2,
					preview: "call tool",
					usage: makeUsage({ totalTokens: 10_000 }),
				},
				{ entryId: "tr1", kind: "tool_result", timestamp: 3, preview: "ok" },
				{
					entryId: "a2",
					kind: "llm_call",
					timestamp: 4,
					preview: "done",
					usage: makeUsage({ totalTokens: 12_500 }),
				},
			],
		});
		expect(nodeContextTokens(node)).toBe(12_500);
	});

	it("returns undefined for milestones or nodes without LLM usage", () => {
		const milestone = makeNode("c1", "t1", {
			kind: "compaction",
			steps: [{ entryId: "c1", kind: "compaction", timestamp: 5, preview: "compacted" }],
		});
		expect(nodeContextTokens(milestone)).toBeUndefined();
	});
});

describe("sessionUsage", () => {
	it("sums completed usage across compaction, including cold prompts and summary calls", () => {
		const reply = { kind: "assistant" as const, blocks: [], streaming: false, timestamp: 1 };
		const total = sessionUsage([
			{ ...reply, id: "cold", usage: makeUsage({ input: 500, output: 900, totalTokens: 1400, costTotal: 0.01 }) },
			{
				kind: "notice",
				id: "summary",
				variant: "compaction",
				title: "Compacted",
				timestamp: 2,
				usage: makeUsage({ cacheWrite: 100, cacheRead: 400, output: 50, totalTokens: 550, costTotal: 0.002 }),
			},
			{
				...reply,
				id: "hot",
				usage: makeUsage({ input: 10, cacheRead: 8990, output: 100, totalTokens: 9100, costTotal: 0.02 }),
			},
			{
				...reply,
				id: "pending",
				streaming: true,
				usage: makeUsage({ input: 9000, totalTokens: 9000, costTotal: 0.5 }),
			},
		]);
		expect(total).toEqual({
			input: 510,
			output: 1050,
			cacheRead: 9390,
			cacheWrite: 100,
			totalTokens: 11_050,
			costTotal: 0.032,
		});
		expect(cacheHitPercent(total)).toBe(94);
	});
});

describe("cacheHitPercent", () => {
	it("computes rounded cache hit percentage when cacheRead > 0", () => {
		expect(cacheHitPercent({ input: 200, cacheRead: 800, cacheWrite: 0 })).toBe(80);
		expect(cacheHitPercent({ input: 100, cacheRead: 600, cacheWrite: 300 })).toBe(60);
	});

	it.each([
		[51, 9949, 0, 99],
		[50, 9950, 0, 99.5],
		[262, 63104, 0, 99.6],
		[0, 9995, 5, 99.95],
		[1, 999999, 0, 99.9999],
		[1, 199999998, 0, 99.999999],
		[0, 10000, 0, 100],
	])("distinguishes full hits for input=%i read=%i write=%i", (input, cacheRead, cacheWrite, expected) => {
		expect(cacheHitPercent({ input, cacheRead, cacheWrite })).toBe(expected);
	});

	it("returns undefined when cacheRead is 0 or total input is 0", () => {
		expect(cacheHitPercent({ input: 1000, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
		expect(cacheHitPercent({ input: 0, cacheRead: 0, cacheWrite: 0 })).toBeUndefined();
	});
});

describe("computePathStats", () => {
	it("aggregates branch stats and finds previousContextTokens across compaction", () => {
		const t1 = makeNode("t1", null, {
			childIds: ["compaction", "sibling"],
			llmCallCount: 1,
			toolCallCount: 0,
			totalUsage: makeUsage({ input: 1000, output: 200, cacheRead: 0, totalTokens: 1200, costTotal: 0.01 }),
			steps: [
				{
					entryId: "a1",
					kind: "llm_call",
					timestamp: 1,
					preview: "r1",
					usage: makeUsage({ totalTokens: 1200 }),
				},
			],
		});
		const sibling = makeNode("sibling", "t1", {
			llmCallCount: 3,
			toolCallCount: 2,
			totalUsage: makeUsage({ input: 9999, output: 999, totalTokens: 10_998, costTotal: 0.99 }),
		});
		const compaction = makeNode("compaction", "t1", {
			kind: "compaction",
			childIds: ["t2"],
			steps: [{ entryId: "compaction", kind: "compaction", timestamp: 2, preview: "compacted" }],
		});
		const t2 = makeNode("t2", "compaction", {
			llmCallCount: 2,
			toolCallCount: 1,
			totalUsage: makeUsage({
				input: 100,
				output: 300,
				cacheRead: 800,
				cacheWrite: 50,
				totalTokens: 1250,
				costTotal: 0.02,
			}),
			steps: [
				{
					entryId: "a2",
					kind: "llm_call",
					timestamp: 3,
					preview: "r2",
					usage: makeUsage({ totalTokens: 900 }),
				},
			],
		});

		const snapshot: SessionTreeSnapshot = {
			sessionId: "s1",
			activeLeafId: "t2",
			rootIds: ["t1"],
			nodes: [t1, sibling, compaction, t2],
			branchCount: 2,
		};

		const stats = computePathStats(snapshot, "t2");
		expect(stats).toEqual({
			nodeCount: 3,
			turnCount: 2,
			llmCallCount: 3,
			toolCallCount: 1,
			previousContextTokens: 1200,
			usage: {
				input: 1100,
				output: 500,
				cacheRead: 800,
				cacheWrite: 50,
				totalTokens: 2450,
				costTotal: 0.03,
			},
		});
	});
});
