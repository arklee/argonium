import { describe, expect, it } from "vitest";
import { sessionUsage } from "./tree-stats";
import { hitPercent, inputTokens, turnUsage } from "./usage";

describe("composer usage", () => {
	it("sums completed requests since the latest user message and weights hits by input volume", () => {
		const user = { kind: "user" as const, id: "u", text: "hi", timestamp: 0, imageCount: 0 };
		const answer = {
			kind: "assistant" as const,
			id: "a",
			blocks: [],
			streaming: false,
			timestamp: 1,
			usage: { input: 50, output: 10, cacheRead: 40, cacheWrite: 10, totalTokens: 110, costTotal: 0.01 },
		};
		const items = [
			user,
			answer,
			{ ...user, id: "u2" },
			{ ...answer, id: "a2" },
			{ ...answer, id: "a3", usage: { ...answer.usage, cacheRead: 240, totalTokens: 310 } },
			{ ...answer, id: "live", streaming: true },
		];
		const turn = turnUsage(items);
		expect(inputTokens(turn)).toBe(400);
		expect(hitPercent(turn)).toBe(70);
		expect(turn).toMatchObject({ output: 20, totalTokens: 420, costTotal: 0.02 });
		expect(sessionUsage(items)).toMatchObject({ output: 30, totalTokens: 530, costTotal: 0.03 });
		expect(turnUsage([...items, user]).totalTokens).toBe(0);
	});
	it("distinguishes cold input from no measurement", () => {
		const empty = turnUsage([]);
		expect(hitPercent(empty)).toBeUndefined();
		expect(hitPercent({ ...empty, input: 100 })).toBe(0);
	});
});
