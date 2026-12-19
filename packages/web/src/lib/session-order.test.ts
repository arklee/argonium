import type { SessionSummary } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { FOLDERLESS } from "./folderless";
import {
	groupByProject,
	groupByStatus,
	moveProject,
	pinnedSessions,
	projectSections,
	sessionPage,
	visibleProjects,
} from "./session-order";

const session = (sessionId: string, archived?: boolean): SessionSummary => ({
	sessionId,
	sessionPath: `/project/${sessionId}.jsonl`,
	cwd: "/project",
	createdAt: 1,
	modifiedAt: 2,
	messageCount: 1,
	firstMessage: "",
	loaded: false,
	running: false,
	archived,
});
const sessions = [session("active"), session("archived", true)];
const projects = [{ cwd: "/empty", addedAt: 1 }];

describe("groupByProject archives", () => {
	it("excludes archives by default and preserves added empty projects", () => {
		const groups = groupByProject(sessions, projects, "");
		expect(groups.map((group) => group.cwd)).toEqual(["/empty", "/project"]);
		expect(groups[1]?.sessions.map((item) => item.sessionId)).toEqual(["active"]);
	});
	it("shows only archives and omits empty added projects", () => {
		const groups = groupByProject(sessions, projects, "", { archived: true });
		expect(groups).toHaveLength(1);
		expect(groups[0]?.sessions.map((item) => item.sessionId)).toEqual(["archived"]);
		expect(groupByProject(sessions, projects, "missing", { archived: true })).toEqual([]);
	});
});

describe("pinned sessions", () => {
	const pinned = (sessionId: string, pinnedAt: number, extra?: Partial<SessionSummary>) => ({
		...session(sessionId),
		pinnedAt,
		...extra,
	});
	const list = [session("plain"), pinned("old", 1), pinned("new", 2, { name: "Release notes" })];

	it("lists pins apart, newest pin first, and keeps them out of project groups", () => {
		expect(pinnedSessions(list, "").map((s) => s.sessionId)).toEqual(["new", "old"]);
		expect(groupByProject(list, [], "")[0]?.sessions.map((s) => s.sessionId)).toEqual(["plain"]);
	});
	it("filters pins by the search and ignores archived ones", () => {
		expect(pinnedSessions(list, "release").map((s) => s.sessionId)).toEqual(["new"]);
		expect(pinnedSessions(list, "alias", [{ cwd: "/project", name: "My Alias" }]).map((s) => s.sessionId)).toEqual([
			"new",
			"old",
		]);
		expect(pinnedSessions([pinned("gone", 3, { archived: true })], "")).toEqual([]);
	});
});

describe("project aliases", () => {
	it("preserves project name on groups and matches search by alias", () => {
		const aliased = [
			{ cwd: "/project", name: "Frontend App" },
			{ cwd: "/empty", name: "Sandbox", addedAt: 1 },
		];
		const groups = groupByProject(sessions, aliased, "frontend");
		expect(groups.map((g) => [g.cwd, g.name])).toEqual([["/project", "Frontend App"]]);
		const emptyMatch = groupByProject(sessions, aliased, "sandbox");
		expect(emptyMatch.map((g) => [g.cwd, g.name])).toEqual([["/empty", "Sandbox"]]);
	});
});

describe("sessionPage", () => {
	const list = Array.from({ length: 52 }, (_, i) => session(String(i)));
	it("reveals at most 20 additional sessions per click, then only the remaining rows", () => {
		const first = sessionPage(list, 5);
		expect(first.shown).toEqual(list.slice(0, 5));
		expect(first.more).toBe(20);
		const second = sessionPage(list, first.nextLimit);
		expect(second.shown).toEqual(list.slice(0, 25));
		const third = sessionPage(list, second.nextLimit);
		expect(third.more).toBe(7);
		expect(sessionPage(list, third.nextLimit)).toMatchObject({ shown: list, more: 0 });
	});
	it.each(["0", "5", "24", "25", "51"])("keeps active session %s visible exactly once across pages", (id) => {
		let page = sessionPage(list, 5, id);
		expect(page.shown).toHaveLength(id === "0" ? 5 : 6);
		for (let i = 0; i < 3; i++) {
			const next = sessionPage(list, page.nextLimit, id);
			expect(next.shown).toHaveLength(page.shown.length + page.more);
			expect(next.shown.filter((s) => s.sessionId === id)).toHaveLength(1);
			page = next;
		}
		expect(page.shown).toEqual(list);
	});
	it("does not offer to reveal an already visible last row or add a filtered-out session", () => {
		expect(sessionPage(list.slice(0, 6), 5, "5").more).toBe(0);
		expect(sessionPage(list.slice(0, 21), 20, "51")).toMatchObject({ shown: list.slice(0, 20), more: 1 });
	});
});

