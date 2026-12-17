import { useSyncExternalStore } from "react";
import { resetToolChoices } from "./disclosure";

export const levels = ["compact", "normal", "detailed"] as const;
export type ToolLevel = (typeof levels)[number];
const key = "argonium.toolLevel";
const listeners = new Set<() => void>();
let temporary: ToolLevel | undefined;
function read(): ToolLevel {
	if (temporary) return temporary;
	try {
		const value = localStorage.getItem(key);
		if (levels.some((level) => level === value)) return value as ToolLevel;
	} catch {
		/* private browsing */
	}
	return "compact";
}
function refresh() {
	resetToolChoices();
	for (const listener of listeners) listener();
}
function onStorage(event: StorageEvent) {
	if (event.key === key || event.key === null) refresh();
}
function subscribe(listener: () => void) {
	if (!listeners.size) window.addEventListener("storage", onStorage);
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
		if (!listeners.size) window.removeEventListener("storage", onStorage);
	};
}
export function setToolLevel(level: ToolLevel) {
	if (read() === level) return;
	try {
		localStorage.setItem(key, level);
		temporary = undefined;
	} catch {
		temporary = level;
	}
	refresh();
}
export function useToolLevel() {
	return useSyncExternalStore(subscribe, read, () => "compact" as const);
}
