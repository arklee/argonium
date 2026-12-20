import type { TranscriptItem } from "@argonium/shared";
import type { Row } from "./types";

/** A user always starts a new turn. Keep any preamble with the oldest page. */
export function pageStart(items: readonly TranscriptItem[], end = items.length): number {
	let users = 0;
	let start = 0;
	for (let i = end - 1; i >= 0; i--) {
		if (items[i]?.kind !== "user") continue;
		if (++users === 80) start = i;
		if (users > 80) return start;
	}
	return 0;
}

/** Count the hidden prefix once per page change, not for each streamed update to the tail. */
export function transcriptPage(items: readonly TranscriptItem[], end = items.length) {
	const start = pageStart(items, end);
	let omitted = 0;
	for (let i = 0; i < start; i++) if (items[i]?.kind === "user") omitted++;
	return { start, omitted };
}

/** Virtua attributes the entire length change to the head when shifting. */
export function isPrepend(previous: readonly Row[], rows: readonly Row[]) {
	const added = rows.length - previous.length;
	return added > 0 && previous.length > 0 && previous.every((row, i) => row.key === rows[i + added]?.key);
}
