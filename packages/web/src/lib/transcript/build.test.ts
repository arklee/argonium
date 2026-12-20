import { describe, expect, it } from "vitest";
import {
	buildSegments,
	categoryOf,
	projectSegments,
	reviewHistory,
	summarizeCalls,
	thoughtTitle,
	turnCalls,
	turnChanges,
	turnDiffFor,
} from "./build";
import { clearTranscriptCache, transcriptCache } from "./cache";
import { executionRequests } from "./execution";

import { projectRows } from "./rows";
import type { AssistantItem, CallRef, NoticeItem, Tools, Turn } from "./types";

describe("incremental projection", () => {
	const user = (id: string) => ({ kind: "user" as const, id, text: id, imageCount: 0, timestamp: 1 });
	const result = (held: boolean) =>
		({
			kind: "notice",
			id: held ? "held" : "resume",
			variant: "subagent",
			title: "results",
			timestamp: 11,
			subagent: { event: "results", subagentIds: ["x"], held },
		}) as NoticeItem;
	function scenario() {
		let prev: ReturnType<typeof projectSegments> | undefined;
		let rows: ReturnType<typeof projectRows> | undefined;

		const isPinned = (call: CallRef) => call.name === "pin";
		function frame(items: Parameters<typeof buildSegments>[0], running = false, tools: Tools = {}) {
			const options = { running, isPinned };
			const full = buildSegments(items, tools, options);
			prev = projectSegments(items, tools, options, prev);
			expect(prev.segments).toEqual(full);
			const live = running ? { status: { type: "working" as const }, startedAt: 10 } : undefined;
			rows = projectRows(prev.segments, rows, live);
			expect(rows.rows).toEqual(projectRows(full, undefined, live).rows);
			return { segments: prev.segments, rows: rows.rows };
		}
		return { frame };
	}
	const shell = (id: string) => ({
		...call(id, "bash"),
		display: { kind: "shell" as const, title: "bash", command: "bun test" },
	});
	const receipt: NoticeItem = {
		kind: "notice",
		id: "job",
		variant: "info",
		title: "[background job abcdef ended after 8s] [exit code: 0]",
		timestamp: 9000,
		text: "result A",
		shell: { toolCallId: "cmd", additional: [] },
	};
	it("folds linked successes without splitting calls or dropping mixed-batch failures", () => {
		const { frame } = scenario();
		const start = assistant("a", [shell("cmd"), shell("other")], { stopReason: "toolUse" });
		const end = assistant("b", [call("read")], { stopReason: "stop" });
		frame([start], true);
		const { rows } = frame([start, receipt, end]);
		expect(rows.map((row) => row.kind)).toEqual(["group", "footer"]);
		expect(rows[0]).toMatchObject({ group: { steps: [{ call: { completion: { text: "result A" } } }, {}, {}] } });
		const failure = { title: "[background job 123456 ended after 3s] [exit code: 1]", toolCallId: "other" };
		const batch = { ...receipt, shell: { toolCallId: "cmd", additional: [failure] } };
		const mixed = frame([start, batch, end]);
		expect(mixed.rows[1]).toMatchObject({
			kind: "turnNotice",
			item: { title: failure.title, text: undefined, shell: { toolCallId: "other", additional: [] } },
		});
		expect(batch.shell.additional).toEqual([failure]);
		const late = { ...failure, title: "[background job 123456 ended after 3s] [exit code: 0]", text: "result B" };
		const success = { ...receipt, shell: { toolCallId: "cmd", additional: [late] } };
		const other = {
			...shell("other"),
			status: "done" as const,
			process: { id: 0x123456, startedAt: 6000, durationMs: 3001, status: "exited" as const, output: "" },
		};
		const completed = frame([start, success, end], false, { other });
		expect(completed.rows[0]).toMatchObject({
			group: { steps: [{}, { call: { completion: { text: "result B" } } }, {}] },
		});
	});
	it("keeps passive evidence on the owner, without waking a final answer or splitting a later tool loop", () => {
		const { frame } = scenario();
		const passive = { ...receipt, shell: { ...receipt.shell!, passive: true } };
		const start = [
			user("one"),
			assistant("answer", [shell("cmd"), text("done")], { stopReason: "stop", completedAt: 50 }),
		];
		frame(start);
		const idle = frame([...start, passive], true);
		expect(idle.rows.map((r) => r.kind)).toEqual(["user", "group", "reply", "footer", "status"]);
		expect(idle.rows[2]).toMatchObject({ reply: { final: true }, turn: { status: "done", workMs: 49 } });
		const later = [...start, user("two"), assistant("next", [call("first")], { stopReason: "toolUse" })];
		frame(later, true);
		frame([...later, passive], true);
		const { rows } = frame([...later, passive, assistant("last", [call("second")])]);
		const groups = rows.filter((r) => r.kind === "group");
		expect(groups).toHaveLength(2);
		expect(groups[1]?.group.steps).toHaveLength(2);
		expect(executionRequests(groups[0]!.turn, {})[0]?.calls[0]?.call.completion?.text).toBe("result A");
	});
	it("requires a visible earlier launch and a unique completed process for legacy results", () => {
		const { frame } = scenario();
		const start = assistant("a", [shell("cmd"), shell("duplicate")], { stopReason: "stop" });
		const legacy = { ...receipt, shell: undefined };
		const process = { id: 0xabcdef, startedAt: 1, status: "exited" as const, output: "" };
		const cmd = { ...shell("cmd"), status: "done" as const, process };
		const live = { ...cmd, process: { ...process, status: "running" as const } };
		const linked = [start, receipt];
		expect(frame(linked, false, { cmd: live }).rows.some((r) => r.kind === "turnNotice")).toBe(true);
		expect(frame(linked, false, { cmd }).rows.some((r) => r.kind === "turnNotice")).toBe(false);
		const items = [start, legacy];
		expect(frame(items).rows.at(-1)?.kind).toBe("notice");
		expect(frame(items, false, { cmd }).rows.at(-1)?.kind).toBe("footer");
		const duplicate = { ...cmd, toolCallId: "duplicate" };
		expect(frame(items, false, { cmd, duplicate }).rows.at(-1)?.kind).toBe("notice");
		expect(frame([receipt, start], false, { cmd }).rows[0]?.kind).toBe("notice");
		const bad = { ...receipt, shell: { toolCallId: "unknown", additional: [] } };
		expect(frame([start, bad], false, { cmd }).rows.some((r) => r.kind === "turnNotice")).toBe(true);
	});
	it("refolds polls in later turns once their command reports a process", () => {
		const { frame } = scenario();
		const items = [
			user("u1"),
			assistant("a1", [call("cmd", "exec_command", { cmd: "watch" })], { stopReason: "stop" }),
			user("u2"),
			assistant("a2", [call("poll", "write_stdin", { session_id: 42 })], { stopReason: "stop" }),
		];
		const tools: Tools = {
			cmd: { toolCallId: "cmd", name: "exec_command", args: { cmd: "watch" }, status: "done" },
			poll: { toolCallId: "poll", name: "write_stdin", args: { session_id: 42 }, status: "done" },
		};
		frame(items, false, tools);
		const process = { id: 42, startedAt: 1, status: "running" as const, output: "" };
		frame(items, false, { ...tools, cmd: { ...tools.cmd!, process } });
	});
	it.each(["aborted", "error", "stop"] as const)(
		"reuses history through streaming, D55, %s, and branch replacement",
		(stopReason) => {
			const { frame } = scenario();
			const history = [user("u"), assistant("a", [thought("why"), text("answer")], { stopReason: "stop" })];
			frame(history);
			const resumed = [...history, result(false)];
			frame(resumed, true);
			const end = [...resumed, assistant("b", [text("second")], { stopReason })];
			frame(end);
			const base = [...end, result(false), result(true), user("v")];
			frame(base, true);
			const before = frame([...base, assistant("c", [text("x")], { streaming: true })], true);
			const items = [...base, assistant("c", [text("xy")], { streaming: true })];
			const after = frame(items, true);
			expect(after.segments[1]).toBe(before.segments[1]);
			expect(after.rows[1]).toBe(before.rows[1]);
			expect(after.rows.find((r) => r.key === "reply-a:1")).toBeDefined();
			frame(items);

			frame([user("branch"), ...items.slice(1)], false);
			frame([]);
		},
	);
	it("invalidates both script chains on insertion, approval, reparenting and removal", () => {
		const { frame } = scenario();
		const items = ["a", "b", "c"].flatMap((id) => [user(`u${id}`), assistant(id, [call(id, "codemode")])]);
		const script = (toolCallId: string) => ({
			toolCallId,
			name: "codemode",
			args: {},
			status: "done" as const,
			display: { kind: "script" as const, title: "script", language: "js", source: "" },
		});
		const base = { a: script("a"), b: script("b"), nested: { ...script("nested"), parentToolCallId: "a" } };
		const first = frame(items, false, base);
		const child = {
			toolCallId: "child",
			name: "pin",
			args: {},
			parentToolCallId: "nested",
			status: "pending" as const,
		};
		frame(items, false, { ...base, child });
		frame(items, false, { ...base, child: { ...child, status: "blocked" } });
		const moved = frame(items, false, { ...base, child: { ...child, parentToolCallId: "b" } });
		expect(moved.segments[5]).toBe(first.segments[5]);
		frame(items, false, base);
	});
	it("keeps 20 recent views and detaches deleted or disconnected views", () => {
		clearTranscriptCache();
		const a = transcriptCache("a"),
			b = transcriptCache("b");
		for (let i = 0; i < 18; i++) transcriptCache(String(i));
		expect(transcriptCache("a")).toBe(a);
		transcriptCache("c");
		expect(transcriptCache("b")).not.toBe(b);
		expect(transcriptCache("a")).toBe(a);
		clearTranscriptCache("a");
		expect(transcriptCache("a")).not.toBe(a);
		const c = transcriptCache("c");
		clearTranscriptCache();
		expect(transcriptCache("c")).not.toBe(c);
		clearTranscriptCache();
	});
});

