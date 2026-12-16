import type { SessionRunOutcome, SessionState, SessionSummary } from "@argonium/shared";

/** Sessions that finished or failed in the background and have not yet been viewed by the user. */
export type UnseenSessions = Record<string, SessionRunOutcome>;

export function clearUnseenSession(unseen: UnseenSessions, sessionId: string | undefined): UnseenSessions {
	if (!sessionId || !(sessionId in unseen)) return unseen;
	const next = { ...unseen };
	delete next[sessionId];
	return next;
}

export function updateUnseenFromState(
	unseen: UnseenSessions,
	sessionId: string,
	prev: SessionState | undefined,
	next: SessionState | undefined,
	activeSessionId: string | undefined,
): UnseenSessions {
	if (!next || next.status === "running" || sessionId === activeSessionId) {
		return clearUnseenSession(unseen, sessionId);
	}
	if (prev?.status === "running" && next.status === "idle") {
		const outcome = next.lastRunOutcome ?? "completed";
		if (unseen[sessionId] === outcome) return unseen;
		return { ...unseen, [sessionId]: outcome };
	}
	return unseen;
}

export function updateUnseenFromSummaries(
	unseen: UnseenSessions,
	prevSummaries: readonly SessionSummary[],
	nextSummaries: readonly SessionSummary[],
	trackedSessionIds: Record<string, unknown>,
	activeSessionId: string | undefined,
): UnseenSessions {
	const prevById = new Map<string, SessionSummary>();
	for (const summary of prevSummaries) prevById.set(summary.sessionId, summary);

	const nextIds = new Set<string>();
	for (const summary of nextSummaries) nextIds.add(summary.sessionId);

	let next: UnseenSessions | undefined;
	const ensureMutable = (): UnseenSessions => {
		if (!next) next = { ...unseen };
		return next;
	};

	for (const id of Object.keys(unseen)) {
		if (!nextIds.has(id) || id === activeSessionId) {
			delete ensureMutable()[id];
		}
	}

	for (const summary of nextSummaries) {
		const id = summary.sessionId;
		// A list response can arrive after a tracked session has already settled in the mirror.
		if (id === activeSessionId || id in trackedSessionIds) continue;
		if (summary.running) {
			if ((next ?? unseen)[id] !== undefined) {
				delete ensureMutable()[id];
			}
			continue;
		}
		const prev = prevById.get(id);
		// A coalesced list refresh can skip the entire running interval of a fast background turn.
		const settledBetweenLists =
			summary.loaded &&
			summary.lastRunOutcome &&
			prev?.lastPromptAt !== undefined &&
			summary.lastPromptAt !== undefined &&
			summary.lastPromptAt > prev.lastPromptAt;
		if (prev?.running || settledBetweenLists) {
			// A session unloaded mid-run (backend crash, disposal) never settled: count it as interrupted.
			const outcome = summary.loaded ? (summary.lastRunOutcome ?? "completed") : "error";
			if ((next ?? unseen)[id] !== outcome) {
				ensureMutable()[id] = outcome;
			}
		}
	}

	return next ?? unseen;
}
