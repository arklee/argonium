import { describe, expect, it } from "vitest";
import { capturePosition, resolvePosition } from "./reading-position";
import { foldable, foldedByDefault, liveStatus, transcriptRows } from "./rows";
import type { Group, OpenChoices, Turn } from "./types";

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
	settled: status === "done" ? 4 : 0,
	liveStartedAt: 0,
});
const choices: OpenChoices = { turns: new Map(), groups: new Map() };

describe("reading position", () => {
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
			return transcriptRows([{ type: "turn", turn: t }], choices);
		};
		const live = makeRows("live-1");
		const saved = capturePosition(live, { ...list, findItemIndex: () => 0 });
		expect(saved).toEqual({ key: "reply-live-1:0", historyKey: "reply-abc:0", offset: 13 });
		expect(resolvePosition(live, saved!)).toEqual({ index: 0, offset: 13 });
		expect(resolvePosition(makeRows("live-1", "another-branch"), saved!)).toBeUndefined();
		expect(resolvePosition([...live, ...makeRows("abc")], saved!)).toEqual({ index: live.length, offset: 13 });
		expect(resolvePosition([], saved!)).toBeUndefined();
	});
	it("falls back to the header when a process folds, and does not anchor the bottom", () => {
		const segments = [{ type: "turn" as const, turn: turn() }];
		const open = transcriptRows(segments, choices, undefined, "never");
		const saved = capturePosition(open, list);
		expect(resolvePosition(transcriptRows(segments, choices, undefined, "complete"), saved!)).toEqual({
			index: 0,
			offset: 0,
		});
		expect(capturePosition(open, { ...list, scrollOffset: 800 })).toBeUndefined();
	});
});

describe("transcriptRows", () => {
	it("folds completed turns while retaining final replies and pinned calls", () => {
		const rows = transcriptRows([{ type: "turn", turn: turn() }], choices, undefined, "complete");
		expect(rows.filter((r) => !("folded" in r && r.folded)).map((r) => r.kind)).toEqual([
			"turnHeader",
			"pinned",
			"reply",
			"footer",
		]);
		// Folded rows stay in the list, drawn shut, so the fold can animate.
		expect(rows.map((r) => [r.kind, "folded" in r ? r.folded : undefined])).toEqual([
			["turnHeader", undefined],
			["group", true],
			["reply", true],
			["pinned", undefined],
			["reply", undefined],
			["footer", undefined],
		]);
	});

	const user = {
		type: "item" as const,
		item: { kind: "user" as const, id: "u", text: "next", imageCount: 0, timestamp: 0 },
	};
	it.each([
		["never", false, false],
		["never", true, false],
		["nextMessage", false, false],
		["nextMessage", true, true],
		["complete", false, true],
		["complete", true, true],
	] as const)("fold mode %s, followed by a message: %s → folded %s", (mode, followed, folded) => {
		expect(foldedByDefault(mode, followed)).toBe(folded);
		const segments = [{ type: "turn" as const, turn: turn() }, ...(followed ? [user] : [])];
		const header = transcriptRows(segments, choices, undefined, mode).find((r) => r.kind === "turnHeader");
		expect(header).toMatchObject({ open: !folded });
	});

	it("keeps the user's turn choice over the fold mode", () => {
		const open = { ...choices, turns: new Map([["t", true]]) };
		expect(transcriptRows([{ type: "turn", turn: turn() }], open, undefined, "complete")[0]).toMatchObject({
			open: true,
		});
		const closed = { ...choices, turns: new Map([["t", false]]) };
		expect(transcriptRows([{ type: "turn", turn: turn() }], closed, undefined, "never")[0]).toMatchObject({
			open: false,
		});
	});

	it("shows all entries when opened and preserves open choices", () => {
		const rows = transcriptRows([{ type: "turn", turn: turn() }], {
			...choices,
			turns: new Map([["t", true]]),
			groups: new Map([["g", false]]),
		});
		expect(rows.map((r) => r.kind)).toEqual(["turnHeader", "group", "reply", "pinned", "reply", "footer"]);
		expect(rows[0]).toMatchObject({ open: true });
		expect(rows[1]).toMatchObject({ open: false });
	});

	it.each(["failed", "stopped", "running"] as const)("does not fold %s turns", (status) => {
		expect(foldable(turn(status))).toBe(false);
		expect(transcriptRows([{ type: "turn", turn: turn(status) }], choices).some((r) => r.kind === "turnHeader")).toBe(
			false,
		);
	});

	it("starts every group closed, live or not, appends status last, and sets footer last", () => {
		const segments = [
			{ type: "turn" as const, turn: { ...turn("running"), entries: [{ type: "group" as const, group }] } },
			{ type: "turn" as const, turn: { ...turn(), id: "t2" } },
		];
		const rows = transcriptRows(segments, choices, { status: { type: "working" }, startedAt: 4 });
		expect(rows.find((r) => r.kind === "group")).toMatchObject({ open: false });
		expect(rows.filter((r) => r.kind === "footer").map((r) => r.kind === "footer" && r.last)).toEqual([true]);
		expect(rows.at(-1)).toMatchObject({ kind: "status", startedAt: 4 });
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

	it("folds only the settled stretches of a turn that subagent results resumed (D55)", () => {
		const notice = {
			kind: "notice" as const,
			id: "n",
			variant: "subagent" as const,
			subagent: { event: "results" as const, subagentIds: ["s1"] },
			title: "",
			timestamp: 0,
		};
		const resumed: Turn = {
			...turn("running"),
			entries: [
				{ type: "group", group },
				{ type: "reply", key: "first", text: "first", streaming: false, final: true },
				{ type: "notice", key: "notice:n", item: notice },
				{ type: "group", group: { ...group, key: "g2" } },
			],
			settled: 2,
		};
		expect(foldable(resumed)).toBe(true);
		const rows = transcriptRows([{ type: "turn", turn: resumed }], choices, undefined, "complete");
		expect(rows.map((r) => [r.kind, "folded" in r ? r.folded : undefined])).toEqual([
			["turnHeader", undefined],
			["group", true],
			["reply", undefined],
			["turnNotice", undefined],
			["group", undefined],
		]);
		// The same turn once its last stretch ended: the notice and the second group fold too, the answers stay.
		const done = { ...resumed, status: "done" as const, settled: 4 };
		const settledRows = transcriptRows([{ type: "turn", turn: done }], choices, undefined, "complete");
		expect(settledRows.filter((r) => !("folded" in r && r.folded)).map((r) => r.kind)).toEqual([
			"turnHeader",
			"reply",
			"footer",
		]);
	});
});
