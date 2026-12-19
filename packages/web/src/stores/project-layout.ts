import type { ProjectPrefs, SessionSummary } from "@argonium/shared";
import { useMemo } from "react";
import { create } from "zustand";
import { groupByProject, type ProjectOrder, projectSections, visibleProjects } from "@/lib/session-order";
import { useMe, useUsers } from "@/stores/users";

// Keep the existing group key. Ordering is a separate device preference with the same scope.
function groupKey(gateway?: string, environment?: string, user?: string) {
	return `argonium.groups.${JSON.stringify([gateway, environment, user])}`;
}

function readEntries(key: string, type: "string"): [string, string][];
function readEntries(key: string, type: "number"): [string, number][];
function readEntries(key: string, type: "string" | "number"): [string, string | number][] {
	try {
		const entries = JSON.parse(localStorage.getItem(key) ?? "[]");
		return entries.filter(
			(entry: unknown) => Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === type,
		);
	} catch {
		return [];
	}
}

function readStrings(key: string): ReadonlySet<string> {
	try {
		const items = JSON.parse(localStorage.getItem(key) ?? "[]");
		return new Set(Array.isArray(items) ? items.filter((x): x is string => typeof x === "string") : []);
	} catch {
		return new Set();
	}
}

function readLayout(key: string) {
	return {
		key,
		labels: new Map(readEntries(key, "string")),
		order: readEntries(`${key}.order`, "number"),
		collapsed: readStrings(`${key}.collapsed`),
	};
}

const useRevision = create(() => 0);

export function useProjectLayout(gateway?: string, environment?: string) {
	const key = groupKey(gateway, environment, useMe()?.id);
	const revision = useRevision();
	// biome-ignore lint/correctness/useExhaustiveDependencies: reread this device's preferences after edits
	return useMemo(() => readLayout(key), [key, revision]);
}

export function saveProjectLayout(
	key: string,
	change: { labels: Map<string, string> } | { order: ProjectOrder } | { collapsed: Iterable<string> },
) {
	if ("labels" in change) localStorage.setItem(key, JSON.stringify([...change.labels]));
	else if ("order" in change) localStorage.setItem(`${key}.order`, JSON.stringify(change.order));
	else localStorage.setItem(`${key}.collapsed`, JSON.stringify([...change.collapsed]));
	useRevision.setState((n) => n + 1);
}

/** Non-React navigation (shortcuts and new sessions) should follow the same rows as the sidebar. */
export function orderedProjects(
	state: { gatewayUrl?: string; environment?: { id: string }; sessions: SessionSummary[]; projects: ProjectPrefs[] },
	search: string,
) {
	const user = useUsers.getState().users.find((u) => u.current);
	const { labels, order } = readLayout(groupKey(state.gatewayUrl, state.environment?.id, user?.id));
	return projectSections(visibleProjects(groupByProject(state.sessions, state.projects, search)), labels, order);
}
