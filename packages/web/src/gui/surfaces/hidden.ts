import { useSyncExternalStore } from "react";

/**
 * Overlays the user turned off in Settings (D59). Host-owned: a plugin cannot show an overlay the user hid,
 * and the choice survives the plugin's own settings. Keyed by entry id, so it covers both placements.
 */
const KEY = "argon.overlays.hidden";
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: ReadonlySet<string> } | undefined;

function read(): ReadonlySet<string> {
	let raw: string | null = null;
	try {
		raw = localStorage.getItem(KEY);
	} catch {
		/* Storage unavailable: nothing hidden. */
	}
	if (cache?.raw === raw) return cache.value;
	let ids: string[] = [];
	try {
		const parsed: unknown = raw ? JSON.parse(raw) : [];
		if (Array.isArray(parsed)) ids = parsed.filter((x): x is string => typeof x === "string").slice(0, 256);
	} catch {
		/* Corrupt value: nothing hidden. */
	}
	cache = { raw, value: new Set(ids) };
	return cache.value;
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	const storage = (event: StorageEvent) => event.key === KEY && listener();
	window.addEventListener("storage", storage);
	return () => {
		listeners.delete(listener);
		window.removeEventListener("storage", storage);
	};
}

export function useHiddenOverlays(): ReadonlySet<string> {
	return useSyncExternalStore(subscribe, read, read);
}

export function setOverlayHidden(id: string, hidden: boolean) {
	const next = new Set(read());
	if (hidden) next.add(id);
	else next.delete(id);
	try {
		localStorage.setItem(KEY, JSON.stringify([...next]));
	} catch {
		return;
	}
	for (const listener of listeners) listener();
}

/** All overlays at once, from the tray or Settings. Kept apart from the per-item list so that list survives. */
const SUSPENDED = "argon.overlays.suspended";
const suspendListeners = new Set<() => void>();

function readSuspended(): boolean {
	try {
		return localStorage.getItem(SUSPENDED) === "1";
	} catch {
		return false;
	}
}

function subscribeSuspended(listener: () => void) {
	suspendListeners.add(listener);
	const storage = (event: StorageEvent) => event.key === SUSPENDED && listener();
	window.addEventListener("storage", storage);
	return () => {
		suspendListeners.delete(listener);
		window.removeEventListener("storage", storage);
	};
}

export function useOverlaysSuspended(): boolean {
	return useSyncExternalStore(subscribeSuspended, readSuspended, readSuspended);
}

export function setOverlaysSuspended(suspended: boolean) {
	try {
		if (suspended) localStorage.setItem(SUSPENDED, "1");
		else localStorage.removeItem(SUSPENDED);
	} catch {
		return;
	}
	for (const listener of suspendListeners) listener();
}

export function toggleOverlaysSuspended() {
	setOverlaysSuspended(!readSuspended());
}
