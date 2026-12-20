import { createEmptySessionState, type ToolCallState, type TranscriptItem } from "@argonium/shared";
import { expect, it } from "vitest";
import { historyPage, pagedEnvelope, recentState } from "./history.ts";

function tool(id: string, parentToolCallId?: string): ToolCallState {
	return { toolCallId: id, parentToolCallId, name: "bash", args: {}, status: "done" };
}

function fixture() {
	const state = createEmptySessionState({ sessionId: "s", cwd: "/test" });
	for (let i = 0; i < 165; i++) {
		const id = `t${i}`;
		state.items.push(
			{ kind: "user", id: `u${i}`, timestamp: i, imageCount: 0, text: `${i}` },
			{
				kind: "assistant",
				id: `a${i}`,
				timestamp: i,
				streaming: false,
				blocks: [{ type: "toolCall", toolCallId: id, name: "bash", args: {} }],
			},
		);
		state.tools[id] = tool(id);
	}
	state.tools.nested = tool("nested", "t90");
	state.tools.live = { ...tool("live"), status: "running" };
	return state;
}

it("reassembles all turns without unrelated tool logs; retains active and nested tools", () => {
	const state = fixture();
	const first = recentState(state);
	expect(first.history).toEqual({ before: "u85", remaining: 85 });
	expect(first.tools.nested).toBeDefined();
	expect(first.tools.live).toBeDefined();
	expect(first.tools.t84).toBeUndefined();
	const second = historyPage(state, 170);
	expect(second.history).toEqual({ before: "u5", remaining: 5 });
	const third = historyPage(state, 10);
	expect(third.history).toBeUndefined();
	expect([...third.items, ...second.items, ...first.items]).toEqual(state.items);
	expect({ ...third.tools, ...second.tools, ...first.tools }).toEqual(state.tools);
});

it("never splits an oversized turn", () => {
	const state = fixture();
	state.tools.t164!.output = "a".repeat(600_000);
	const items: TranscriptItem[] = recentState(state).items;
	expect(items).toEqual(state.items.slice(-2));
});

it("compresses large repeated tool output only for paged live events, without mutating replay", () => {
	const previous = fixture();
	const head = "😀".repeat(4000);
	const tail = "尾".repeat(300);
	previous.tools.live!.output = `${head}old${tail}`;
	const event = {
		type: "tool_ended" as const,
		toolCallId: "live",
		output: `${head}new${tail}`,
		imageCount: 0,
		isError: false,
	};
	const sent = pagedEnvelope({ sessionId: "s", seq: 9, event }, previous);
	expect(sent.reuse).toEqual({ head: head.length, tail: tail.length, length: event.output.length });
	expect(sent.event).toMatchObject({ output: "new" });
	expect(event.output).toBe(`${head}new${tail}`);
});
