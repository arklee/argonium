import type { AgentClient, SessionEvent } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { handoff, type VoiceOptions } from "./live-voice";

function setup(allow = true, options: VoiceOptions = {}) {
	let publish!: (e: { sessionId: string; event: SessionEvent }) => void;
	const request = vi.fn(async () => ({ disposition: "started" }));
	const client = {
		request,
		onSessionEvent: (fn: typeof publish) => {
			publish = fn;
			return () => {};
		},
	} as unknown as AgentClient;
	const c = new AbortController(),
		reply = vi.fn();
	const task = handoff(client, "s", c.signal, allow, () => true, reply, vi.fn(), options);
	const emit = (event: unknown, sessionId = "s") => publish({ sessionId, event: event as SessionEvent });
	return { task, emit, c, reply, request };
}
it("routes one task to the active session and returns only its final text", async () => {
	const { task, emit, reply, request } = setup();
	task("id", "test");
	task("id", "test");
	expect(request).toHaveBeenCalledOnce();
	emit({ type: "item_added", item: { kind: "user", text: "[Voice] test" } });
	emit({
		type: "item_replaced",
		item: {
			kind: "assistant",
			blocks: [
				{ type: "thinking", text: "hidden" },
				{ type: "text", text: "answer" },
			],
		},
	});
	emit({ type: "item_added", item: { kind: "user", text: "other" } }, "other");
	emit({ type: "run_settled" });
	await Promise.resolve();
	expect(reply).toHaveBeenCalledWith("id", "answer");
});
it("does not submit while disabled or leak replies after hangup", async () => {
	const disabled = setup(false);
	disabled.task("id", "test");
	expect(disabled.request).not.toHaveBeenCalled();
	const { task, c, emit, reply } = setup();
	task("id", "test");
	c.abort();
	emit({ type: "item_added", item: { kind: "user", text: "[Voice] test" } });
	emit({ type: "run_settled" });
	await Promise.resolve();
	expect(reply).not.toHaveBeenCalled();
});

it("does not return another user's messages or submit a competing task", async () => {
	const { task, reply, request, emit } = setup();
	task("a", "test");
	task("b", "more");
	expect(request).toHaveBeenCalledOnce();
	expect(reply).toHaveBeenCalledWith("b", expect.stringContaining("busy"));
	emit({ type: "item_added", item: { kind: "user", text: "other" } });
	emit({ type: "item_added", item: { kind: "assistant", blocks: [{ type: "text", text: "private" }] } });
	emit({ type: "run_settled" });
	await Promise.resolve();
	expect(reply).toHaveBeenCalledWith("a", expect.stringContaining("Session changed"));
	expect(JSON.stringify(reply.mock.calls)).not.toContain("private");
});
it("asks before a task and a correction and keeps the final reply bound to the first request", async () => {
	let decide!: (value: boolean) => void;
	const { task, request, emit, reply } = setup(true, {
		canSteer: () => true,
		confirm: (_text, _steer, respond) => {
			decide = respond;
		},
	});
	task("a", "fix parser");
	expect(request).not.toHaveBeenCalled();
	decide(true);
	await Promise.resolve();
	emit({ type: "item_added", item: { kind: "user", text: "[Voice] fix parser" } });
	task("b", "only docs");
	expect(request).toHaveBeenCalledOnce();
	request.mockResolvedValueOnce({ disposition: "queued" });
	decide(true);
	await Promise.resolve();
	expect(request).toHaveBeenLastCalledWith(
		"sessions.prompt",
		expect.objectContaining({ sessionId: "s", text: "[Voice] only docs", streamingBehavior: "steer" }),
	);
	emit({ type: "item_added", item: { kind: "user", text: "[Voice] only docs" } });
	emit({ type: "item_replaced", item: { kind: "assistant", blocks: [{ type: "text", text: "updated docs" }] } });
	emit({ type: "run_settled" });
	expect(reply).toHaveBeenCalledWith("a", "updated docs");
	expect(reply).toHaveBeenCalledWith("b", expect.stringContaining("queued"));
});
it("declining or ending a call during review never submits", () => {
	let decide!: (value: boolean) => void;
	const { task, request, c, reply } = setup(true, {
		confirm: (_text, _steer, respond) => {
			decide = respond;
		},
	});
	task("a", "one");
	decide(false);
	expect(reply).toHaveBeenCalledWith("a", expect.stringContaining("declined"));
	task("b", "two");
	c.abort();
	decide(true);
	expect(request).not.toHaveBeenCalled();
});
