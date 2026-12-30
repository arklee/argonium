import { applySessionEvent, createEmptySessionState, type ToolCallState } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { eventsBetween } from "./diff.ts";
import {
	type DurableEntry,
	JOB_ENTRY,
	projectSession,
	queuedSubmissionIds,
	type SessionMeta,
	USER_ENTRY,
} from "./project.ts";

const tool: ToolCallState = {
	name: "bash",
	toolCallId: "t",
	args: { command: "pwd" },
	output: "甲".repeat(900),
	status: "running",
};
function state(call: ToolCallState) {
	return { ...createEmptySessionState({ sessionId: "unit", cwd: "/work" }), tools: { t: call } };
}
function replay(from: ToolCallState, to: ToolCallState) {
	const before = state(from),
		after = state(to);
	const result = eventsBetween(before, after);
	expect(result.exact).toBe(true);
	expect(result.events.reduce(applySessionEvent, before)).toEqual(after);
	return result.events;
}
describe("live tool and process wire stream", () => {
	it("checks the whole large prefix, UTF-16 offsets and running status", () => {
		const prefix = "甲✅😀".repeat(128 * 1024);
		const before = { ...tool, output: `${prefix}a` };
		const after = { ...before, output: `${before.output}😀` };
		expect(replay(before, after)).toEqual([
			{ type: "tool_output_delta", toolCallId: "t", offset: before.output.length, delta: "😀" },
		]);
		for (const output of [`${prefix}b`, `${prefix}b😀`, prefix, ""]) {
			expect(replay(before, { ...before, output })).toEqual([{ type: "tool_updated", toolCallId: "t", output }]);
		}
		expect(replay({ ...before, status: "pending" }, after).map((e) => e.type)).toEqual([
			"tool_started",
			"tool_updated",
		]);
		const changed = state({ ...after, args: { command: "ls" } });
		expect(eventsBetween(state(before), changed)).toEqual({
			exact: false,
			events: [{ type: "reset", state: changed }],
		});
	});
	it("appends only the suffix, replaces clipped tails, then sends authoritative failure", () => {
		const next = { ...tool, output: `${tool.output}✅` };
		const events = replay(tool, next);
		expect(JSON.stringify(events).length).toBeLessThan(200);
		expect(events[0]?.type).toBe("tool_output_delta");
		expect(applySessionEvent(state(next), events[0]!)).toEqual(state(next));
		const clipped = { ...next, output: "尾部" };
		expect(replay(next, clipped)[0]?.type).toBe("tool_updated");
		expect(replay(clipped, { ...clipped, status: "error", imageCount: 0 })[0]?.type).toBe("tool_ended");
	});
	it("does not resend the parent result while process output grows or replace an unrelated process", () => {
		const process = { id: 1, output: "x".repeat(2000), startedAt: 10, status: "running" as const };
		const before = { ...tool, status: "done" as const, imageCount: 0, process };
		const next = { ...before, process: { ...process, output: `${process.output}!\n` } };
		const events = replay(before, next);
		expect(events.map((e) => e.type)).toEqual(["tool_output_delta"]);
		expect(JSON.stringify(events).length).toBeLessThan(200);
		const different = state({ ...before, process: { ...process, id: 2 } });
		expect(applySessionEvent(different, events[0]!)).toBe(different);
		expect(
			replay(next, { ...next, process: { ...next.process, status: "exited", exitCode: 7 } }).map((e) => e.type),
		).toEqual(["exec_process"]);
	});
	it("keeps snapshot fallback for unsupported changes", () => {
		const before = state(tool);
		const after = { ...before, cwd: "/other" };
		expect(eventsBetween(before, after)).toEqual({ exact: false, events: [{ type: "reset", state: after }] });
	});
});

const meta: SessionMeta = {
	cwd: "/work",
	sessionId: "test",
	sessionPath: "/test",
	permissionMode: "read-only",
	planMode: { active: false, planPath: "plan.md" },
	modelInfo: () => undefined,
	branchPoints: () => undefined,
	previewOf: () => undefined,
};

it("replays a mutable long view like a cold projection across branch, reset and truncation", () => {
	const entries: DurableEntry[] = Array.from({ length: 2000 }, (_, id) => ({
		id,
		kind: "pi.user",
		model: [{ role: "user", content: `m${id}` }],
	}));
	const usage = { input: 50, output: 10, cacheRead: 0, cacheWrite: 0, totalTokens: 60 };
	entries.push({ id: 2000, kind: "pi.assistant", model: [{ role: "assistant", timestamp: 99, usage }] });
	const message = { role: "assistant", timestamp: 99, content: "文".repeat(256 * 1024) };
	const docs: Record<string, unknown> = { "pi.live": { run: { taskId: 1 }, generation: { message } } };
	const view = { entries, docs };
	let previous = projectSession(view, meta, []);
	const refresh = () => {
		const target = projectSession(view, meta, []);
		expect(target).toEqual(projectSession(structuredClone(view), meta, []));
		const { events } = eventsBetween(previous, target);
		previous = events.reduce(applySessionEvent, previous);
		expect(previous).toEqual(target);
		return events;
	};
	message.content += "✅";
	expect(refresh()).toEqual([
		{ type: "assistant_delta", itemId: "a99.2", contentIndex: 0, blockType: "text", delta: "✅" },
	]);
	message.content = "short";
	expect(refresh()[0]?.type).toBe("item_replaced");
	entries[123] = { ...entries[123]!, model: [{ role: "user", content: "replaced" }] };
	expect(refresh()[0]?.type).toBe("item_replaced");
	entries.push({ id: 2001, kind: "pi.reset", model: [{ role: "user", content: "reset" }] });
	docs["pi.live"] = {};
	expect(refresh()[0]?.type).toBe("reset");
	expect(refresh()).toEqual([]);
	entries.length = 10;
	expect(refresh()[0]?.type).toBe("reset");
	expect(previous.lastUsage).toBeUndefined();
});

