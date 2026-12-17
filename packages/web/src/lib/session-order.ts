import type { ProjectPrefs, SessionSummary } from "@argonium/shared";
import { FOLDERLESS, targetOf } from "@/lib/folderless";

/** When the user last sent something in the session: only their own sends move it in the list. */
export function sessionRecency(session: SessionSummary): number {
	return session.lastPromptAt ?? session.modifiedAt;
}

/** Most recently prompted first; ties by id so the order never shuffles. */
export function compareSessions(a: SessionSummary, b: SessionSummary): number {
	return sessionRecency(b) - sessionRecency(a) || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0);
}

/** `cwd` is the group's key: a project's cwd, or FOLDERLESS for all folderless sessions. */
interface ProjectGroup extends ProjectPrefs {
	sessions: SessionSummary[];
	latest: number;
}

export function groupByProject(
	sessions: SessionSummary[],
	projects: ProjectPrefs[],
	search: string,
	options?: { archived?: boolean },
): ProjectGroup[] {
	const groups = new Map<string, ProjectGroup>();
	const prefs = new Map(projects.map((p) => [p.cwd, p]));
	const query = search.trim().toLowerCase();
	// A project's place comes from all its sessions, archived and pinned ones included, so archiving,
	// pinning or searching never moves it; only a new prompt in it does.
	const recency = new Map<string, number>();
	for (const session of sessions) {
		const key = targetOf(session);
		recency.set(key, Math.max(recency.get(key) ?? 0, sessionRecency(session)));
	}
	// Added projects are listed even before their first session (while searching: when the path or alias matches).
	for (const project of projects) {
		const projectMatches =
			!query ||
			(project.cwd !== FOLDERLESS && project.cwd.toLowerCase().includes(query)) ||
			Boolean(project.name?.toLowerCase().includes(query));
		if (options?.archived || !project.addedAt || !projectMatches) continue;
		groups.set(project.cwd, {
			...project,
			sessions: [],
			latest: Math.max(project.addedAt, recency.get(project.cwd) ?? 0),
		});
	}
	for (const session of sessions) {
		if (!!session.archived !== !!options?.archived) continue;
		// Pinned sessions are listed apart (pinnedSessions), not under their project.
		if (!options?.archived && session.pinnedAt !== undefined) continue;
		// Folderless sessions each have their own directory but share one group, keyed FOLDERLESS.
		const key = targetOf(session);
		const pref = prefs.get(key);
		if (!matches(session, query, pref?.name)) continue;
		const group = groups.get(key) ?? {
			cwd: key,
			...pref,
			sessions: [],
			latest: recency.get(key) ?? 0,
		};
		group.sessions.push(session);
		groups.set(key, group);
	}
	for (const group of groups.values()) group.sessions.sort(compareSessions);
	return [...groups.values()].sort(
		(a, b) =>
			Number(!!b.pinned) - Number(!!a.pinned) || b.latest - a.latest || (a.cwd < b.cwd ? -1 : a.cwd > b.cwd ? 1 : 0),
	);
}

function matches(session: SessionSummary, query: string, projectName?: string): boolean {
	return (
		!query ||
		[session.name, session.firstMessage, session.cwd, projectName].some((value) => value?.toLowerCase().includes(query))
	);
}

/** Pinned, unarchived sessions matching the search, most recently pinned first (whatever their project's visibility). */
export function pinnedSessions(
	sessions: SessionSummary[],
	search: string,
	projects: readonly ProjectPrefs[] = [],
): SessionSummary[] {
	const query = search.trim().toLowerCase();
	const names = new Map(projects.map((p) => [p.cwd, p.name]));
	return sessions
		.filter(
			(session) =>
				session.pinnedAt !== undefined && !session.archived && matches(session, query, names.get(session.cwd)),
		)
		.sort((a, b) => (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0));
}

export const SESSION_PAGE_SIZE = 20;

/** Keep the active session visible even when it falls outside the requested prefix. */
export function sessionPage(sessions: SessionSummary[], limit: number, activeSessionId?: string) {
	const shown = sessions.slice(0, limit);
	const activeIndex =
		activeSessionId && sessions.length > limit ? sessions.findIndex((s) => s.sessionId === activeSessionId) : -1;
	if (activeIndex >= limit) shown.push(sessions[activeIndex]!);
	const more = Math.min(SESSION_PAGE_SIZE, sessions.length - shown.length);
	// Crossing the already visible session should still reveal the advertised number of new rows.
	const crossesActive = activeIndex >= limit && activeIndex < limit + more;
	return { shown, more, nextLimit: limit + more + Number(crossesActive) };
}

/** Projects removed from the sidebar keep their sessions; adding the folder again brings them back. */
export function visibleProjects(groups: ProjectGroup[]) {
	return groups.filter((group) => !group.hidden);
}

export const statusOrder = ["needsInput", "running", "waiting", "failed", "completed", "stopped", "idle"] as const;
export type SessionBucket = (typeof statusOrder)[number];

/** Only actual questions/approvals demand a response. A queued correction alone never does. */
export function sessionBucket(session: SessionSummary): SessionBucket {
	if (session.awaitingInput) return "needsInput";
	if (session.waiting) return "waiting";
	if (session.running) return "running";
	if (session.stopped) return "stopped";
	if (session.lastRunOutcome === "error") return "failed";
	return session.lastRunOutcome === "completed" ? "completed" : "idle";
}

/** Reuse the filtered project and pin lists. Status never changes project membership. */
export function groupByStatus(groups: ProjectGroup[], pinned: SessionSummary[]) {
	const buckets = new Map<SessionBucket, SessionSummary[]>();
	for (const item of [...pinned, ...groups.flatMap((group) => group.sessions)]) {
		const id = sessionBucket(item);
		const entries = buckets.get(id) ?? [];
		entries.push(item);
		buckets.set(id, entries);
	}
	return statusOrder.flatMap((id) => {
		const sessions = buckets.get(id);
		return sessions ? [{ id, sessions: sessions.sort(compareSessions) }] : [];
	});
}

/** Never inject a folder level when no project has a label. */
export function projectSections(groups: ProjectGroup[], labels: ReadonlyMap<string, string>) {
	const sections = new Map<string, ProjectGroup[]>();
	for (const group of groups) {
		const label = labels.get(group.cwd) ?? "";
		const rows = sections.get(label) ?? [];
		rows.push(group);
		sections.set(label, rows);
	}
	return [...sections]
		.sort(([a], [b]) => Number(!!a) - Number(!!b))
		.flatMap(([label, projects]) =>
			projects.map((group, index) => ({ heading: index === 0 ? label : undefined, group })),
		);
}
