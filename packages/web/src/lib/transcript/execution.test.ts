import type { ToolCallState } from "@argonium/shared";
import { expect, it } from "vitest";
import { buildSegments } from "./build";
import { executionEntries, failedCall, matchesCall } from "./execution";
import { projectRows } from "./rows";
import type { AssistantItem, CallRef, Tools } from "./types";

const shell: CallRef = {
	toolCallId: "cmd",
	name: "bash",
	args: { description: "Install dependencies" },
	display: { kind: "shell", title: "bash", command: "cd app\nnpm run TEST" },
};

it("indexes the full command and both paths of a move without including edited contents", () => {
	expect(matchesCall(shell, "npm run test")).toBe(true);
	const change: CallRef = {
		toolCallId: "edit",
		name: "edit",
		args: { content: "private" },
		display: { kind: "file_change", title: "edit", files: [{ path: "old/file", movePath: "new/file", op: "move" }] },
	};
	for (const query of ["new/", "old/", "edit"]) expect(matchesCall(change, query)).toBe(true);
	expect(matchesCall(change, "private")).toBe(false);
});

it("links nested calls and pinned tools to the exact display row across intermediate replies", () => {
	const message: AssistantItem = {
		kind: "assistant",
		id: "a",
		timestamp: 1,
		streaming: false,
		blocks: [
			{ type: "toolCall", ...shell },
			{ type: "text", text: "I checked." },
			{
				type: "toolCall",
				toolCallId: "vm",
				name: "codemode",
				args: {},
				display: { kind: "script", title: "script", language: "javascript", source: "read()" },
			},
			{ type: "toolCall", toolCallId: "agent", name: "Agent", args: {} },
		],
	};
	const tools: Tools = {
		vm: { name: "codemode", toolCallId: "vm", args: {}, status: "done", output: "ok" },
		child: { name: "read", toolCallId: "child", args: { path: "foo" }, parentToolCallId: "vm", status: "done" },
	};
	const segments = buildSegments([message], tools, { running: false, isPinned: (call) => call.name === "Agent" });
	const rows = projectRows(segments).rows.filter((row) => row.kind === "group" || row.kind === "pinned");
	const entries = segments.flatMap((segment) => (segment.type === "turn" ? executionEntries(segment.turn) : []));
	expect(entries.map((e) => (e.step.type === "thought" ? "thought" : e.step.call.toolCallId))).toEqual([
		"cmd",
		"child",
		"vm",
		"agent",
	]);
	expect(entries.map((e) => e.rowKey)).toEqual([rows[0]?.key, rows[1]?.key, rows[1]?.key, rows[2]?.key]);
});

it("distinguishes failed and blocked operations from live and successful ones", () => {
	const tool: ToolCallState = { name: "bash", toolCallId: "cmd", args: {}, status: "running" };
	expect(failedCall(tool)).toBe(false);
	expect(failedCall({ ...tool, status: "blocked" })).toBe(true);
	expect(failedCall({ ...tool, status: "error" })).toBe(true);
	expect(failedCall({ ...tool, status: "done", process: { id: 1, status: "failed", startedAt: 1, output: "" } })).toBe(
		true,
	);
});

it("counts commands which ran and failed, without claiming blocked commands ran", () => {
	const item: AssistantItem = {
		kind: "assistant",
		id: "a",
		timestamp: 1,
		streaming: false,
		blocks: ["done", "error", "blocked"].map((id) => ({ type: "toolCall", ...shell, toolCallId: id })),
	};
	const tools: Tools = {};
	for (const status of ["done", "error", "blocked"] as const)
		tools[status] = { toolCallId: status, status, name: "bash", args: {} };
	const [segment] = buildSegments([item], tools, { running: false, isPinned: () => false });
	if (segment?.type !== "turn" || segment.turn.entries[0]?.type !== "group") throw Error("missing group");
	expect(segment.turn.entries[0].group.summary).toMatchObject({
		counts: [{ category: "command", count: 2 }],
		failed: 2,
	});
});
