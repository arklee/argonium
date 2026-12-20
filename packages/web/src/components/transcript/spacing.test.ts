import { describe, expect, it } from "vitest";
import type { Row, Turn } from "@/lib/transcript/types";
import { isProcessRow, processRailPosition, rowGap } from "./spacing";

const turn = { id: "t1", items: [], entries: [], status: "done", startedAt: 1, liveStartedAt: 1 } as Turn;

const userRow: Row = {
	kind: "user",
	key: "u1",
	item: { kind: "user", id: "u1", text: "hi", imageCount: 0, timestamp: 1 },
};
const groupRow: Row = {
	kind: "group",
	key: "g1",
	turn,
	group: { key: "g1", steps: [], live: false, summary: { counts: [], failed: 0 } },
};
const pinnedRow: Row = {
	kind: "pinned",
	key: "p1",
	turn,
	call: {
		toolCallId: "c1",
		name: "agent",
		args: {},
		display: { kind: "agent", title: "agent", agent: "general-purpose", description: "run" },
	},
};
const turnNoticeRow: Row = {
	kind: "turnNotice",
	key: "tn1",
	turn,
	item: { kind: "notice", id: "n1", variant: "subagent", title: "done", timestamp: 2 },
};
const jobNoticeRow: Row = {
	kind: "notice",
	key: "jn1",
	item: {
		kind: "notice",
		id: "n2",
		variant: "info",
		title: "[background job a1b2c3 ended after 2s] [exit code: 0]",
		timestamp: 3,
	},
};
const plainNoticeRow: Row = {
	kind: "notice",
	key: "pn1",
	item: { kind: "notice", id: "n3", variant: "compaction", title: "Compacted", timestamp: 4 },
};
const replyRow: Row = {
	kind: "reply",
	key: "r1",
	turn,
	reply: { type: "reply", key: "r1", text: "hello", streaming: false, final: true },
};
const footerRow: Row = { kind: "footer", key: "f1", turn, last: true };

describe("isProcessRow and processRailPosition", () => {
	it("identifies process rows and excludes prose, user, plain notice, and footer", () => {
		expect(isProcessRow(groupRow)).toBe(true);
		expect(isProcessRow(pinnedRow)).toBe(true);
		expect(isProcessRow(turnNoticeRow)).toBe(true);
		expect(isProcessRow(jobNoticeRow)).toBe(true);
		expect(isProcessRow(plainNoticeRow)).toBe(false);
		expect(isProcessRow(userRow)).toBe(false);
		expect(isProcessRow(replyRow)).toBe(false);
		expect(isProcessRow(footerRow)).toBe(false);
	});

	it("assigns only / start / middle / end for contiguous process rows", () => {
		const rows: Row[] = [userRow, groupRow, pinnedRow, turnNoticeRow, replyRow, groupRow, footerRow];
		expect(processRailPosition(rows, 0)).toBeUndefined();
		expect(processRailPosition(rows, 1)).toBe("start");
		expect(processRailPosition(rows, 2)).toBe("middle");
		expect(processRailPosition(rows, 3)).toBe("end");
		expect(processRailPosition(rows, 4)).toBeUndefined();
		expect(processRailPosition(rows, 5)).toBe("only");
		expect(processRailPosition(rows, 6)).toBeUndefined();
	});
});

describe("rowGap", () => {
	it("uses tight process gap between process rows and wider gaps for replies and users", () => {
		expect(rowGap(userRow, undefined)).toBe("calc(var(--row-gap-user, 32px) - 4px)");
		expect(rowGap(pinnedRow, groupRow)).toBe("var(--row-gap-process, 3px)");
		expect(rowGap(replyRow, pinnedRow)).toBe("var(--row-gap-reply, 16px)");
		expect(rowGap(groupRow, replyRow)).toBe("var(--row-gap-reply, 16px)");
		expect(rowGap(userRow, replyRow)).toBe("var(--row-gap-user, 32px)");
		expect(rowGap(footerRow, replyRow)).toBe("var(--row-gap-reply, 16px)");
	});
});