it("keeps the executed file link across history reloads and truncated CodeMode arguments", () => {
	const block = { type: "toolCall", id: "e", name: "edit", arguments: { path: "a　b" } };
	const entries: DurableEntry[] = [
		{ id: 1, kind: "pi.assistant", model: [{ role: "assistant", content: [block] }] },
		{
			id: 2,
			kind: "pi.tool-result",
			model: [{ role: "tool", toolCallId: "e", details: { filePath: "a b", diff: "changed" } }],
		},
		{
			id: 3,
			kind: "pi.tool-result",
			model: [
				{
					role: "tool",
					toolCallId: "s",
					toolName: "codemode",
					details: {
						calls: [
							{ id: 1, name: "write", args: '{"content":"cut…', subject: { path: "@types/global.d.ts" }, status: "ok" },
						],
					},
				},
			],
		},
	];
	const view = { entries, docs: {} };
	for (const current of [view, view, structuredClone(view)]) {
		const state = projectSession(current, meta, []);
		expect(state.items[0]).toMatchObject({
			blocks: [{ args: { path: "a b" }, display: { files: [{ path: "a b" }] } }],
		});
		expect(state.tools.e?.diffs).toEqual([{ path: "a b", diff: "changed" }]);
		expect(state.tools["s/c1"]?.display).toMatchObject({ files: [{ path: "@types/global.d.ts" }] });
	}
	expect(block.arguments.path).toBe("a　b");
});

it("invalidates committed tool results on preview and review changes without retaining live slots", () => {
	const entries: DurableEntry[] = [
		{
			id: 1,
			kind: "pi.assistant",
			model: [
				{
					role: "assistant",
					content: [
						{ type: "toolCall", id: "t", name: "edit" },
						{ type: "toolCall", id: "r", name: "read" },
					],
				},
			],
		},
		{ id: 2, kind: "pi.tool-result", model: [{ role: "tool", toolCallId: "t", content: "ok" }] },
	];
	const previews = [{ path: "a", diff: "one" }];
	let review: { path: string; diff: string } | undefined;
	const options = { ...meta, previewOf: (id: string) => (id === "t" ? previews : undefined), editOf: () => review };
	const slot = { callId: "r", name: "read", status: "running", output: "first" };
	const view = { entries, docs: { "pi.live": { tools: [slot] } } };
	const first = projectSession(view, options, []);
	slot.output = "second";
	const next = projectSession(view, options, []);
	expect(next.tools.t).toBe(first.tools.t);
	expect(next.tools.r?.output).toBe("second");
	expect(first.tools.r?.output).toBe("first");
	view.docs["pi.live"].tools.length = 0;
	previews[0] = { path: "a", diff: "two" };
	const changed = projectSession(view, options, []);
	expect(changed.tools.t?.diffs).toEqual(previews);
	expect(first.tools.t?.diffs?.[0]?.diff).toBe("one");
	expect(changed.tools.r?.status).toBe("pending");
	review = { path: "a", diff: "reviewed" };
	expect(projectSession(view, options, []).tools.t?.diffs).toEqual([review]);
});

it("keeps job notices out of both the composer and clearQueue", () => {
	const items = [{ id: 1, mode: "followUp", content: "job ended", entry: { kind: JOB_ENTRY } }];
	const docs = { "pi.live": { run: { taskId: 9 } }, "pi.inbox": { items } };
	const jobs = { entries: [], docs };
	expect(projectSession(jobs, meta, []).queue).toEqual({ steering: [], followUp: [] });
	expect(queuedSubmissionIds(jobs)).toEqual([]);

	const mixed = [
		...items,
		{ id: 2, mode: "followUp", content: "later" },
		{ id: 3, mode: "steer", content: "now", entry: { kind: USER_ENTRY } },
	];
	const view = { entries: [], docs: { ...docs, "pi.inbox": { items: mixed } } };
	expect(projectSession(view, meta, []).queue).toEqual({
		steering: ["now"],
		followUp: ["later"],
		pending: { runId: "9", ids: ["3", "2"], hasImages: false },
	});
	expect(queuedSubmissionIds(view)).toEqual([2, 3]);
});

it("shares committed messages while keeping live deltas, branches, and duplicate timestamps independent", () => {
	const message = { role: "assistant", content: "answer", timestamp: 42 };
	const entry: DurableEntry = { id: 12, kind: "pi.assistant", model: [message] };
	const user: DurableEntry = { id: 11, kind: "pi.user", model: [{ role: "user", content: "hello" }] };
	const view = (entries: DurableEntry[], content: string) =>
		projectSession(
			{ entries, docs: { "pi.live": { generation: { message: { role: "assistant", content, timestamp: 42 } } } } },
			meta,
			[],
		);
	const a = view([user, entry], "a"),
		b = view([user, entry], "ab");
	expect(a.items[0]).toBe(b.items[0]);
	expect(a.items[1]).toBe(b.items[1]);
	expect(b.items[2]).toMatchObject({ id: "a42.2", blocks: [{ type: "text", text: "ab" }] });
	const branch = view([{ ...entry, id: 10, model: [{ ...message, content: "replaced" }] }, entry], "abc");
	expect(branch.items[0]).toMatchObject({ id: "a42", blocks: [{ type: "text", text: "replaced" }] });
	expect(branch.items[1]?.id).toBe("a42.2");
	expect(a.items[1]?.id).toBe("a42");
});
