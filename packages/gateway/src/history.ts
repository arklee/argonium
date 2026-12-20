import type {
	HistoryCursor,
	HistoryPage,
	SessionEventEnvelope,
	SessionState,
	ToolCallState,
	TranscriptItem,
} from "@argonium/shared";
import type { Context } from "@earendil-works/chord/context";
import {
	type Conversation,
	ConversationTranscript,
	type ConversationView,
	type TranscriptView,
} from "@earendil-works/pi-durable";
import { type DurableEntry, isUserEntry } from "./project.ts";

export const TURNS = 80;
export const HISTORY_WINDOW = { min: TURNS * 2, max: TURNS * 4 };

/** Scan backwards on the current branch without starting another conversation watch. */
export async function* reverseEntries(conversation: Conversation, context: Context, maxEntryId?: number) {
	const query = maxEntryId === undefined ? {} : { maxEntryId: maxEntryId as NonNullable<ConversationView["before"]> };
	let next: Parameters<Conversation["entries"]>[2];
	do {
		const page = await conversation.entries(query, HISTORY_WINDOW.min, next, context);
		yield page.items as unknown as readonly DurableEntry[];
		next = page.next;
	} while (next);
}

/** Keep Pi's moving window contiguous even across a splice. Only fetch older entries on
 * first mount if the summary is untrusted or the window starts inside a very long turn. */
export class HistoryWindow {
	private readonly transcript: ConversationTranscript;
	private last?: TranscriptView["items"];
	private rows: DurableEntry[] = [];
	private start = 0;
	private cursor?: HistoryCursor;

	constructor(
		conversation: Conversation,
		private readonly context: Context,
	) {
		this.transcript = new ConversationTranscript(
			(query, limit, ctx) => conversation.entries(query, limit, undefined, ctx),
			{ pageSize: HISTORY_WINDOW.min },
		);
	}

	async update(view: ConversationView, summary?: { count: number; head?: string }) {
		let value = this.transcript.merge(view);
		if (this.last === undefined) {
			const trusted = summary && summary.head === String(view.entries.at(-1)?.id);
			if (trusted && value.items[0]?.kind === "earlier") {
				let users = 0;
				for (let i = value.items.length - 1; i > 0; i--) {
					const item = value.items[i]!;
					if (item.kind !== "entry" || !isUserEntry(item.entry as unknown as DurableEntry)) continue;
					this.start = i;
					if (++users === TURNS) break;
				}
				const first = value.items[this.start];
				if (first?.kind === "entry" && users && summary.count > users)
					this.cursor = { remaining: summary.count - users, before: `u${first.entry.id}` };
			}
			if (!this.cursor) {
				this.start = 0;
				while (value.items[0]?.kind === "earlier") value = await this.transcript.loadEarlier(this.context);
			}
		}
		if (this.last !== value.items) {
			while (true) {
				const gap = value.items.find((item) => item.kind === "gap");
				if (!gap) break;
				value = await this.transcript.fillGap(gap, this.context);
			}
			this.rows = [];
			for (let i = this.start; i < value.items.length; i++) {
				const item = value.items[i]!;
				if (item.kind === "entry") this.rows.push(item.entry as unknown as DurableEntry);
			}
			this.last = value.items;
		}
		return { entries: this.rows, history: this.cursor };
	}
}

/** Read exclusively *before* a verified user entry on this conversation's fork-aware path.
 * Never assume that adjacent entries have adjacent numeric ids. */
export async function olderEntries(conversation: Conversation, cursor: HistoryCursor, context: Context, full = false) {
	const id = Number(cursor.before.slice(1));
	if (!Number.isSafeInteger(id) || cursor.before !== `u${id}` || id < 1) return;
	const entries: DurableEntry[] = [];
	let users = 0;
	let anchor = true;
	for await (const page of reverseEntries(conversation, context, id)) {
		for (const entry of page) {
			if (anchor) {
				if (entry.id !== id || !isUserEntry(entry)) return;
				anchor = false;
				continue;
			}
			entries.push(entry);
			if (!isUserEntry(entry)) continue;
			if (++users > cursor.remaining) return;
			if (users === TURNS && !full && cursor.remaining > users)
				return { entries: entries.reverse(), history: { before: `u${entry.id}`, remaining: cursor.remaining - users } };
		}
	}
	if (users === cursor.remaining) return { entries: entries.reverse(), history: undefined };
}

