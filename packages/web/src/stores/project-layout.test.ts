import { afterEach, expect, it, vi } from "vitest";
import { moveProject } from "@/lib/session-order";
import { orderedProjects, saveProjectLayout } from "./project-layout";

afterEach(() => {
	vi.unstubAllGlobals();
});

it("restores project order alongside existing labels only in the same environment", () => {
	const storage = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => storage.set(key, value),
	});
	const key = 'argonium.groups.["gateway","work",null]';
	storage.set(key, JSON.stringify([["/a", "team"]]));
	const projects = [
		{ cwd: "/a", addedAt: 3 },
		{ cwd: "/b", addedAt: 2 },
		{ cwd: "/c", addedAt: 1 },
	];
	const read = (id: string) =>
		orderedProjects({ gatewayUrl: "gateway", environment: { id }, sessions: [], projects }, "");
	const order = moveProject(read("work"), 0, 1);
	expect(order).toBeDefined();
	saveProjectLayout(key, { order: order! });
	expect(read("work").map(({ group }) => group.cwd)).toEqual(["/c", "/b", "/a"]);
	expect(read("work")[2]?.heading).toBe("team");
	expect(read("other").map(({ group }) => group.cwd)).toEqual(["/a", "/b", "/c"]);
});

it("persists collapsed projects per environment without touching labels or order", () => {
	const storage = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => storage.get(key) ?? null,
		setItem: (key: string, value: string) => storage.set(key, value),
	});
	const key = 'argonium.groups.["gateway","work",null]';
	saveProjectLayout(key, { labels: new Map([["/a", "team"]]) });
	saveProjectLayout(key, { order: [["/b", 1]] });
	saveProjectLayout(key, { collapsed: new Set(["/b"]) });

	expect(JSON.parse(storage.get(`${key}.collapsed`) ?? "[]")).toEqual(["/b"]);
	expect(JSON.parse(storage.get(key) ?? "[]")).toEqual([["/a", "team"]]);
	expect(JSON.parse(storage.get(`${key}.order`) ?? "[]")).toEqual([["/b", 1]]);
	expect(storage.get('argonium.groups.["gateway","other",null].collapsed')).toBeUndefined();
});
