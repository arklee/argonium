/**
 * Open/closed choices of single items in the transcript (a tool call, a thought), by session and item key.
 * Kept outside the components so a row that the virtual list unmounts and mounts again keeps them, and so
 * a memoized group need not re-render for a click inside it. Every item starts closed; only the user
 * opens it (docs/transcript-redesign.md).
 */

import { useCallback, useSyncExternalStore } from "react";
import { useTranscriptSessionId } from "./session-context";

const choices = new Map<string, Map<string, boolean>>();
const listeners = new Set<() => void>();

function emit(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function isItemOpen(sessionId: string | undefined, key: string): boolean {
	return choices.get(sessionId ?? "")?.get(key) ?? false;
}

export function setItemOpen(sessionId: string | undefined, key: string, open: boolean): void {
	const id = sessionId ?? "";
	let map = choices.get(id);
	if (!map) {
		map = new Map();
		choices.set(id, map);
	}
	if (open) map.set(key, true);
	else map.delete(key);
	emit();
}

/** Forgets the choices for these keys (closing a turn resets what was opened inside it). */
export function resetItems(sessionId: string | undefined, keys: Iterable<string>): void {
	const map = choices.get(sessionId ?? "");
	if (!map) return;
	let changed = false;
	for (const key of keys) changed = map.delete(key) || changed;
	if (changed) emit();
}

/** An item's open state in the current transcript, and a setter. */
export function useItemOpen(key: string): [boolean, (open: boolean) => void] {
	const sessionId = useTranscriptSessionId();
	const open = useSyncExternalStore(
		subscribe,
		() => isItemOpen(sessionId, key),
		() => false,
	);
	const set = useCallback((next: boolean) => setItemOpen(sessionId, key, next), [sessionId, key]);
	return [open, set];
}