describe("ordering by the user's last prompt", () => {
	const at = (
		sessionId: string,
		cwd: string,
		lastPromptAt: number,
		extra?: Partial<SessionSummary>,
	): SessionSummary => ({
		...session(sessionId),
		sessionPath: `${cwd}/${sessionId}.jsonl`,
		cwd,
		lastPromptAt,
		modifiedAt: 1000 - lastPromptAt,
		...extra,
	});

	it("orders sessions by lastPromptAt, not by the agent's later replies", () => {
		const groups = groupByProject([at("old", "/a", 1), at("new", "/a", 5)], [], "");
		expect(groups[0]?.sessions.map((s) => s.sessionId)).toEqual(["new", "old"]);
	});
	it("falls back to modifiedAt and breaks ties by id", () => {
		const legacy = (id: string, modifiedAt: number) => ({ ...session(id), modifiedAt });
		const groups = groupByProject([legacy("b", 3), legacy("c", 4), legacy("a", 3)], [], "");
		expect(groups[0]?.sessions.map((s) => s.sessionId)).toEqual(["c", "a", "b"]);
	});
	it("moves only the prompted session, not its project, even when searching by session name", () => {
		const prefs = [
			{ cwd: "/a", addedAt: 1 },
			{ cwd: "/b", addedAt: 2 },
			{ cwd: "/p", pinned: true, addedAt: 1 },
		];
		const list = [
			at("a1", "/a", 10, { name: "match" }),
			at("a2", "/a", 20),
			at("b1", "/b", 30, { name: "match" }),
			at("p1", "/p", 5),
		];
		const view = (query: string) =>
			groupByProject(list, prefs, query).map((g) => [g.cwd, ...g.sessions.map((s) => s.sessionId)]);
		expect(view("")).toEqual([
			["/p", "p1"],
			["/b", "b1"],
			["/a", "a2", "a1"],
		]);
		list[0] = at("a1", "/a", 40, { name: "match" });
		expect(view("")).toEqual([
			["/p", "p1"],
			["/b", "b1"],
			["/a", "a1", "a2"],
		]);
		expect(view("match")).toEqual([
			["/b", "b1"],
			["/a", "a1"],
		]);
	});
	it("keeps a project in place when its newest session is archived or pinned", () => {
		const base = [at("a1", "/a", 10), at("a2", "/a", 2), at("b1", "/b", 5)];
		expect(groupByProject(base, [], "").map((g) => g.cwd)).toEqual(["/a", "/b"]);
		const archived = [at("a1", "/a", 10, { archived: true }), ...base.slice(1)];
		expect(groupByProject(archived, [], "").map((g) => g.cwd)).toEqual(["/a", "/b"]);
		const pinned = [at("a1", "/a", 10, { pinnedAt: 1 }), ...base.slice(1)];
		expect(groupByProject(pinned, [], "").map((g) => g.cwd)).toEqual(["/a", "/b"]);
	});
});

