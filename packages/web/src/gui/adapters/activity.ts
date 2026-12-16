import type { ActivitySession, GuiActivity } from "@argonium/gui-sdk";
import type { SessionState, SessionSummary } from "@argonium/shared";
import { useSyncExternalStore } from "react";
import type { UnseenSessions } from "@/lib/unseen-sessions";
import { useApp } from "@/stores/app";

const rank: Record<ActivitySession["status"], number> = { awaiting: 0, running: 1, error: 2, completed: 3 };

function title(summary: SessionSummary) {
	const text = (summary.name || summary.firstMessage).trim().replace(/\s+/g, " ");
	return text.length > 80 ? `${text.slice(0, 79)}…` : text;
}

/**
 * A read-only projection of what the sidebar already shows (D59): the session list for the current
 * environment, live mirrors where attached, and the unseen-outcome markers. No second state machine.
 */
export function projectActivity(
	sessions: readonly SessionSummary[],
	states: Readonly<Record<string, SessionState>>,
	unseen: UnseenSessions,
): ActivitySession[] {
	const items: ActivitySession[] = [];
	for (const summary of sessions) {
		const state = states[summary.sessionId];
		const awaiting = state ? state.pendingInteractions.length > 0 : !!summary.awaitingInput;
		const running = state ? state.status === "running" : summary.running;
		const outcome = unseen[summary.sessionId];
		const status: ActivitySession["status"] | undefined = awaiting
			? "awaiting"
			: running
				? "running"
				: outcome === "completed"
					? "completed"
					: outcome === "error"
						? "error"
						: undefined;
		if (!status) continue;
		items.push(Object.freeze({ id: summary.sessionId, title: title(summary), status, cwd: summary.cwd }));
	}
	// Stable sort keeps the list's own recency order within a status.
	return items.sort((a, b) => rank[a.status] - rank[b.status]);
}

function same(a: readonly ActivitySession[], b: readonly ActivitySession[]) {
	return (
		a.length === b.length &&
		a.every((x, i) => {
			const y = b[i]!;
			return x.id === y.id && x.status === y.status && x.title === y.title && x.cwd === y.cwd;
		})
	);
}

let cache: { sessions: unknown; states: unknown; unseen: unknown; value: readonly ActivitySession[] } | undefined;
/** Streaming replaces sessionStates on every event; only a visible change produces a new array. */
function snapshot(): readonly ActivitySession[] {
	const { sessions, sessionStates, unseenSessions } = useApp.getState();
	if (cache && cache.sessions === sessions && cache.states === sessionStates && cache.unseen === unseenSessions)
		return cache.value;
	const next = projectActivity(sessions, sessionStates, unseenSessions);
	const value = cache && same(next, cache.value) ? cache.value : Object.freeze(next);
	cache = { sessions, states: sessionStates, unseen: unseenSessions, value };
	return value;
}

export const activity: GuiActivity = Object.freeze({
	useSessions() {
		return useSyncExternalStore(useApp.subscribe, snapshot);
	},
});
