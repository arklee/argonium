import type { ConversationSnapshot, ConversationSource } from "@argonium/gui-sdk";
import { expect, it, vi } from "vitest";
import { conversationProjector, watchConversation } from "./conversation";

const user = { role: "user", text: "Question", id: "sending", timestamp: 1 } as const;
const reply = { role: "assistant", text: "Reply", id: "r", timestamp: 2 } as const;
const snapshot = { messages: [user, reply] };

it("projects only displayable text, never foreign ids, tool calls, attachments, approvals or native actions", () => {
	const view = conversationProjector()({
		messages: [
			{ ...user, imageCount: 4 },
			{ ...reply, blocks: [{ type: "toolCall", name: "read" }], streaming: true },
			{ role: "notice", id: "n", timestamp: 3, text: "Notice", subagent: {}, lines: ["spoof"] },
		],
		pendingInteractions: [{}],
	} as unknown as ConversationSnapshot);
	expect(view).toEqual({
		running: false,
		items: [
			{ id: "external:sending", kind: "user", timestamp: 1, text: "Question", imageCount: 0 },
			{ id: "external:r", kind: "assistant", timestamp: 2, streaming: true, blocks: [{ type: "text", text: "Reply" }] },
			{ id: "external:n", kind: "notice", variant: "info", timestamp: 3, title: "Notice" },
		],
	});
});

it("reuses only immutable rows in one subscription and rejects malformed snapshots", () => {
	const project = conversationProjector();
	const initial = project(snapshot);
	const streamed = project({ messages: [user, { ...reply, text: "Reply 2", streaming: true }], running: true });
	expect(streamed.running).toBe(true);
	expect(streamed.items[0]).toBe(initial.items[0]);
	expect(streamed.items[1]).not.toBe(initial.items[1]);
	expect(conversationProjector()(snapshot).items[0]).not.toBe(initial.items[0]);
	for (const bad of [
		{ messages: [user, user] },
		{ messages: [null] },
		{ messages: [{ ...reply, timestamp: Infinity }] },
		{ messages: [{ ...reply, role: "system" }] },
		{ messages: [{ ...reply, text: {} }] },
		{ messages: [user], running: "false" },
	])
		expect(() => project(bad as ConversationSnapshot)).toThrow("invalid");
});

it("subscribes before reading, recovers after an invalid push and closes even a retained listener on withdrawal", () => {
	const gate = new AbortController();
	const dispose = vi.fn();
	let notify = () => {};
	const read = vi.fn(() => snapshot);
	const listener = vi.fn();
	const stop = watchConversation(
		{
			subscribe(fn) {
				notify = fn;
				expect(read).not.toHaveBeenCalled();
				return dispose;
			},
			getSnapshot: read,
		},
		gate.signal,
		listener,
	);
	expect(listener.mock.lastCall?.[0]?.items).toHaveLength(2);
	read.mockImplementationOnce(() => {
		throw Error();
	});
	notify();
	expect(listener).toHaveBeenLastCalledWith(undefined);
	notify();
	expect(listener.mock.lastCall?.[0]?.items).toHaveLength(2);
	gate.abort();
	stop();
	notify();
	expect(dispose).toHaveBeenCalledOnce();
	expect(read).toHaveBeenCalledTimes(3);
	expect(listener).toHaveBeenCalledTimes(3);
});

it("isolates subscription failures and handles cancellation during subscribe", () => {
	const gate = new AbortController();
	const listener = vi.fn();
	const read = vi.fn(() => snapshot);
	for (const subscribe of [
		() => {
			throw Error();
		},
		() => null,
	]) {
		watchConversation({ getSnapshot: read, subscribe } as unknown as ConversationSource, gate.signal, listener);
		expect(listener).toHaveBeenLastCalledWith(undefined);
	}
	const dispose = vi.fn();
	const subscribe = vi.fn(() => {
		gate.abort();
		return dispose;
	});
	for (let i = 0; i < 2; i++) watchConversation({ getSnapshot: read, subscribe }, gate.signal, listener);
	expect(subscribe).toHaveBeenCalledOnce();
	expect(dispose).toHaveBeenCalledOnce();
	expect(read).not.toHaveBeenCalled();
});
