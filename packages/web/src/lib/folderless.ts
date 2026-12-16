/**
 * Folderless sessions (decisions D53): each one works in its own backend-made directory. The UI treats them as
 * one place, "No folder": new sessions there get a fresh directory, and the sidebar lists them in one group.
 */

import type { SessionState, SessionSummary } from "@argonium/shared";

/**
 * Stands for "No folder" wherever the UI keys by project: new-session targets, draft keys, sidebar groups.
 * Not a path: never send it to the backend as a cwd.
 */
export const FOLDERLESS = "argon:folderless";

/** Where a new session "next to" this one goes, and the group it is listed under. */
export function targetOf(session: Pick<SessionState | SessionSummary, "cwd" | "folderless">): string {
	return session.folderless ? FOLDERLESS : session.cwd;
}
