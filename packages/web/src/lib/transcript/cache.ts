import type { CacheSnapshot } from "virtua";
import { clearDisclosures } from "./disclosure";
import type { ReadingPosition } from "./reading-position";

interface ViewCache {
	heights?: CacheSnapshot;
	/** Virtualizer measurements are indexed from the first projected row. */
	firstKey?: string;
}
const views = new Map<string, ViewCache>();
// A few scalars per scrolled-away session can outlive the LRU of measured heights.
// Never retain rows, messages or virtualizer handles here.
const positions = new Map<string, ReadingPosition>();

export function readingPosition(id: string) {
	return positions.get(id);
}

export function rememberPosition(id: string, view: ViewCache, position: ReadingPosition | undefined) {
	if (views.get(id) !== view) return; // A late unmount after deletion or a backend switch.
	if (position) positions.set(id, position);
	else positions.delete(id);
}

/** A controlled view owns its cache. Its source id can never collide with an Argon session id. */
export function transcriptCache(id?: string): ViewCache {
	if (id === undefined) return {};
	const view: ViewCache = views.get(id) ?? {};
	views.delete(id);
	views.set(id, view);
	if (views.size > 20) views.delete(views.keys().next().value!);
	return view;
}

/** Confirmed deletion only; omit id on backend change. Late unmounts write to the detached view. */
export function clearTranscriptCache(id?: string) {
	clearDisclosures(id);
	if (id === undefined) {
		views.clear();
		positions.clear();
	} else {
		views.delete(id);
		positions.delete(id);
	}
}