const assistant = (id: string, blocks: AssistantItem["blocks"], extra: Partial<AssistantItem> = {}): AssistantItem => ({
	kind: "assistant",
	id,
	blocks,
	streaming: false,
	timestamp: 10,
	...extra,
});
const text = (text: string) => ({ type: "text" as const, text });
const thought = (text: string, redacted?: boolean) => ({
	type: "thinking" as const,
	text,
	...(redacted ? { redacted } : {}),
});
const call = (id: string, name = "read", args: unknown = {}) => ({
	type: "toolCall" as const,
	toolCallId: id,
	name,
	args,
});
const build = (
	items: AssistantItem[],
	tools: Tools = {},
	running = false,
	pinned: (c: CallRef) => boolean = () => false,
) => buildSegments(items, tools, { running, isPinned: pinned });
const turnFrom = (items: AssistantItem[], tools: Tools = {}, running = false): Turn =>
	build(items, tools, running).find((s) => s.type === "turn")!.turn;

describe("buildSegments", () => {
	it("keeps task changes between adjacent calls visible as activity boundaries", () => {
		const tools: Tools = {};
		for (const id of ["a", "b"]) {
			tools[id] = {
				name: "update_plan",
				toolCallId: id,
				args: {},
				status: "done",
				todo: { items: [{ id, step: `Step ${id}`, status: "in_progress" }] },
			};
		}
		const turn = turnFrom(
			[
				assistant("msg", [
					call("before"),
					call("a", "update_plan"),
					call("one"),
					call("two"),
					call("b", "update_plan"),
					call("three"),
					text("update"),
					call("four"),
				]),
			],
			tools,
		);
		expect(
			turn.entries.flatMap((entry) =>
				entry.type === "group" ? [[entry.group.taskTitle, entry.group.steps.length]] : [],
			),
		).toEqual([
			[undefined, 1],
			["Step a", 2],
			["Step b", 1],
			[undefined, 1],
		]);
	});

	it("keeps a multi-block reply below the card from streaming through completion or interruption", () => {
		const tools: Tools = {
			plan: {
				name: "update_plan",
				toolCallId: "plan",
				args: {},
				status: "done",
				todo: { items: [{ step: "work", status: "pending" }] },
			},
		};
		for (const [running, streaming] of [
			[true, true],
			[true, false],
			[false, false],
		] as const) {
			const segments = build(
				[assistant("msg", [text("intro"), call("plan", "update_plan"), text("answer"), text("more")], { streaming })],
				tools,
				running,
			);
			expect(
				projectRows(segments)
					.rows.slice(0, 4)
					.map((r) => r.kind),
			).toEqual(["reply", "todo", "reply", "reply"]);
		}
	});

	it("follows each turn with one task card, leaving its answer and the working line below", () => {
		const tools: Tools = {};
		for (const id of ["first", "second", "next"]) {
			tools[id] = {
				name: id === "second" ? "edit_tasks" : "update_plan",
				toolCallId: id,
				args: {},
				status: "done",
				todo: { items: [{ id, step: id, status: "pending" }] },
			};
		}
		const segments = buildSegments(
			[
				assistant("a", [call("first", "update_plan"), text("progress"), call("second", "edit_tasks")]),
				assistant("b", [text("answer")], { stopReason: "stop" }),
				{ kind: "user", id: "u", imageCount: 0, text: "more", timestamp: 11 },
				assistant("c", [call("next", "update_plan"), call("read")]),
			],
			tools,
			{ running: true, isPinned: () => false },
		);
		const { rows } = projectRows(segments, undefined, { status: { type: "working" } });
		expect(rows.map((row) => (row.kind === "todo" ? row.turn.todo?.callId : row.kind))).toEqual([
			"reply",
			"second",
			"reply",
			"footer",
			"user",
			"group",
			"next",
			"status",
		]);
	});

	it("keeps failed task updates visible and never revives a deleted list", () => {
		const tools: Tools = {
			a: { name: "edit_tasks", toolCallId: "a", args: {}, status: "done", todo: { items: [] } },
			b: { name: "edit_tasks", toolCallId: "b", args: {}, status: "error" },
		};
		const segments = build([assistant("a", [call("a", "edit_tasks"), call("b", "edit_tasks")])], tools);
		expect(projectRows(segments).rows.map((r) => r.kind)).toEqual(["group", "footer"]);
		expect(turnCalls((segments[0] as { turn: Turn }).turn).map((c) => c.toolCallId)).toEqual(["b"]);
	});

	it("avoids a temporary activity row while a task mutation is in flight, but shows errors", () => {
		const items = [assistant("a", [call("a", "edit_tasks")])];
		const tools: Tools = { a: { name: "edit_tasks", toolCallId: "a", args: {}, status: "running" } };
		expect(projectRows(build(items, tools, true)).rows).toEqual([]);
		tools.a!.status = "error";
		expect(projectRows(build(items, tools, true)).rows.map((row) => row.kind)).toEqual(["group"]);
	});

	it("folds process reads into the originating command, retaining errors and compact legacy polls", () => {
		const items = [assistant("a", [call("cmd", "exec_command"), call("root", "exec")])];
		const poll = {
			parentToolCallId: "root",
			name: "write_stdin",
			args: { session_id: 42, chars: "" },
			display: { kind: "process" as const, title: "write_stdin", action: "poll" as const, processId: 42 },
			status: "done" as const,
		};
		const tools: Tools = {
			cmd: {
				toolCallId: "cmd",
				name: "exec_command",
				args: { cmd: "watch" },
				status: "done",
				process: { id: 42, startedAt: 1, status: "running", output: "" },
			},
			root: {
				toolCallId: "root",
				name: "exec",
				args: {},
				status: "done",
				display: { kind: "script", title: "exec", source: "", language: "js" },
			},
			p1: { ...poll, toolCallId: "p1" },
			p2: { ...poll, toolCallId: "p2" },
		};
		const shown = (tools: Tools) =>
			turnFrom(items, tools).entries.flatMap((e) => (e.type === "group" ? e.group.steps.map((s) => s.key) : []));
		expect(shown(tools)).toEqual(["call:cmd"]);
		expect(shown({ ...tools, cmd: { ...tools.cmd!, process: undefined } })).toEqual(["call:cmd", "call:p1"]);
		expect(shown({ ...tools, p2: { ...tools.p2!, status: "error" } })).toEqual(["call:cmd", "call:p2"]);
		expect(shown({ ...tools, root: { ...tools.root!, status: "error" } })).toEqual(["call:cmd", "call:root"]);
	});

	it("keeps active and result-bearing job_output calls visible while folding bare still-running polls", () => {
		const items = [
			assistant("a", [
				call("cmd", "bash"),
				call("wait", "job_output"),
				call("poll", "job_output"),
				call("done", "job_output"),
			]),
		];
		const base = {
			name: "job_output",
			args: { job_id: "00002a" },
			display: { kind: "process" as const, title: "job_output", action: "poll" as const, processId: 42 },
		};
		const tools: Tools = {
			cmd: {
				toolCallId: "cmd",
				name: "bash",
				args: { command: "sleep 3" },
				status: "done",
				process: { id: 42, startedAt: 1, status: "running", output: "" },
			},
			wait: { ...base, toolCallId: "wait", status: "running" },
			poll: { ...base, toolCallId: "poll", status: "done", output: "[still running, 12s so far]" },
			done: { ...base, toolCallId: "done", status: "done", output: "late\n[exit code: 7]" },
		};
		const keys = turnFrom(items, tools).entries.flatMap((e) =>
			e.type === "group" ? e.group.steps.map((s) => s.key) : [],
		);
		expect(keys).toEqual(["call:cmd", "call:wait", "call:done"]);
	});
	it.each([
		{ name: "text separates groups", blocks: [thought("reason"), text("first"), call("a"), text("last")], groups: 2 },
		{
			name: "invisible blocks are skipped",
			blocks: [thought(" "), thought("hidden", true), text(" "), thought("visible")],
			groups: 1,
		},
	])("$name", ({ blocks, groups }) => {
		const turn = turnFrom([assistant("a", blocks)]);
		expect(turn.entries.filter((e) => e.type === "group")).toHaveLength(groups);
	});

	it("keeps thoughts and calls across assistant items and does not split on category", () => {
		const turn = turnFrom([
			assistant("a", [thought("h"), call("1")]),
			assistant("b", [call("2", "bash"), text("answer")]),
		]);
		expect(turn.entries.map((e) => e.type)).toEqual(["group", "reply"]);
		expect(turn.entries[0]?.type === "group" ? turn.entries[0].group.steps : []).toHaveLength(3);
	});

	it("shows reads dispatched by a resumed VM alongside the wait output", () => {
		const tools: Tools = {
			w: {
				toolCallId: "w",
				name: "wait",
				args: { cell_id: "cell" },
				status: "done",
				output: "result",
				display: { kind: "script_wait", title: "wait", cellId: "cell" },
			},
			"w/1": {
				toolCallId: "w/1",
				parentToolCallId: "w",
				name: "read",
				args: { path: "demo.ts" },
				status: "done",
				output: "text",
			},
		};
		const group = turnFrom([assistant("a", [call("w", "wait")])], tools).entries[0];
		expect(group).toMatchObject({
			type: "group",
			group: {
				steps: [
					{ type: "call", call: { toolCallId: "w/1" } },
					{ type: "script", call: { toolCallId: "w" } },
				],
			},
		});
	});

	it("expands nested codemode calls before script lines with recursive counts", () => {
		const tools: Tools = {
			root: {
				toolCallId: "root",
				name: "codemode",
				args: {},
				status: "done",
				display: { kind: "script", title: "script", language: "js", source: "" },
			},
			"root/1": { toolCallId: "root/1", parentToolCallId: "root", name: "read", args: {}, status: "done" },
			"root/2": {
				toolCallId: "root/2",
				parentToolCallId: "root",
				name: "codemode",
				args: {},
				status: "done",
				display: { kind: "script", title: "script", language: "js", source: "" },
			},
			"root/2/1": { toolCallId: "root/2/1", parentToolCallId: "root/2", name: "grep", args: {}, status: "done" },
		};
		const group = turnFrom([assistant("a", [call("root", "codemode")])], tools).entries[0]!;
		expect(group.type).toBe("group");
		if (group.type === "group") expect(group.group.steps.map((s) => s.type)).toEqual(["call", "call", "script"]);
		if (group.type === "group")
			expect(group.group.steps.filter((s) => s.type === "script").map((s) => s.count)).toEqual([2]);
	});

	it.each([
		{ status: "done" as const, expected: ["call"] },
		{ status: "error" as const, expected: ["call", "script"] },
		{ status: "blocked" as const, expected: ["call", "script"] },
	])("handles single-child script line when status is $status", ({ status, expected }) => {
		const tools: Tools = {
			root: {
				toolCallId: "root",
				name: "run_code",
				args: {},
				status,
				display: { kind: "script", title: "script", language: "ts", source: "" },
			},
			"root/1": { toolCallId: "root/1", parentToolCallId: "root", name: "bash", args: {}, status: "done" },
		};
		const group = turnFrom([assistant("a", [call("root", "run_code")])], tools).entries[0]!;
		expect(group.type).toBe("group");
		if (group.type === "group") expect(group.group.steps.map((s) => s.type)).toEqual(expected);
	});

	it("retains the script wait after its first child completes", () => {
		const tools: Tools = {
			root: {
				toolCallId: "root",
				name: "run_code",
				args: {},
				status: "running",
				waitingNamespaces: ["mcp__slow"],
				display: { kind: "script", title: "script", language: "ts", source: "" },
			},
			child: { toolCallId: "child", parentToolCallId: "root", name: "read", args: {}, status: "done" },
		};
		const group = turnFrom([assistant("a", [call("root", "run_code")])], tools, true).entries[0];
		expect(group?.type === "group" && group.group.steps.map((s) => s.type)).toEqual(["call", "script"]);
	});

	it("counts a pinned call inside codemode in the script line that follows it", () => {
		const script = { kind: "script" as const, title: "script", language: "js", source: "" };
		const tools: Tools = {
			root: { toolCallId: "root", name: "codemode", args: {}, status: "done", display: script },
			"root/1": { toolCallId: "root/1", parentToolCallId: "root", name: "read", args: {}, status: "done" },
			"root/2": { toolCallId: "root/2", parentToolCallId: "root", name: "imagegen", args: {}, status: "done" },
			"root/3": { toolCallId: "root/3", parentToolCallId: "root", name: "read", args: {}, status: "done" },
		};
		const turn = build([assistant("a", [call("root", "codemode")])], tools, false, (c) => c.name === "imagegen").find(
			(s) => s.type === "turn",
		)!.turn;
		expect(turn.entries.map((e) => e.type)).toEqual(["group", "pinned", "group"]);
		const tail = turn.entries[2];
		expect(tail?.type === "group" ? tail.group.steps.map((s) => (s.type === "script" ? s.count : s.type)) : []).toEqual(
			["call", 3],
		);
	});

	it("keeps a group's key when a codemode script's calls arrive", () => {
		const script = { kind: "script" as const, title: "script", language: "js", source: "" };
		const before: Tools = {
			root: { toolCallId: "root", name: "codemode", args: {}, status: "running", display: script },
		};
		const after: Tools = {
			...before,
			"root/1": { toolCallId: "root/1", parentToolCallId: "root", name: "read", args: {}, status: "running" },
		};
		const items = [assistant("a", [text("intro"), call("root", "codemode")])];
		const keyOf = (tools: Tools) =>
			turnFrom(items, tools, true).entries.flatMap((e) => (e.type === "group" ? [e.group.key] : []));
		expect(keyOf(before)).toEqual(["a:1"]);
		expect(keyOf(after)).toEqual(["a:1"]);
	});

	it("gives distinct keys to groups a pinned call cuts from one block", () => {
		const script = { kind: "script" as const, title: "script", language: "js", source: "" };
		const tools: Tools = {
			root: { toolCallId: "root", name: "codemode", args: {}, status: "done", display: script },
			"root/1": { toolCallId: "root/1", parentToolCallId: "root", name: "read", args: {}, status: "done" },
			"root/2": { toolCallId: "root/2", parentToolCallId: "root", name: "imagegen", args: {}, status: "done" },
			"root/3": { toolCallId: "root/3", parentToolCallId: "root", name: "read", args: {}, status: "done" },
		};
		const turn = build(
			[assistant("a", [thought("t"), call("root", "codemode")])],
			tools,
			false,
			(c) => c.name === "imagegen",
		).find((s) => s.type === "turn")!.turn;
		expect(turn.entries.flatMap((e) => (e.type === "group" ? [e.group.key] : []))).toEqual(["a:0", "a:1"]);
	});

	it("handles script without children as a call and pinned calls split groups", () => {
		const turn = build(
			[assistant("a", [call("x"), call("p", "imagegen"), call("y")])],
			{},
			false,
			(c) => c.name === "imagegen",
		).find((s) => s.type === "turn")!.turn;
		expect(turn.entries.map((e) => e.type)).toEqual(["group", "pinned", "group"]);
	});

	it.each([
		{ stopReason: undefined, errorMessage: undefined, running: true, status: "running" },
		{ stopReason: "stop", errorMessage: undefined, running: false, status: "done" },
		{ stopReason: "error", errorMessage: "oops", running: false, status: "failed" },
		{ stopReason: "aborted", errorMessage: undefined, running: false, status: "stopped" },
	])("computes status and reply finality ($status)", ({ stopReason, errorMessage, running, status }) => {
		const turn = turnFrom(
			[assistant("a", [text("before"), call("c"), text("after")], { stopReason, errorMessage })],
			{},
			running,
		);
		expect(turn.status).toBe(status);
		expect(turn.entries.filter((e) => e.type === "reply").map((e) => e.type === "reply" && e.final)).toEqual([
			false,
			status === "done",
		]);
	});

	it("marks only the last group live, summarizes failures, and chooses active calls", () => {
		const tools: Tools = {
			a: { toolCallId: "a", name: "read", args: {}, status: "pending" },
			b: { toolCallId: "b", name: "bash", args: {}, status: "running" },
		};
		const turn = turnFrom([assistant("a", [call("a"), text("split"), call("b")])], tools, true);
		const groups = turn.entries.filter((e) => e.type === "group");
		expect(groups.map((e) => e.type === "group" && e.group.live)).toEqual([false, true]);
		if (groups[1]?.type === "group")
			expect(groups[1].group.summary.active).toMatchObject({ type: "call", call: { toolCallId: "b" } });
	});

	it.each([
		{ text: "\n**Heading**\n", expected: "Heading" },
		{ text: "**one**\n**two**", expected: "two" },
		{ text: "none", expected: undefined },
	])("extracts thought title", ({ text: value, expected }) => expect(thoughtTitle(value)).toBe(expected));

	it("counts built-in web searches together alongside commands", () => {
		const search = { source: "builtin", args: {}, display: { kind: "generic" as const, title: "Search" } };
		expect(
			summarizeCalls([
				{ ...search, toolCallId: "1", name: "web_search" },
				{ toolCallId: "2", name: "bash", args: {}, display: { kind: "shell", title: "Run", command: "pwd" } },
				{ ...search, toolCallId: "3", name: "web_run" },
				{ ...search, toolCallId: "4", name: "url_context" },
				{ ...search, toolCallId: "5", name: "web_search", source: "git:other" },
			]),
		).toEqual([
			{ category: "web_search", count: 3 },
			{ category: "command", count: 1 },
			{ category: "other", title: "Search", count: 1 },
		]);
	});

	it("ranks stable summary ties and counts file changes", () => {
		const display = (kind: "file_change" | "generic", title: string): CallRef["display"] =>
			kind === "file_change" ? { kind, title, files: [{ path: "a" }, { path: "b" }] } : { kind, title };
		const calls: CallRef[] = [
			{ toolCallId: "1", name: "edit", args: {}, display: display("file_change", "edit") },
			{ toolCallId: "2", name: "x", args: {}, display: display("generic", "x") },
			{ toolCallId: "3", name: "y", args: {}, display: display("generic", "y") },
		];
		expect(summarizeCalls(calls).map((x) => [x.category, x.count])).toEqual([
			["edit", 2],
			["other", 1],
			["other", 1],
		]);
		expect(categoryOf(calls[0]!.display)).toBe("edit");
	});

	it("collects nested changes without also counting the script wrapper", () => {
		const tools: Tools = {
			a: {
				toolCallId: "a",
				name: "codemode",
				args: {},
				status: "done",
				display: { kind: "script", title: "s", language: "js", source: "" },
				diffs: [{ path: "x", diff: "+a" }],
			},
			"a/1": {
				toolCallId: "a/1",
				parentToolCallId: "a",
				name: "edit",
				args: {},
				status: "done",
				diffs: [
					{ path: "x", diff: "+b" },
					{ path: "y", diff: "+y" },
				],
			},
		};
		const turn = turnFrom([assistant("a", [call("a", "codemode")])], tools);
		expect(turnChanges(turn, tools)).toEqual([
			{ path: "x", diff: "+b" },
			{ path: "y", diff: "+y" },
		]);
		expect(turnCalls(turn).map((c) => c.toolCallId)).toEqual(["a/1"]);
	});

	it("reviews all files in a patch without offering an unverified undo", () => {
		const diffs = [
			{ path: "file", diff: "+1 abc" },
			{ path: "other", diff: "-1 def" },
		];
		const tools: Tools = { p: { toolCallId: "p", name: "apply_patch", status: "done", args: {}, diffs } };
		const turn = turnFrom([assistant("a", [call("p", "apply_patch")])], tools);
		expect(turnChanges(turn, tools)).toEqual(diffs);
	});

	it("keeps successful edit and write steps, only offering undo on edit-only files", () => {
		const tools: Tools = {};
		const calls = [
			["edit", "a"],
			["write", "b"],
			["edit", "a"],
			["edit", "/repo/b"],
			["edit", "c"],
			["bash", "d"],
			["edit", "e"],
		] as const;
		for (const [i, [name, path]] of calls.entries()) {
			tools[i] = {
				toolCallId: String(i),
				name,
				args: {},
				status: i === 6 ? "error" : "done",
				diffs: [{ path, diff: `+${i}`, ...(i === 4 ? { undone: true } : { undoId: String(i) }) }],
			};
		}
		const turn = turnFrom(
			[
				assistant(
					"a",
					calls.map(([name], i) => call(String(i), name)),
				),
			],
			tools,
		);
		expect(turnChanges(turn, tools, undefined, "/repo")).toEqual([
			{
				path: "a",
				diff: "+0\n+2",
				editIds: ["0", "2"],
				parts: [
					{ path: "a", diff: "+0", undoId: "0" },
					{ path: "a", diff: "+2", undoId: "2" },
				],
			},
			{
				path: "b",
				diff: "+1\n+3",
				parts: [
					{ path: "b", diff: "+1" },
					{ path: "/repo/b", diff: "+3", undoId: "3" },
				],
			},
			{ path: "c", diff: "+4", undone: true },
		]);
	});

	it("lists only reviewable finished turns with original numbering and preserves the ordered steps", () => {
		const user = (id: string) => ({ kind: "user" as const, id, timestamp: 1, imageCount: 0, text: id });
		const edit = (id: string, diff: string) => ({
			toolCallId: id,
			name: "edit",
			args: {},
			status: "done" as const,
			diffs: [{ path: "retry.ts", diff, undoId: id }],
		});
		const tools: Tools = {
			a: edit("a", "- 1 original\n+ 1 draft\n  2 context\n    ..."),
			b: edit("b", "- 1 draft\n+ 1 final\n  2 context\n    ..."),
			c: edit("c", "-1 final\n+1 changed"),
		};
		const items = [
			user("one"),
			assistant("first", [text("No changes")]),
			user("two"),
			assistant("second", [call("a", "edit"), call("b", "edit")]),
			user("three"),
			assistant("third", [call("c", "edit")]),
		];
		const history = reviewHistory({ items, tools, status: "running", cwd: "/repo" });
		expect(history).toHaveLength(1);
		expect(history[0]).toMatchObject({
			key: "turn:second",
			number: 2,
			prompt: "two",
			files: [
				{
					combined: true,
					diff: "- 1 original\n+ 1 final\n  2 context\n    ...",
					editIds: ["a", "b"],
					parts: [{ undoId: "a" }, { undoId: "b" }],
				},
			],
		});
		expect(reviewHistory({ items, tools, status: "idle", cwd: "/repo" }).map((t) => t.number)).toEqual([3, 2]);
	});

	it.each([
		["edit", "-1 unrelated\n+1 c"],
		["edit", "-2 b\n+2 c"],
		["edit", "-1 b\n+1 a"],
		["write", "-1 b\n+1 c"],
		["edit", "-1 b\n+1 c\n+2 d"],
	])("keeps separate steps for ambiguous, reverted or mixed %s calls (%s)", (name, diff) => {
		const tools: Tools = {
			a: { toolCallId: "a", name: "edit", args: {}, status: "done", diffs: [{ path: "x", diff: "-1 a\n+1 b" }] },
			b: { toolCallId: "b", name, args: {}, status: "done", diffs: [{ path: "x", diff }] },
		};
		const turn = turnFrom([assistant("first", [call("a", "edit"), call("b", name)])], tools);
		expect(turnChanges(turn, tools)[0]?.combined).toBeUndefined();
		expect(turnChanges(turn, tools)[0]?.parts).toHaveLength(2);
	});

	describe("net turn diff", () => {
		const edit = (id: string, diffs: { path: string; diff: string }[]): Tools[string] => ({
			toolCallId: id,
			name: "edit",
			args: {},
			status: "done",
			diffs,
		});
		const tools: Tools = {
			e1: edit("e1", [{ path: "x", diff: "+1 a" }]),
			e2: edit("e2", [{ path: "x", diff: "-1 a\n+1 b" }]),
			e3: edit("e3", [{ path: "y", diff: "+1 y" }]),
		};
		const turn = turnFrom([assistant("a", [call("e1", "edit"), call("e2", "edit"), call("e3", "edit")])], tools);

		it("uses the net diff that covers every call with a diff", () => {
			const net = { id: "n", toolCallIds: ["e1", "e2", "e3"], files: [{ path: "x", diff: "+1 b" }, { path: "y" }] };
			expect(turnDiffFor(turn, tools, { n: net })).toBe(net);
			// A file it could not diff falls back to the calls' own diffs; a change undone later is absent.
			expect(turnChanges(turn, tools, net)).toEqual([
				{ path: "x", diff: "+1 b" },
				{ path: "y", diff: "+1 y" },
			]);
		});

		it("ignores net diffs that miss a call or reach outside the turn", () => {
			expect(turnDiffFor(turn, tools, { n: { id: "n", toolCallIds: ["e1", "e2"], files: [] } })).toBeUndefined();
			expect(
				turnDiffFor(turn, tools, { n: { id: "n", toolCallIds: ["e1", "e2", "e3", "other"], files: [] } }),
			).toBeUndefined();
			expect(turnDiffFor(turn, tools, undefined)).toBeUndefined();
			expect(turnChanges(turn, tools).map((c) => c.diff)).toEqual(["+1 a\n-1 a\n+1 b", "+1 y"]);
		});
	});

	describe("subagent results continue the turn (D55)", () => {
		const results = (id: string, timestamp: number, extra: Partial<NonNullable<NoticeItem["subagent"]>> = {}) =>
			({
				kind: "notice",
				id,
				variant: "subagent",
				subagent: { event: "results", subagentIds: [id], ...extra },
				title: "results",
				timestamp,
			}) as NoticeItem;
		const user = { kind: "user" as const, id: "u", text: "go", imageCount: 0, timestamp: 0 };
		const ended = (id: string, blocks: AssistantItem["blocks"], timestamp: number, completedAt: number) =>
			assistant(id, blocks, { timestamp, completedAt, stopReason: "stop" });
		const turnAt = (segments: ReturnType<typeof buildSegments>, index: number) => {
			const segment = segments[index];
			return segment?.type === "turn" ? segment.turn : undefined;
		};
		const segmentsOf = (items: Parameters<typeof buildSegments>[0], running = false) =>
			buildSegments(items, {}, { running, isPinned: () => false });

		it("joins resumed stretches into one turn, keeping each stretch's answer", () => {
			const segments = segmentsOf([
				user,
				ended("a", [call("1"), text("waiting")], 1, 10),
				results("n1", 100),
				ended("b", [call("2"), text("done")], 100, 130),
			]);
			expect(segments.map((s) => s.type)).toEqual(["item", "turn"]);
			const turn = turnAt(segments, 1);
			expect(turn?.entries.map((e) => (e.type === "reply" ? `reply:${e.final}` : e.type))).toEqual([
				"group",
				"reply:true",
				"notice",
				"group",
				"reply:true",
			]);
			expect(turn).toMatchObject({ workMs: 40, liveStartedAt: 100, status: "done" });
		});

		it("settles only the stretches that ended while the last one runs", () => {
			const segments = segmentsOf(
				[user, ended("a", [call("1"), text("waiting")], 1, 10), results("n1", 100), assistant("b", [call("2")])],
				true,
			);
			const turn = turnAt(segments, 1);
			expect(turn).toMatchObject({ status: "running", liveStartedAt: 100 });
			expect(turn?.entries.at(-1)).toMatchObject({ type: "group", group: { live: true } });
		});

		it("keeps shell completions and the answer in a single turn, but not passive notices", () => {
			const notice = { kind: "notice", id: "n", variant: "info", title: "job", timestamp: 5 } as const;
			const start = assistant("a", [call("1")], { stopReason: "toolUse" });
			const end = ended("b", [text("done")], 6, 10);
			const segments = segmentsOf([user, start, { ...notice, shell: { additional: [] } }, end]);
			expect(segments.map((s) => s.type)).toEqual(["item", "turn"]);
			expect(turnAt(segments, 1)?.entries.map((e) => e.type)).toEqual(["group", "notice", "reply"]);
			expect(segmentsOf([user, start, notice, end])).toHaveLength(4);
		});

		it("keeps results steered in mid-loop inside the running stretch", () => {
			const segments = segmentsOf(
				[user, assistant("a", [call("1")], { stopReason: "toolUse" }), results("n1", 5), assistant("b", [call("2")])],
				true,
			);
			const turn = turnAt(segments, 1);
			expect(turn?.entries.map((e) => e.type)).toEqual(["group", "notice", "group"]);
			expect(turn).toMatchObject({ liveStartedAt: 0 });
		});

		it.each([
			["held results", results("n1", 100, { held: true }), "stop"],
			["an @ run", results("n1", 100, { event: "started" }), "stop"],
			["results after a stopped run", results("n1", 100), "aborted"],
			["results after a failed run", results("n1", 100), "error"],
		] as const)("ends the turn at %s", (_name, notice, stopReason) => {
			const segments = segmentsOf([
				user,
				assistant("a", [text("x")], { stopReason }),
				notice,
				ended("b", [text("y")], 100, 110),
			]);
			expect(segments.map((s) => s.type)).toEqual(["item", "turn", "item", "turn"]);
		});

		it("joins the backend's net diffs of each stretch", () => {
			const tools: Tools = {
				e1: { toolCallId: "e1", name: "edit", args: {}, status: "done", diffs: [{ path: "x", diff: "+a" }] },
				e2: { toolCallId: "e2", name: "edit", args: {}, status: "done", diffs: [{ path: "x", diff: "+b" }] },
				e3: { toolCallId: "e3", name: "edit", args: {}, status: "done", diffs: [{ path: "y", diff: "+y" }] },
			};
			const segments = buildSegments(
				[
					user,
					ended("a", [call("e1", "edit"), text("w")], 1, 10),
					results("n1", 100),
					ended("b", [call("e2", "edit"), call("e3", "edit"), text("d")], 100, 110),
				],
				tools,
				{ running: false, isPinned: () => false },
			);
			const turn = turnAt(segments, 1);
			const first = { id: "d1", toolCallIds: ["e1"], files: [{ path: "x", diff: "+a" }] };
			const second = { id: "d2", toolCallIds: ["e2", "e3"], files: [{ path: "x", diff: "+b" }, { path: "y" }] };
			const diff = turnDiffFor(turn!, tools, { d2: second, d1: first });
			expect(diff).toEqual({
				id: "d1",
				toolCallIds: ["e1", "e2", "e3"],
				files: [{ path: "x", diff: "+a\n+b" }, { path: "y" }],
			});
			// The same parts give the same object, so memoized footers do not redraw.
			expect(turnDiffFor(turn!, tools, { d1: first, d2: second })).toBe(diff);
		});
	});
});