/** Only the selected turns' tool calls (including nested calls) belong on the wire.
 * Large results shrink a page, but one turn is always delivered intact. */
export function historyPage(state: HistoryPage, end = state.items.length): HistoryPage {
	const { items, tools } = state;
	let start = 0;
	let users = 0;
	let size = 0;
	const selected = new Set<string>();
	for (let i = end - 1; i >= 0; i--) {
		const item = items[i]!;
		if (item.kind === "user") {
			start = i;
			size += item.text.length;
			if (++users >= TURNS || size >= 512 * 1024) break;
		} else if (item.kind === "assistant") {
			for (const block of item.blocks) {
				if (block.type === "toolCall") {
					selected.add(block.toolCallId);
					size += tools[block.toolCallId]?.output?.length ?? 0;
				} else if ("text" in block) size += block.text.length;
			}
		}
	}
	const remaining = (state.history?.remaining ?? 0) + countUsers(items, start);
	if (!remaining) start = 0;
	if (start === 0 && end === items.length) return { items, tools, history: state.history };
	const subset: Record<string, ToolCallState> = Object.create(null);
	for (const tool of Object.values(tools)) {
		let root = tool;
		for (let i = 0; root.parentToolCallId && i < 64; i++) {
			const parent = tools[root.parentToolCallId];
			if (!parent) break;
			root = parent;
		}
		if (
			selected.has(root.toolCallId) ||
			(end === items.length &&
				(tool.status === "running" || tool.status === "pending" || tool.process?.status === "running"))
		)
			subset[tool.toolCallId] = tool;
	}
	return {
		items: items.slice(start, end),
		tools: subset,
		history: remaining ? { before: items[start]!.id, remaining } : undefined,
	};
}

export function countUsers(items: TranscriptItem[], end: number) {
	let n = 0;
	for (let i = 0; i < end; i++) if (items[i]?.kind === "user") n++;
	return n;
}

export function recentState(state: SessionState): SessionState {
	return { ...state, ...historyPage(state) };
}

/** Live frames for opt-in mirrors only. Keep ordinary replay and old clients self-contained.
 * Final results often repeat the entire partial output, sometimes with a changed trailer. */
export function pagedEnvelope(envelope: SessionEventEnvelope, previous: SessionState): SessionEventEnvelope {
	const { event } = envelope;
	if (event.type === "reset") return { ...envelope, event: { type: "reset", state: recentState(event.state) } };
	if (event.type !== "tool_ended" && event.type !== "tool_updated" && event.type !== "exec_process") return envelope;
	const tool = previous.tools[event.toolCallId];
	const base = event.type === "exec_process" ? tool?.process : tool;
	if (!base?.output || base.status !== "running") return envelope;
	if (event.type === "exec_process" && event.process.id !== tool?.process?.id) return envelope;
	const prior = base.output;
	const output = event.type === "exec_process" ? event.process.output : event.output;
	const limit = Math.min(prior.length, output.length);
	if (limit < 4096) return envelope;
	let head = output.startsWith(prior) || prior.startsWith(output) ? limit : 0;
	while (head < limit && prior.charCodeAt(head) === output.charCodeAt(head)) head++;
	let tail = 0;
	while (
		tail < limit - head &&
		prior.charCodeAt(prior.length - tail - 1) === output.charCodeAt(output.length - tail - 1)
	)
		tail++;
	if (head + tail < 4096) return envelope;
	const middle = output.slice(head, output.length - tail);
	return {
		...envelope,
		reuse: { length: prior.length, head, tail },
		event:
			event.type === "exec_process"
				? { ...event, process: { ...event.process, output: middle } }
				: { ...event, output: middle },
	};
}
