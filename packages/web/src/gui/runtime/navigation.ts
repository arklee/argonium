/** Session pages overlay a shared workspace page, then chat. Never retain a session or plugin handle. */
export type MainPage = {
	readonly tab: string;
	/** The side panel covered the main pane when the user expanded this tab. */
	readonly overlay: boolean;
} & ({ readonly sessionId: string; readonly cwd?: never } | { readonly cwd: string; readonly sessionId?: never });

export type MainHistory = readonly MainPage[];

export function currentPage(history: MainHistory, sessionId: string | undefined, cwd?: string) {
	const session = sessionId === undefined ? undefined : history.findLast((page) => page.sessionId === sessionId);
	return session ?? (cwd === undefined ? undefined : history.findLast((page) => page.cwd === cwd));
}

export function pushPage(history: MainHistory, page: MainPage): MainHistory {
	if (currentPage(history, page.sessionId, page.cwd)?.tab === page.tab) return history;
	const previous =
		page.cwd !== undefined
			? history.filter((item) => item.cwd !== page.cwd)
			: history.filter((item) => item.sessionId !== page.sessionId || item.tab !== page.tab);
	return [...previous, page];
}

/** A late action from a previous mount must not dismiss an entry opened since. */
export function popPage(history: MainHistory, page: MainPage): MainHistory {
	if (currentPage(history, page.sessionId, page.cwd) !== page) return history;
	return history.filter((item) => item !== page);
}

/** Explicitly returning to chat dismisses both layers; session eviction only removes its own pages. */
export function withoutSession(history: MainHistory, sessionId: string, cwd?: string): MainHistory {
	return currentPage(history, sessionId, cwd)
		? history.filter((page) => page.sessionId !== sessionId && (cwd === undefined || page.cwd !== cwd))
		: history;
}
