import type { VirtualizerHandle } from "virtua";
import type { Row } from "./types";

export interface ReadingPosition {
	key: string;
	historyKey?: string;
	offset: number;
}

/** A live row keeps its React key until the session is reloaded from persisted entries. */
function historyKey(row: Row): string | undefined {
	if (row.kind === "status" || row.kind === "pinned") return undefined;
	const block = row.kind === "reply" ? row.reply.key : row.kind === "group" ? row.group.key : undefined;
	const item =
		"item" in row
			? row.item
			: block
				? row.turn.items.find((part) => block.startsWith(`${part.id}:`))
				: row.turn.items[0];
	return item?.entryId ? row.key.replace(item.id, item.entryId) : undefined;
}

export function capturePosition(
	rows: readonly Row[],
	list: Pick<VirtualizerHandle, "scrollOffset" | "scrollSize" | "viewportSize" | "findItemIndex" | "getItemOffset">,
): ReadingPosition | undefined {
	const top = list.scrollOffset;
	if (list.scrollSize - list.viewportSize - top <= 1) return undefined;
	const index = list.findItemIndex(top);
	const row = rows[index];
	if (!row || row.kind === "status") return undefined;
	return { key: row.key, historyKey: historyKey(row), offset: top - list.getItemOffset(index) };
}

export function resolvePosition(rows: readonly Row[], position: ReadingPosition) {
	// Prefer the persisted id: a new runtime can reuse live-N for an unrelated message.
	let index = position.historyKey ? rows.findIndex((row) => row.key === position.historyKey) : -1;
	if (index < 0) {
		index = rows.findIndex(
			(row) => row.key === position.key && (!position.historyKey || historyKey(row) === position.historyKey),
		);
	}
	const row = rows[index];
	if (!row) return undefined;
	if ("folded" in row && row.folded) {
		// The turn may have settled while away. Don't reopen a closed process just to restore scroll.
		const header = rows.findIndex((candidate) => candidate.kind === "turnHeader" && candidate.turn === row.turn);
		return header < 0 ? undefined : { index: header, offset: 0 };
	}
	return { index, offset: position.offset };
}
