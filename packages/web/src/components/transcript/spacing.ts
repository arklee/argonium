import { isJobNotice } from "@/lib/transcript/jobs";
import type { Row, RowKind } from "@/lib/transcript/types";

export type ProcessRailPosition = "only" | "start" | "middle" | "end";

type GapTier = "none" | "footer" | "process" | "misc" | "reply" | "notice" | "user";

const TIER_RANK: Record<GapTier, number> = {
	none: 0,
	footer: 1,
	process: 2,
	misc: 3,
	reply: 4,
	notice: 5,
	user: 6,
};

const TIER_CSS: Record<GapTier, string> = {
	none: "0px",
	footer: "4px",
	process: "var(--row-gap-process, 3px)",
	misc: "var(--row-gap-misc, 8px)",
	reply: "var(--row-gap-reply, 16px)",
	notice: "var(--row-gap-notice, 20px)",
	user: "var(--row-gap-user, 32px)",
};

/** Whether a transcript row belongs to the execution-process rail. */
export function isProcessRow(row: Row | undefined): boolean {
	if (!row) return false;
	return (
		row.kind === "group" ||
		row.kind === "pinned" ||
		row.kind === "turnNotice" ||
		(row.kind === "notice" && isJobNotice(row.item))
	);
}

/** Position of a process row within a contiguous run of process rows, for rendering the left rail. */
export function processRailPosition(rows: readonly Row[], index: number): ProcessRailPosition | undefined {
	if (!isProcessRow(rows[index])) return undefined;
	const prev = isProcessRow(rows[index - 1]);
	const next = isProcessRow(rows[index + 1]);
	if (prev && next) return "middle";
	if (prev) return "end";
	if (next) return "start";
	return "only";
}

/**
 * Space between transcript rows (decisions D45): each kind wants some room above and below it, and two
 * neighbors get the larger of the two, like collapsing margins. Consecutive process rows sit tight;
 * replies breathe.
 */
const ABOVE: Record<RowKind, GapTier> = {
	summary: "reply",
	todo: "misc",
	user: "user",
	notice: "notice",
	group: "misc",
	turnNotice: "misc",
	reply: "reply",
	pinned: "misc",
	footer: "footer",
	status: "misc",
};

const BELOW: Record<RowKind, GapTier> = {
	summary: "misc",
	todo: "misc",
	user: "none",
	notice: "none",
	group: "misc",
	turnNotice: "misc",
	reply: "reply",
	pinned: "misc",
	footer: "none",
	status: "none",
};

/** Top padding of a row as a CSS length; the first row clears the window's top edge. */
export function rowGap(row: Row, previous: Row | undefined): string {
	if (!previous) return "calc(var(--row-gap-user, 32px) - 4px)";
	if (isProcessRow(previous) && isProcessRow(row)) return TIER_CSS.process;
	const above: GapTier = row.kind === "notice" && isJobNotice(row.item) ? "misc" : ABOVE[row.kind];
	const below: GapTier = previous.kind === "notice" && isJobNotice(previous.item) ? "misc" : BELOW[previous.kind];
	const winner = TIER_RANK[below] >= TIER_RANK[above] ? below : above;
	return TIER_CSS[winner];
}
