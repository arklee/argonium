import type { ConversationMessage, ConversationSnapshot, ConversationSource, Dispose } from "@argonium/gui-sdk";
import type { TranscriptItem } from "@argonium/shared";
import { GuiError } from "./lifecycle";

export interface ConversationView {
	items: TranscriptItem[];
	running: boolean;
}

/** Whitelist display fields. Never forward foreign blocks, paths, tool calls or native ids. */
function toItem(message: ConversationMessage): TranscriptItem {
	const { id, role, text, timestamp, streaming } = message;
	if (
		typeof id !== "string" ||
		!id ||
		typeof text !== "string" ||
		!Number.isFinite(timestamp) ||
		(streaming !== undefined && typeof streaming !== "boolean")
	)
		throw new GuiError("invalid");
	const key = `external:${id}`;
	switch (role) {
		case "user":
			return { kind: "user", id: key, text, imageCount: 0, timestamp };
		case "assistant":
			return { kind: "assistant", id: key, blocks: [{ type: "text", text }], streaming: streaming ?? false, timestamp };
		case "notice":
			return { kind: "notice", id: key, variant: "info", title: text, timestamp };
		default:
			throw new GuiError("invalid");
	}
}

/** Reuse unchanged rows during streaming without holding old snapshots or ids across source changes. */
export function conversationProjector() {
	const items = new WeakMap<ConversationMessage, TranscriptItem>();
	return ({ messages, running }: ConversationSnapshot): ConversationView => {
		if (!Array.isArray(messages) || (running !== undefined && typeof running !== "boolean"))
			throw new GuiError("invalid");
		const seen = new Set<string>();
		const rows: TranscriptItem[] = [];
		for (const message of messages) {
			if (!message || typeof message !== "object") throw new GuiError("invalid");
			const item = items.get(message) ?? toItem(message);
			if (seen.has(item.id)) throw new GuiError("invalid");
			seen.add(item.id);
			items.set(message, item);
			rows.push(item);
		}
		return { items: rows, running: running ?? false };
	};
}

/** Subscribe before reading. Ignore late callbacks even if a broken source retains the listener. */
export function watchConversation(
	source: ConversationSource,
	signal: AbortSignal,
	update: (view: ConversationView | undefined) => void,
): Dispose {
	if (signal.aborted) return () => {};
	const project = conversationProjector();
	let closed = false;
	let unsubscribe: Dispose | undefined;
	const stop = () => {
		if (closed) return;
		closed = true;
		signal.removeEventListener("abort", stop);
		try {
			unsubscribe?.();
		} catch {
			console.warn("[GUI] conversation cleanup failed");
		}
	};
	const read = () => {
		if (closed || signal.aborted) return;
		let next: ConversationView | undefined;
		try {
			next = project(source.getSnapshot());
		} catch {
			// A later valid notification can recover the view.
		}
		if (!closed && !signal.aborted) update(next);
	};
	try {
		const cleanup = source.subscribe(read);
		if (typeof cleanup !== "function") throw new GuiError("invalid");
		unsubscribe = cleanup;
		if (signal.aborted) stop();
		else {
			signal.addEventListener("abort", stop, { once: true });
			read();
		}
	} catch {
		stop();
		if (!signal.aborted) update(undefined);
	}
	return stop;
}
