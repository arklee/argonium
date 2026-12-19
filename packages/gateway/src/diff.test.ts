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
