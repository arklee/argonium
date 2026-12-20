/** A virtual row can unmount at any time. Store both explicit choices independently of the display default. */
import { useCallback, useSyncExternalStore } from "react";
import { useTranscriptSessionId } from "./session-context";

const choices = new Map<string, Map<string, boolean>>();
const listeners = new Set<() => void>();
const summaries = new Map<string, ReadonlySet<string>>();
const closed = new Set<string>();

function emit(): void {
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function isItemOpen(sessionId: string | undefined, key: string, initial = false): boolean {
	if (key.startsWith("work:") || key.startsWith("tasks:")) return !!summaries.get(sessionId ?? "")?.has(key);
	return choices.get(sessionId ?? "")?.get(key) ?? initial;
}

export function setItemOpen(sessionId: string | undefined, key: string, open: boolean): void {
	const id = sessionId ?? "";
	if (key.startsWith("work:") || key.startsWith("tasks:")) {
		const next = new Set(summaries.get(id));
		if (open) next.add(key);
		else next.delete(key);
		summaries.set(id, next);
		emit();
		return;
	}
	let map = choices.get(id);
	if (!map) {
		map = new Map();
		choices.set(id, map);
	}
	map.set(key, open);
	emit();
}

/** Only answer-level disclosures change which virtual rows are mounted. */
export function useSummaryChoices(sessionId?: string) {
	const read = () => (sessionId ? (summaries.get(sessionId) ?? closed) : undefined);
	return useSyncExternalStore(subscribe, read, read);
}

/** Changing display level applies immediately, leaving thoughts and file summaries alone. */
export function resetToolChoices() {
	for (const items of choices.values())
		for (const key of items.keys()) if (key.startsWith("call:") || key.startsWith("group:")) items.delete(key);
	emit();
}
export function clearDisclosures(id?: string) {
	if (id === undefined) {
		choices.clear();
		summaries.clear();
	} else {
		choices.delete(id);
		summaries.delete(id);
	}
}

/** An item's open state in the current transcript, and a setter. */
export function useItemOpen(key: string, initial = false): [boolean, (open: boolean) => void] {
	const sessionId = useTranscriptSessionId();
	const open = useSyncExternalStore(
		subscribe,
		() => isItemOpen(sessionId, key, initial),
		() => initial,
	);
	const set = useCallback((next: boolean) => setItemOpen(sessionId, key, next), [sessionId, key]);
	return [open, set];
}
