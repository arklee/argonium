import type { LiveStatus, Row, Segment, UserItem } from "./types";

export interface TurnMark {
	index: number;
	key: string;
	item: UserItem;
}

/** Last question at or before the reading line. Preamble belongs to the first question. */
export function turnAtRow(turns: readonly TurnMark[], row: number) {
	let low = 0;
	let high = turns.length;
	while (low < high) {
		const mid = (low + high) >>> 1;
		if (turns[mid]!.index <= row) low = mid + 1;
		else high = mid;
	}
	return Math.max(0, low - 1);
}

interface RowProjection {
	blocks: { segment: Segment; last: boolean; legacy: boolean; rows: Row[] }[];
	rows: Row[];
	turns: TurnMark[];
}

/** Only animate appends, not virtual remounts, branch replacements or confirmation of an optimistic send. */
export function isAppendedRow(rows: readonly Row[], index: number, previous?: readonly Row[]): boolean {
	const row = rows[index];
	if (!row || row.kind === "status" || row.kind === "footer" || row.kind === "todo") return false;
	// A first send mounts the list itself. Its first virtual rows may render after the list commits.
	if (row.kind === "user" && row.item.id === "sending") return true;
	if (!previous?.length) return false;
	const start = previous.length - Number(previous.at(-1)?.kind === "status");
	if (index < start) return false;
	const tail = previous[start - 1];
	const current = rows[start - 1];
	// A confirmation can arrive in the same batch as the first reply.
	return (
		tail?.key === current?.key || (tail?.kind === "user" && tail.item.id === "sending" && current?.kind === "user")
	);
}

/** One row per visible block. A tool disclosure never removes surrounding replies. */
function rowsOf(segment: Segment, last: boolean, legacy: boolean): Row[] {
	if (segment.type === "item") {
		if (segment.hidden) return [];
		const { item } = segment;
		const key = `item-${item.id}`;
		return item.kind === "user" ? [{ kind: "user", key, item }] : [{ kind: "notice", key, item }];
	}
	const { turn } = segment;
	const rows: Row[] = turn.entries.map((entry): Row => {
		switch (entry.type) {
			case "group":
				return { kind: "group", key: `group-${entry.group.key}`, turn, group: entry.group };
			case "reply":
				return { kind: "reply", key: `reply-${entry.key}`, turn, reply: entry };
			case "pinned":
				return { kind: "pinned", key: `pinned-${entry.key}`, turn, call: entry.call };
			default:
				return { kind: "turnNotice", key: `turn-notice-${entry.item.id}`, turn, item: entry.item };
		}
	});
	if (turn.todo?.snapshot.items.length || legacy) {
		// A final message may stop streaming before the run settles. Keep all its trailing
		// text blocks below the card during that interval, including a partial answer on stop.
		let index = rows.length;
		while (index > 0) {
			const row = rows[index - 1];
			if (row?.kind !== "reply") break;
			if (!row.reply.trailing && !row.reply.final && !row.reply.streaming) break;
			index--;
		}
		rows.splice(index, 0, { kind: "todo", key: `todo-${turn.id}`, turn });
	}
	if (turn.status !== "running") rows.push({ kind: "footer", key: `footer-${turn.id}`, turn, last });
	return rows;
}

/** Completed turns keep their objects across frames. No tool preference participates in projection. */
export function projectRows(
	segments: readonly Segment[],
	previous?: RowProjection,
	live?: { status: LiveStatus; startedAt?: number },
	legacyTodo?: Segment,
): RowProjection {
	const lastIndex = segments.findLastIndex((segment) => segment.type === "turn");
	const rows: Row[] = [];
	// Build the index while projecting rows. A streaming tail normally leaves the entire index unchanged.
	const prior = previous?.turns ?? [];
	let turns: TurnMark[] | undefined;
	let count = 0;
	const blocks = segments.map((segment, index) => {
		const last = index === lastIndex;
		const legacy = segment === legacyTodo;
		const old = previous?.blocks[index];
		const block =
			old?.segment === segment && old.last === last && old.legacy === legacy
				? old
				: { segment, last, legacy, rows: rowsOf(segment, last, legacy) };
		for (const row of block.rows) {
			if (row.kind === "user") {
				const mark = prior[count];
				if (turns || mark?.item !== row.item || mark.index !== rows.length) {
					turns ??= prior.slice(0, count);
					turns.push({ index: rows.length, key: row.key, item: row.item });
				}
				count++;
			}
			rows.push(row);
		}
		return block;
	});
	if (live) rows.push({ kind: "status", key: "status", ...live });
	return { blocks, rows, turns: turns ?? (count === prior.length ? prior : prior.slice(0, count)) };
}

/** Resolves the single live status line from session state and send state. */
export function liveStatus(
	state: {
		status: string;
		compacting: boolean;
		retry?: { attempt: number; maxAttempts: number; errorMessage: string };
		workingMessage?: string;
	},
	sending: boolean,
): LiveStatus | undefined {
	if (state.retry) return { type: "retry", ...state.retry };
	if (state.compacting) return { type: "compacting" };
	if (state.status === "running" || sending) return { type: "working", message: state.workingMessage };
	return undefined;
}
