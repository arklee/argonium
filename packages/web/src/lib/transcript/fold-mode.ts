/**
 * When a finished turn folds by default (docs/transcript-redesign.md). A per-browser preference
 * (decisions D12), saved in localStorage like the theme. It only picks the turn-level default in
 * `rows.ts`; grouping and drawing are the same in every mode, and the user's own choice always wins.
 * - "never": finished turns stay open.
 * - "nextMessage": a turn folds once a user message follows it (the default: nothing moves while reading).
 * - "complete": a turn folds as soon as it finishes.
 */

import { useSyncExternalStore } from "react";

export type TurnFoldMode = "never" | "nextMessage" | "complete";

const KEY = "argon.turnFold";
export const TURN_FOLD_MODES: readonly TurnFoldMode[] = ["never", "nextMessage", "complete"];
export const DEFAULT_TURN_FOLD_MODE: TurnFoldMode = "nextMessage";
const listeners = new Set<() => void>();

export function getTurnFoldMode(): TurnFoldMode {
	try {
		const value = localStorage.getItem(KEY);
		return TURN_FOLD_MODES.includes(value as TurnFoldMode) ? (value as TurnFoldMode) : DEFAULT_TURN_FOLD_MODE;
	} catch {
		return DEFAULT_TURN_FOLD_MODE;
	}
}

export function setTurnFoldMode(mode: TurnFoldMode): void {
	try {
		if (mode === DEFAULT_TURN_FOLD_MODE) localStorage.removeItem(KEY);
		else localStorage.setItem(KEY, mode);
	} catch {
		// Storage unavailable: the choice lasts for this page only.
	}
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	const onStorage = (event: StorageEvent) => {
		if (event.key === KEY) listener();
	};
	window.addEventListener("storage", onStorage);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", onStorage);
	};
}

export function useTurnFoldMode(): TurnFoldMode {
	return useSyncExternalStore(subscribe, getTurnFoldMode, () => DEFAULT_TURN_FOLD_MODE);
}
