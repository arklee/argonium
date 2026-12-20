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
	blocks: { segment: Segment; last: boolean; legacy: boolean; moved: boolean; fold?: string; rows: Row[] }[];
	rows: Row[];
	turns: TurnMark[];
}

/** Only animate appends, not virtual remounts, branch replacements or confirmation of an optimistic send. */
export function isAppendedRow(rows: readonly Row[], index: number, previous?: readonly Row[]): boolean {
	const row = rows[index];
	if (!row || row.kind === "status" || row.kind === "footer" || row.kind === "todo" || row.kind === "summary")
		return false;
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
function rowsOf(segment: Segment, last: boolean, legacy: boolean, moved: boolean, fold?: string): Row[] {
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
	const tasks = !moved && (!!turn.todo?.snapshot.items.length || legacy);
	if (turn.status !== "running" && fold !== undefined) {
		// Keep final replies from every stretch, partial answers, actionable calls and notices
		// in their original order. Never bury an intermediate message in a text-only reply.
		const hasWork = tasks || rows.some((r) => r.kind === "group");
		const details = rows.filter((row) =>
			row.kind === "group"
				? !row.group.attention
				: hasWork && row.kind === "reply" && !row.reply.trailing && !row.reply.final && !row.reply.streaming,
		);
		const work = details.length > 0;
		if (work || tasks) {
			const workOpen = fold.includes("w");
			const tasksOpen = fold.includes("t");
			const hidden = new Set(workOpen ? [] : details);
			const summary: Row = {
				kind: "summary",
				key: `summary-${turn.id}`,
				turn,
				work,
				tasks,
				workOpen,
				tasksOpen,
				hiddenKeys: Array.from(hidden, (row) => row.key),
			};
			const result: Row[] = [summary];
			if (tasks && tasksOpen) result.push({ kind: "todo", key: `todo-${turn.id}`, turn });
			result.push(...rows.filter((row) => !hidden.has(row)));
			result.push({ kind: "footer", key: `footer-${turn.id}`, turn, last, summarized: true });
			return result;
		}
	}
	if (tasks) {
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

/** The unfiltered projection remains useful for indexing tool jumps and read-only embedded transcripts. */
export function projectRows(
	segments: readonly Segment[],
	previous?: RowProjection,
	live?: { status: LiveStatus; startedAt?: number },
	legacyTodo?: Segment,
	open?: ReadonlySet<string>,
): RowProjection {
	const lastIndex = segments.findLastIndex((segment) => segment.type === "turn");
	const rows: Row[] = [];
	// Build the index while projecting rows. A streaming tail normally leaves the entire index unchanged.
	const prior = previous?.turns ?? [];
	let turns: TurnMark[] | undefined;
	let count = 0;
	// A delivered steer owns the previous call only once its response has a place to
	// render. Keep the original accessible if stopped before the first token.
	const carried = new Map<string, number>();
	for (const [index, segment] of segments.entries()) {
		if (segment.type === "turn" && segment.turn.user?.todoCarry) carried.set(segment.turn.user.todoCarry.callId, index);
	}
	const blocks = segments.map((segment, index) => {
		const last = index === lastIndex;
		const legacy = segment === legacyTodo;
		const turn = segment.type === "turn" ? segment.turn : undefined;
		const moved = !!turn?.todo && (carried.get(turn.todo.callId) ?? -1) > index;
		const fold =
			turn && open && turn.status !== "running"
				? `${open.has(`work:${turn.id}`) ? "w" : ""}${open.has(`tasks:${turn.id}`) ? "t" : ""}`
				: undefined;
		const old = previous?.blocks[index];
		const block =
			old?.segment === segment && old.last === last && old.legacy === legacy && old.moved === moved && old.fold === fold
				? old
				: { segment, last, legacy, moved, fold, rows: rowsOf(segment, last, legacy, moved, fold) };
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
