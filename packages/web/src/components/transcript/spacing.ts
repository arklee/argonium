import { isJobNotice } from "@/lib/transcript/jobs";
import type { Row, RowKind } from "@/lib/transcript/types";

/**
 * Space between transcript rows (decisions D45): each kind wants some room above and below it, and two
 * neighbors get the larger of the two, like collapsing margins. Process rows sit tight; replies breathe.
 */
const ABOVE: Record<RowKind, number> = {
	todo: 8,
	user: 36,
	notice: 24,
	group: 12,
	turnNotice: 4,
	reply: 16,
	pinned: 8,
	footer: 4,
	status: 8,
};

const BELOW: Record<RowKind, number> = {
	todo: 8,
	user: 0,
	notice: 0,
	group: 12,
	turnNotice: 4,
	reply: 16,
	pinned: 8,
	footer: 0,
	status: 0,
};

/** Top padding of a row in px; the first row clears the window's top edge. */
export function rowGap(row: Row, previous: Row | undefined): number {
	if (!previous) return 28;
	const above = row.kind === "notice" && isJobNotice(row.item) ? ABOVE.turnNotice : ABOVE[row.kind];
	return Math.max(BELOW[previous.kind], above);
}
