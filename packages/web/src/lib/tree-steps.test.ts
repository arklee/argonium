import type { SessionTreeStep } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { requestSummary } from "@/components/inspector/labels";
import { buildTurnTimeline, findToolCall, requestTiming, summarizeToolArgs, timingSpan } from "./tree-steps";

const user: SessionTreeStep = { entryId: "u", kind: "user", timestamp: 1, preview: "hi" };
const llm1: SessionTreeStep = {
	entryId: "a1",
	kind: "llm_call",
	timestamp: 2,
	preview: "",
	toolCalls: [
		{ id: "c1", name: "read", argsJson: '{\n  "path": "a.ts"\n}' },
		{ id: "c2", name: "bash", argsJson: '{\n  "command": "ls"\n}' },
	],
};
const r1: SessionTreeStep = { entryId: "t1", kind: "tool_result", timestamp: 3, preview: "x", toolCallId: "c1" };
const r2: SessionTreeStep = { entryId: "t2", kind: "tool_result", timestamp: 4, preview: "y", toolCallId: "c2" };
const orphan: SessionTreeStep = { entryId: "t3", kind: "tool_result", timestamp: 5, preview: "z" };
const llm2: SessionTreeStep = { entryId: "a2", kind: "llm_call", timestamp: 6, preview: "done" };

describe("buildTurnTimeline", () => {
	it("nests results under the call that issued them", () => {
		const items = buildTurnTimeline([user, llm1, r1, r2, orphan, llm2]);
		expect(items.map((i) => (i.type === "llm" ? `llm:${i.step.entryId}` : i.step.entryId))).toEqual([
			"u",
			"llm:a1",
			"t3",
			"llm:a2",
		]);
		const first = items[1];
		expect(first?.type === "llm" && first.calls.map((c) => c.result?.entryId)).toEqual(["t1", "t2"]);
	});

	it("keeps calls without a result", () => {
		const items = buildTurnTimeline([llm1]);
		expect(items[0]?.type === "llm" && items[0].calls.every((c) => !c.result)).toBe(true);
	});
});

describe("findToolCall", () => {
	it("finds by call id or by result entry id", () => {
		const steps = [user, llm1, r1, r2];
		expect(findToolCall(steps, { toolCallId: "c2" })?.result?.entryId).toBe("t2");
		expect(findToolCall(steps, { resultEntryId: "t1" })?.call.name).toBe("read");
		expect(findToolCall(steps, { resultEntryId: "u" })).toBeUndefined();
	});
});

describe("summarizeToolArgs", () => {
	it("prefers the first string value", () => {
		expect(summarizeToolArgs('{"path":"a.ts","limit":3}')).toBe("a.ts");
		expect(summarizeToolArgs('{"n":1}')).toBe('{"n":1}');
		expect(summarizeToolArgs("{}")).toBe("");
		expect(summarizeToolArgs('{"broken')).toBe('{"broken');
	});
});

describe("request rows", () => {
	const llm: SessionTreeStep = {
		entryId: "a",
		kind: "llm_call",
		timestamp: 1000,
		durationMs: 400,
		preview: "",
		toolCalls: [
			{ id: "x", name: "bash", argsJson: '{"command":"ls -la"}' },
			{ id: "y", name: "bash", argsJson: '{"command":"pwd"}' },
		],
	};
	const rx: SessionTreeStep = {
		entryId: "rx",
		kind: "tool_result",
		timestamp: 1300,
		durationMs: 250,
		preview: "",
		toolCallId: "x",
	};
	const ry: SessionTreeStep = {
		entryId: "ry",
		kind: "tool_result",
		timestamp: 1200,
		durationMs: 150,
		preview: "",
		toolCallId: "y",
	};

	it("times the model and the tools, overlapping parallel tools", () => {
		const [item] = buildTurnTimeline([llm, rx, ry]);
		if (item?.type !== "llm") throw new Error("expected a request");
		const timing = requestTiming(item);
		expect(timing).toEqual({ start: 600, modelEnd: 1000, toolStart: 1050, toolEnd: 1300 });
		expect(timingSpan([timing])).toEqual({ start: 600, end: 1300 });
		expect(requestSummary(item.calls)).toEqual({ tools: "bash × 2", script: false });
	});

	it("shows the arguments of a lone call, nested in a script or not", () => {
		const [item] = buildTurnTimeline([{ ...llm, toolCalls: [llm.toolCalls![0]!] }]);
		if (item?.type !== "llm") throw new Error("expected a request");
		expect(requestSummary(item.calls)).toEqual({ tools: "bash", args: "ls -la", script: false });
		const script = {
			call: {
				id: "s",
				name: "run_code",
				argsJson: "{}",
				display: { kind: "script" as const, title: "run_code", language: "typescript", source: "" },
			},
			llmStep: llm,
			result: { ...rx, nestedCalls: [{ id: "n", name: "read", status: "ok" as const, argsJson: '{"path":"a.ts"}' }] },
		};
		expect(requestSummary([script])).toEqual({ tools: "read", args: "a.ts", script: true });
	});
});
