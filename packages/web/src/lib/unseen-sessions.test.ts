import type { SessionState, SessionSummary } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import {
	clearUnseenSession,
	type UnseenSessions,
	updateUnseenFromState,
	updateUnseenFromSummaries,
} from "./unseen-sessions";

function makeState(sessionId: string, overrides: Partial<SessionState> = {}): SessionState {
	return {
		sessionId,
		cwd: "/repo",
		status: "idle",
		thinkingLevel: "off",
		availableThinkingLevels: ["off"],
		permissionMode: "workspace-write",
		diagnostics: [],
		items: [],
		tools: {},
		pendingInteractions: [],
		queue: { steering: [], followUp: [] },
		compacting: false,
		...overrides,
	};
}

function makeSummary(sessionId: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
	return {
		sessionId,
		sessionPath: `/sessions/${sessionId}.jsonl`,
		cwd: "/repo",
		firstMessage: "hi",
		messageCount: 1,
		createdAt: 1,
		modifiedAt: 1,
		loaded: true,
		running: false,
		...overrides,
	};
}

describe("unseen-sessions", () => {
	it("does not mark the active session unseen when it finishes", () => {
		const prev = makeState("s1", { status: "running" });
		const next = makeState("s1", { status: "idle", lastRunOutcome: "completed" });
		expect(updateUnseenFromState({}, "s1", prev, next, "s1")).toEqual({});
	});

	it("marks a background tracked session as completed or error when it settles", () => {
		const running = makeState("s2", { status: "running" });
		const completed = makeState("s2", { status: "idle", lastRunOutcome: "completed" });
		expect(updateUnseenFromState({}, "s2", running, completed, "s1")).toEqual({ s2: "completed" });

		const failed = makeState("s2", { status: "idle", lastRunOutcome: "error" });
		expect(updateUnseenFromState({}, "s2", running, failed, "s1")).toEqual({ s2: "error" });
	});

	it("clears unseen entry when a session starts running again or is forgotten", () => {
		const initial: UnseenSessions = { s2: "completed" };
		const running = makeState("s2", { status: "running" });
		expect(updateUnseenFromState(initial, "s2", makeState("s2"), running, "s1")).toEqual({});
		expect(updateUnseenFromState(initial, "s2", makeState("s2"), undefined, "s1")).toEqual({});
	});

	it("marks untracked background sessions from summary transitions without re-marking tracked ones", () => {
		const prev = [
			makeSummary("s1", { running: true }),
			makeSummary("s2", { running: true }),
			makeSummary("s3", { running: true }),
			makeSummary("s4", { running: true }),
		];
		const next = [
			makeSummary("s1", { running: false, lastRunOutcome: "completed" }),
			makeSummary("s2", { running: false, lastRunOutcome: "completed" }),
			makeSummary("s3", { running: false, lastRunOutcome: "error" }),
			makeSummary("s4", { running: false, lastRunOutcome: "completed" }),
		];
		const tracked = { s4: {} };
		expect(updateUnseenFromSummaries({}, prev, next, tracked, "s1")).toEqual({
			s2: "completed",
			s3: "error",
		});
	});

	it("keeps a tracked session's newer outcome when an older list still says running", () => {
		const next = [makeSummary("s1", { running: true })];
		const unseen = { s1: "error" } as const;
		expect(updateUnseenFromSummaries(unseen, [], next, { s1: {} }, undefined)).toBe(unseen);
	});

	it("detects a short untracked turn between list refreshes, not a rename or the first list", () => {
		const prev = [makeSummary("s1", { lastPromptAt: 2 })];
		const next = [makeSummary("s1", { lastPromptAt: 3, lastRunOutcome: "error" })];
		expect(updateUnseenFromSummaries({}, prev, next, {}, undefined)).toEqual({ s1: "error" });
		expect(updateUnseenFromSummaries({}, [], next, {}, undefined)).toEqual({});
		expect(updateUnseenFromSummaries({}, next, [{ ...next[0]!, name: "renamed" }], {}, undefined)).toEqual({});
	});

	it("marks a session unloaded mid-run as interrupted", () => {
		const prev = [makeSummary("s1", { running: true })];
		const next = [makeSummary("s1", { running: false, loaded: false })];
		expect(updateUnseenFromSummaries({}, prev, next, {}, undefined)).toEqual({ s1: "error" });
	});

	it("uses confirmed cold results when a background turn finished before the next refresh", () => {
		const prev = [makeSummary("a", { running: true }), makeSummary("b", { lastPromptAt: 2 })];
		const next = [
			makeSummary("a", { loaded: false, lastRunOutcome: "completed" }),
			makeSummary("b", { loaded: false, lastPromptAt: 3, lastRunOutcome: "error" }),
		];
		expect(updateUnseenFromSummaries({}, prev, next, {}, undefined)).toEqual({ a: "completed", b: "error" });
	});

	it("prunes deleted, active, and newly running sessions from summaries", () => {
		const initial: UnseenSessions = {
			deleted: "completed",
			active: "completed",
			restarted: "error",
			kept: "completed",
		};
		const next = [
			makeSummary("active", { running: false }),
			makeSummary("restarted", { running: true }),
			makeSummary("kept", { running: false }),
		];
		expect(updateUnseenFromSummaries(initial, [], next, {}, "active")).toEqual({ kept: "completed" });
	});

	it("clearUnseenSession removes an entry and preserves reference when absent", () => {
		const initial: UnseenSessions = { s1: "completed" };
		expect(clearUnseenSession(initial, "missing")).toBe(initial);
		expect(clearUnseenSession(initial, undefined)).toBe(initial);
		expect(clearUnseenSession(initial, "s1")).toEqual({});
	});
});
