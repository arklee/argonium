import { expect, test } from "vitest";
import { sharedMessages } from "./collaboration.ts";

test("members only receive plain user and completed assistant text", () => {
	const messages = sharedMessages({
		items: [
			{ kind: "user", id: "one", text: "question", author: "hidden", timestamp: 1, imageCount: 1 },
			{
				kind: "assistant",
				id: "two",
				timestamp: 2,
				streaming: false,
				blocks: [
					{ type: "thinking", text: "hidden" },
					{ type: "text", text: "answer" },
					{ type: "toolCall", toolCallId: "secret", name: "bash", args: { command: "sensitive" } },
				],
			},
			{ kind: "assistant", id: "three", timestamp: 3, streaming: true, blocks: [{ type: "text", text: "not ready" }] },
		],
	});
	expect(messages).toEqual([
		{ role: "user", text: "question" },
		{ role: "assistant", text: "answer" },
	]);
});