it("keeps a script's own result without counting its container or repeated paths", () => {
	const read = { kind: "file_read" as const, title: "read", path: "theme.ts" };
	const script = { kind: "script" as const, title: "codemode", language: "js", source: "..." };
	const tools: Tools = {
		root: {
			toolCallId: "root",
			name: "codemode",
			display: script,
			status: "done",
			args: { description: "检查颜色" },
			output: "说明",
		},
		child: { toolCallId: "child", parentToolCallId: "root", name: "read", args: {}, display: read, status: "done" },
		direct: { toolCallId: "direct", name: "read", args: {}, display: read, status: "done" },
		bad: {
			toolCallId: "bad",
			name: "edit",
			args: {},
			display: { kind: "file_change", title: "edit", files: [{ path: "b" }] },
			status: "error",
		},
	};
	const turn = turnFrom(
		[
			assistant("a", [
				call("root", "codemode"),
				text("  "),
				call("direct", "read"),
				call("bad", "edit"),
				text("下一步"),
				call("another", "bash"),
			]),
		],
		tools,
	);
	expect(turn.entries.map((e) => e.type)).toEqual(["group", "reply", "group"]);
	const first = turn.entries[0]!;
	if (first.type !== "group") throw Error("group");
	expect(first.group.steps.map((s) => s.type)).toEqual(["call", "script", "call", "call"]);
	expect(first.group.summary).toMatchObject({ counts: [{ category: "read", count: 1 }], failed: 1 });
	expect(
		summarizeCalls(
			["a", "a", "b"].map((path) => ({
				toolCallId: path,
				name: "edit",
				args: {},
				display: { kind: "file_change", title: "edit", files: [{ path }] },
			})),
		),
	).toEqual([{ category: "edit", count: 2 }]);
});
