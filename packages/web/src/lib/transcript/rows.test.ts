import { describe, expect, it } from "vitest";
import { buildSegments } from "./build";
import { capturePosition, resolvePosition } from "./reading-position";
import { isAppendedRow, liveStatus, projectRows, turnAtRow } from "./rows";
import type { Group, Row, Segment, Turn } from "./types";

const group: Group = { key: "g", steps: [], live: true, summary: { counts: [], failed: 0 } };
const turn = (status: Turn["status"] = "done"): Turn => ({
	id: "t",
	items: [],
	entries: [
		{ type: "group", group },
		{ type: "reply", key: "comment", text: "comment", streaming: false, final: false },
		{
			type: "pinned",
			key: "p",
			call: { toolCallId: "p", name: "imagegen", args: {}, display: { kind: "generic", title: "imagegen" } },
		},
		{ type: "reply", key: "answer", text: "answer", streaming: false, final: true },
	],
	status,
	startedAt: 0,

	liveStartedAt: 0,
});

describe("row entrances", () => {
	const user = (id: string): Row => ({
		kind: "user",
		key: `item-${id}`,
		item: { kind: "user", id, timestamp: 1, text: "hello", imageCount: 0 },
	});
	const status: Row = { kind: "status", key: "status", status: { type: "working" } };
	const reply = projectRows([{ type: "turn", turn: turn() }]).rows[1]!;
	const history = [user("u"), reply];

	it("does not replay history on mount, virtual remount, updates or branch replacement", () => {
		expect(isAppendedRow(history, 1)).toBe(false);
		expect(isAppendedRow(history, 1, [])).toBe(false);
		expect(isAppendedRow(history, 1, history)).toBe(false);
		expect(isAppendedRow([...history, status], 1, [...history, status])).toBe(false);
		expect(isAppendedRow(history, 1, [user("other")])).toBe(false);
	});

	it("animates a first send and the reply replacing the status slot, not the acknowledgement or timer", () => {
		const sending = [user("sending"), status];
		const confirmed = [...history, status];
		expect(isAppendedRow(sending, 0)).toBe(true);
		expect(isAppendedRow(sending, 0, sending)).toBe(true);
		expect(isAppendedRow(confirmed, 0, sending)).toBe(false);
		expect(isAppendedRow(confirmed, 1, sending)).toBe(true);
		expect(isAppendedRow(confirmed, 1, [user("u"), status])).toBe(true);
		expect(isAppendedRow(confirmed, 2, sending)).toBe(false);
	});
});

describe("reading position", () => {
	it("reuses the turn index during streaming and updates it when earlier rows move or disappear", () => {
		const ask = (id: string): Segment => ({
			type: "item",
			item: { kind: "user", id, timestamp: 1, text: id, imageCount: 0 },
		});
		const first = ask("first");
		const second = ask("second");
		const reply = { type: "turn" as const, turn: turn("running") };
		const before = projectRows([first, second, reply]);
		const update = projectRows([first, second, { ...reply }], before);
		expect(update.turns).toBe(before.turns);
		const moved = projectRows([first, reply, second], update);
		const last = moved.rows.length - 1;
		expect(moved.turns.map((mark) => mark.index)).toEqual([0, last]);
		expect(turnAtRow(moved.turns, last - 1)).toBe(0);
		expect(turnAtRow(moved.turns, last)).toBe(1);
		expect(turnAtRow(moved.turns, last + 20)).toBe(1);
		expect(projectRows([first], moved).turns).toEqual([moved.turns[0]]);
	});
	it("keeps a legacy task list on its source turn instead of moving it to a later question", () => {
		const original = { type: "turn" as const, turn: turn() };
		const next = { type: "turn" as const, turn: { ...turn("running"), id: "other" } };
		const first = projectRows([original], undefined, undefined, original);
		const { rows } = projectRows([original, next], first, undefined, original);
		expect(rows.filter((row) => row.kind === "todo").map((row) => row.turn.id)).toEqual(["t"]);
	});
	const list = {
		scrollOffset: 113,
		scrollSize: 1200,
		viewportSize: 400,
		findItemIndex: () => 1,
		getItemOffset: () => 100,
	};
	it("tracks a live reply across reload and inserted rows, without retaining the turn", () => {
		const makeRows = (id: string, entryId = "abc") => {
			const t = turn();
			t.items = [{ kind: "assistant", id, entryId, blocks: [], streaming: false, timestamp: 1 }];
			t.entries = [{ type: "reply", key: `${id}:0`, text: "answer", streaming: false, final: true }];
			return projectRows([{ type: "turn", turn: t }]).rows;
		};
		const live = makeRows("live-1");
		const saved = capturePosition(live, { ...list, findItemIndex: () => 0 });
		expect(saved).toEqual({ key: "reply-live-1:0", historyKey: "reply-abc:0", offset: 13 });
		expect(resolvePosition(live, saved!)).toEqual({ index: 0, offset: 13 });
		expect(resolvePosition(makeRows("live-1", "another-branch"), saved!)).toBeUndefined();
		expect(resolvePosition([...live, ...makeRows("abc")], saved!)).toEqual({ index: live.length, offset: 13 });
		expect(resolvePosition([], saved!)).toBeUndefined();
	});
	it("keeps the reading anchor when another turn arrives and never anchors the bottom", () => {
		const first = { type: "turn" as const, turn: turn() };
		const before = projectRows([first]);
		const saved = capturePosition(before.rows, list);
		const next = projectRows([first, { type: "turn", turn: { ...turn("running"), id: "next" } }], before, {
			status: { type: "working" },
			startedAt: 4,
		});
		expect(resolvePosition(next.rows, saved!)).toEqual({ index: 1, offset: 13 });
		expect(capturePosition(before.rows, { ...list, scrollOffset: 800 })).toBeUndefined();
		expect(next.rows.map((r) => r.kind)).toEqual([
			"group",
			"reply",
			"pinned",
			"reply",
			"footer",
			"group",
			"reply",
			"pinned",
			"reply",
			"status",
		]);
		expect(next.rows.at(-1)).toMatchObject({ startedAt: 4 });
		expect(projectRows([first], before).rows[1]).toBe(before.rows[1]);
	});
	it("keeps notices and intermediate messages visible after a continuation", () => {
		const t = turn();
		t.entries.splice(2, 0, {
			type: "notice",
			key: "n",
			item: { kind: "notice", id: "n", text: "ready", timestamp: 3, variant: "info", title: "ready" },
		});
		expect(projectRows([{ type: "turn", turn: t }]).rows.map((row) => row.kind)).toEqual([
			"group",
			"reply",
			"turnNotice",
			"pinned",
			"reply",
			"footer",
		]);
	});
});

