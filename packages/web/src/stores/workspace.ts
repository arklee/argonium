import { create } from "zustand";
import type { useApp } from "./app";

/** Each feature owns its actions and per-directory data. The workspace adapter swaps the data on gateway, session or directory changes. */
export function createWorkspaceStore<State extends object, Actions extends object>(
	initial: State,
	actions: (patch: (cwd: string, change: (previous: State) => Partial<State>) => void) => Actions,
) {
	return create<{ byCwd: Record<string, State> } & Actions>((set) => ({
		byCwd: {},
		...actions((cwd, change) => {
			set((state) => {
				const previous = state.byCwd[cwd] ?? initial;
				const patch = change(previous);
				if (!Object.keys(patch).length) return state;
				return { ...state, byCwd: { ...state.byCwd, [cwd]: { ...previous, ...patch } } };
			});
		}),
	}));
}

/** A backend path or a descendant, allowing either separator. */
export function under(candidate: string, path: string): boolean {
	return candidate === path || candidate.startsWith(`${path}/`) || candidate.startsWith(`${path}\\`);
}

export function workspaceScope(s: ReturnType<typeof useApp.getState>) {
	const id = s.activeSessionId;
	if (!s.environment && !id) return;
	return JSON.stringify([s.gatewayUrl, s.environment?.id, id, id && s.sessionStates[id]?.cwd]);
}
