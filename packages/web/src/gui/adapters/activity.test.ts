import type { SessionState, SessionSummary } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { projectActivity } from "./activity";

const summary = (sessionId: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
	sessionId,
	sessionPath: `/s/${sessionId}`,
	cwd: "/repo",
	firstMessage: `  first\nmessage ${sessionId} `,
	messageCount: 1,
	createdAt: 0,
	modifiedAt: 0,
	loaded: false,
	running: false,
	...extra,
});

describe("projectActivity", () => {
	it("keeps only sessions that need attention, most urgent first", () => {
		const items = projectActivity(
			[
				summary("idle"),
				summary("done"),
				summary("run", { running: true }),
				summary("wait", { awaitingInput: true, running: true }),
				summary("fail"),
			],
			{},
			{ done: "completed", fail: "error" },
		);
		expect(items.map((x) => [x.id, x.status])).toEqual([
			["wait", "awaiting"],
			["run", "running"],
			["fail", "error"],
			["done", "completed"],
		]);
		expect(items[0]?.title).toBe("first message wait");
	});

	it("prefers the live mirror over the list", () => {
		const state = { status: "idle", pendingInteractions: [] } as unknown as SessionState;
		const items = projectActivity(
			[summary("a", { running: true, awaitingInput: true, name: "Named" })],
			{ a: state },
			{},
		);
		expect(items).toEqual([]);
		const live = { status: "running", pendingInteractions: [] } as unknown as SessionState;
		expect(projectActivity([summary("a", { name: "Named" })], { a: live }, {})).toEqual([
			{ id: "a", title: "Named", status: "running", cwd: "/repo" },
		]);
	});
});
