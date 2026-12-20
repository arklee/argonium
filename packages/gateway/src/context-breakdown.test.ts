import type { Message } from "@earendil-works/pi-ai";
import { fauxAssistantMessage } from "@earendil-works/pi-ai/providers/faux";
import { estimateTextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { describe, expect, it } from "vitest";
import { contextBreakdown } from "./context-breakdown.ts";

describe("active context accounting", () => {
	it("counts only the selected patch format without changing measured usage or history", () => {
		const tool = {
			name: "apply_patch",
			description: "Patch",
			parameters: { type: "object", properties: { input: { type: "string" } }, required: ["input"] },
		};
		const grammar = {
			...tool,
			constrainedSampling: { type: "grammar" as const, variants: { openai_lark: "x".repeat(1000) } },
		};
		const messages: Message[] = [{ role: "system", content: "", timestamp: 1, toolsAdded: [grammar] }];
		const original = structuredClone(messages);
		const count = (enabled: boolean) => contextBreakdown("id", messages, 10000, true, undefined, enabled).totalTokens!;
		expect(count(false)).toBe(estimateTextTokens(JSON.stringify([tool])));
		expect(count(true)).toBeGreaterThan(count(false));
		expect(count(true)).toBeLessThan(estimateTextTokens(JSON.stringify([grammar])));
		expect(messages).toEqual(original);
		const answer = fauxAssistantMessage("ok", { timestamp: 2 });
		answer.usage.totalTokens = 1500;
		messages.push(answer);
		expect(count(false)).toBe(1500);
		expect(count(true)).toBe(1500);
	});

	it("folds system patches, separates tool calls from definitions and apportions the measured window", () => {
		const answer = fauxAssistantMessage("done", { timestamp: 6 });
		answer.usage.totalTokens = 1111;
		const messages: Message[] = [
			{
				role: "system",
				content: "secret instructions",
				timestamp: 1,
				sections: { "project-instructions": "secret project", removed: "obsolete", skills: "available skills" },
				toolsAdded: ["read", "mcp__issues__list", "gone"].map((name) => ({
					name,
					description: "secret",
					parameters: {},
				})),
			},
			{ role: "system", content: "", timestamp: 2, sections: { removed: null }, toolsRemoved: [{ name: "gone" }] },
			{ role: "user", content: "secret query", timestamp: 3 },
			fauxAssistantMessage(
				{ type: "toolCall", id: "call", name: "read", arguments: { path: "/secret/design/SKILL.md" } },
				{ timestamp: 4 },
			),
			{
				role: "toolResult",
				toolCallId: "call",
				toolName: "read",
				content: [{ type: "text", text: "secret skill".repeat(50) }],
				isError: false,
				timestamp: 5,
			},
			answer,
		];
		const result = contextBreakdown("id", messages, 100000, true);
		expect(result.estimated).toBe(false);
		expect(result.totalTokens).toBe(1111);
		expect(result.categories.reduce((n, c) => n + c.tokens, 0)).toBe(1111);
		for (const category of result.categories)
			expect(category.items?.reduce((n, item) => n + item.tokens, 0)).toBe(category.tokens);
		const groups = Object.fromEntries(result.categories.map((c) => [c.key, c.items?.map((i) => i.name)]));
		expect(groups).toMatchObject({
			memoryFiles: ["project-instructions"],
			systemTools: ["read"],
			mcpTools: ["mcp__issues__list"],
			toolCalls: ["read"],
			skills: ["design", "skills"],
		});
		expect(JSON.stringify(result)).not.toMatch(/secret|gone|removed/);
	});
	it("estimates after compaction instead of reusing a pre-summary measurement", () => {
		const older = fauxAssistantMessage("old answer", { timestamp: 1 });
		older.usage.totalTokens = 99000;
		const result = contextBreakdown(
			"id",
			[{ role: "user", content: "summary", timestamp: 2 }, older],
			128000,
			false,
			2,
		);
		expect(result.estimated).toBe(true);
		expect(result.totalTokens).toBeLessThan(100);
		expect(result.autocompact.remainingTokens).toBeNull();
		expect(result.lastCompactionAt).toBe(2);
	});
	it("assigns failed skill reads to tool results and accounts for new content after a measured request", () => {
		const call = fauxAssistantMessage(
			{ type: "toolCall", id: "call", name: "read", arguments: { path: "SKILL.md" } },
			{ timestamp: 1 },
		);
		call.usage.totalTokens = 509;
		const result = contextBreakdown(
			"id",
			[
				call,
				{
					role: "toolResult",
					toolCallId: "call",
					toolName: "read",
					content: [{ type: "text", text: "missing" }],
					isError: true,
					timestamp: 2,
				},
			],
			128000,
			true,
		);
		expect(result.totalTokens).toBe(511);
		expect(result.estimated).toBe(true);
		expect(result.categories.map((c) => c.key)).toEqual(["toolCalls"]);
	});
});