describe("manual project order", () => {
	const prefs = [
		{ cwd: "/a", addedAt: 3 },
		{ cwd: "/b", addedAt: 2 },
		{ cwd: "/c", addedAt: 1 },
	];
	const labels = new Map<string, string>();
	const rows = projectSections(groupByProject([], prefs, ""), labels);
	it("restores a move in either direction and puts new or re-added folders above it", () => {
		const order = moveProject(rows, 0, 2);
		const restored = projectSections(groupByProject([], prefs, ""), labels, order);
		expect(restored.map((r) => r.group.cwd)).toEqual(["/b", "/c", "/a"]);
		expect(moveProject(restored, 2, 0)).toEqual([
			["/a", 3],
			["/b", 2],
			["/c", 1],
		]);
		const next = [...prefs.slice(0, 2), { cwd: "/c", addedAt: 4 }, { cwd: "/new", addedAt: 5 }];
		const groups = groupByProject([], next, "");
		expect(projectSections(groups, labels, order).map((r) => r.group.cwd)).toEqual(["/new", "/c", "/b", "/a"]);
	});
	it("keeps pins, labels and No folder separate", () => {
		const groups = groupByProject(
			[],
			[...prefs, { cwd: "/pin", addedAt: 1, pinned: true }, { cwd: FOLDERLESS, addedAt: 1 }],
			"",
		);
		const labeled = new Map([["/c", "team"]]);
		const rows = projectSections(groups, labeled);
		expect(rows.map((r) => r.group.cwd)).toEqual(["/pin", "/a", "/b", FOLDERLESS, "/c"]);
		expect(moveProject(rows, 0, 1)).toBeUndefined();
		expect(moveProject(rows, 2, 3)).toBeUndefined();
		expect(moveProject(rows, 1, 4)).toBeUndefined();
		const moved = projectSections(groups, labeled, moveProject(rows, 2, 1));
		expect(moved.map((r) => r.group.cwd)).toEqual(["/pin", "/b", "/a", FOLDERLESS, "/c"]);
	});
});

describe("folderless search matching", () => {
	it("matches folderless group by display name, not by the FOLDERLESS sentinel", () => {
		const effective = [{ cwd: FOLDERLESS, addedAt: 1, name: "No folder" }];
		expect(groupByProject([], effective, "argon")).toEqual([]);
		expect(groupByProject([], effective, "no folder").map((g) => g.cwd)).toEqual([FOLDERLESS]);
	});
});

it("shows each matching, visible session once, with attention separate from retries and idle", () => {
	const rows: SessionSummary[] = [
		{ ...session("action"), running: true, awaitingInput: true, waiting: true },
		{ ...session("retry"), running: true, waiting: true },
		{ ...session("active"), running: true, pinnedAt: 3, cwd: "/other" },
		{ ...session("success"), lastRunOutcome: "completed" },
		{ ...session("stopped"), stopped: true, lastRunOutcome: "completed" },
		{ ...session("failure"), lastRunOutcome: "error" },
		{ ...session("invisible"), cwd: "/gone" },
		session("old", true),
		session("unknown"),
	];
	const view = (query: string) =>
		groupByStatus(
			visibleProjects(groupByProject(rows, [{ cwd: "/gone", hidden: true }], query)),
			pinnedSessions(rows, query),
		);
	expect(view("").map(({ id, sessions }) => [id, ...sessions.map((s) => s.sessionId)])).toEqual([
		["needsInput", "action"],
		["running", "active"],
		["waiting", "retry"],
		["failed", "failure"],
		["completed", "success"],
		["stopped", "stopped"],
		["idle", "unknown"],
	]);
	expect(view("other")).toEqual([{ id: "running", sessions: [rows[2]] }]);
});

it("groups labels for display only and adds no level for ungrouped projects", () => {
	const groups = groupByProject(
		[],
		["a", "b", "c", "d"].map((cwd) => ({ cwd, addedAt: 5 })),
		"",
	);
	expect(projectSections(groups, new Map()).some((x) => !!x.heading)).toBe(false);
	const labels = new Map([
		["a", "team"],
		["c", "team"],
		["d", "home"],
	]);
	expect(projectSections(groups, labels).map(({ heading, group }) => [heading, group.cwd])).toEqual([
		["", "b"],
		["team", "a"],
		[undefined, "c"],
		["home", "d"],
	]);
	expect(groups.map((g) => g.cwd)).toEqual(["a", "b", "c", "d"]);
});