describe("answer summaries", () => {
	const snapshot = { listId: "list", runId: "first", items: [{ step: "test", status: "in_progress" as const }] };
	const todoCarry = { callId: "plan", snapshot };
	const plan = { type: "toolCall", name: "update_plan", toolCallId: "plan", args: {} } as const;
	const tools = { plan: { ...plan, status: "done" as const, todo: snapshot } };
	const ask = { kind: "user", id: "u", text: "do this", timestamp: 1, imageCount: 0 } as const;
	const start = {
		kind: "assistant",
		id: "a",
		streaming: false,
		timestamp: 2,
		blocks: [plan],
		stopReason: "toolUse",
	} as const;
	const reply = (id: string) => ({
		kind: "assistant" as const,
		id,
		streaming: false,
		timestamp: 10,
		blocks: [{ type: "text" as const, text: id }],
	});
	const options = { running: true, isPinned: () => false };
	it("moves a single card through repeated steers, even on a page without the original tool result", () => {
		const tail = [{ ...ask, id: "u3", todoCarry }, reply("c")];
		const items = [ask, { ...start, blocks: [plan] }, { ...ask, id: "u2", todoCarry }, reply("b"), ...tail];
		for (const page of [items, tail]) {
			const segments = buildSegments(page, tools, options);
			const { rows } = projectRows(segments, undefined, undefined, undefined, new Set());
			expect(rows.filter((r) => r.kind === "todo" || (r.kind === "summary" && r.tasks)).map((r) => r.key)).toEqual([
				"todo-c",
			]);
		}
	});
	it("keeps a stopped run and its explicit continuation separate, never adopting the list for a later question", () => {
		const todoResume = { callId: "resume:2", snapshot: { ...snapshot, runId: "second" } };
		const items = [
			ask,
			{ ...start, blocks: [plan], stopReason: "aborted" },
			{ ...reply("b"), todoResume },
			{ ...ask, id: "u2" },
			reply("unrelated"),
		];
		const segments = buildSegments(items, tools, options);
		const { rows } = projectRows(segments, undefined, undefined, undefined, new Set(["tasks:a", "tasks:b"]));
		expect(rows.flatMap((r) => (r.kind === "todo" ? [r.turn.todo?.snapshot.runId] : []))).toEqual(["first", "second"]);
		expect(rows.filter((r) => r.kind === "summary")).toHaveLength(2);
	});
	it("leaves active work, failures, pinned output and final replies visible when collapsed", () => {
		const t = turn();
		t.entries.unshift({ type: "group", group: { ...group, key: "important", attention: true } });
		const { rows } = projectRows([{ type: "turn", turn: t }], undefined, undefined, undefined, new Set());
		expect(rows.map((r) => r.kind)).toEqual(["summary", "group", "pinned", "reply", "footer"]);
		expect(rows[0]).toMatchObject({ hiddenKeys: ["group-g", "reply-comment"] });
	});
});

describe("liveStatus", () => {
	it.each([
		[{ status: "running", compacting: true, retry: { attempt: 2, maxAttempts: 3, errorMessage: "e" } }, false, "retry"],
		[{ status: "running", compacting: true }, false, "compacting"],
		[{ status: "running", compacting: false, workingMessage: "working" }, false, "working"],
		[{ status: "idle", compacting: false }, true, "working"],
		[{ status: "idle", compacting: false }, false, undefined],
	] as const)("resolves precedence", (state, sending, type) => {
		expect(liveStatus(state, sending)?.type).toBe(type);
	});
});
