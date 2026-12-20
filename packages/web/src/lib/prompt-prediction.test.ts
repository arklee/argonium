import { type AgentClient, createEmptySessionState, predictionReply } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { requestPrediction, savedPrediction } from "./prompt-prediction";

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

function stubStorage() {
	const data = new Map<string, string>();
	vi.stubGlobal("localStorage", {
		getItem: (key: string) => data.get(key) ?? null,
		setItem: (key: string, value: string) => data.set(key, value),
		removeItem: (key: string) => data.delete(key),
	});
	return data;
}

it("restores only the matching reply after switching sessions and forgets an explicit dismissal", () => {
	stubStorage();
	const first = savedPrediction("account", "a", "reply-1");
	first.write("看看测试？");
	savedPrediction("account", "b", "reply-1").write("看看文档？");
	expect(savedPrediction("other-account", "a", "reply-1").read()).toBeUndefined();
	expect(savedPrediction("account", "a", "reply-2").read()).toBeUndefined();
	expect(savedPrediction("account", "a", "reply-1").read()).toBe("看看测试？");
	first.write();
	expect(savedPrediction("account", "a", "reply-1").read()).toBeUndefined();
	expect(savedPrediction("account", "b", "reply-1").read()).toBe("看看文档？");
});

it("keeps only the latest suggestion per session and bounds the local history", () => {
	stubStorage();
	const first = savedPrediction("account", "a", "old");
	const next = savedPrediction("account", "a", "new");
	first.write("Old");
	next.write("New");
	expect(first.read()).toBeUndefined();
	first.write(); // An older window must not dismiss the new reply.
	expect(next.read()).toBe("New");
	for (let i = 0; i < 50; i++) savedPrediction("account", String(i), "id").write("Hint");
	expect(next.read()).toBeUndefined();
	expect(savedPrediction("account", "0", "id").read()).toBe("Hint");
});

it("ignores malformed or unavailable local storage", () => {
	const data = stubStorage();
	const slot = savedPrediction("account", "s", "id");
	data.set("account.hints", "bad JSON");
	expect(slot.read()).toBeUndefined();
	slot.write("Hint");
	expect(slot.read()).toBe("Hint");
	vi.stubGlobal("localStorage", undefined);
	expect(slot.read()).toBeUndefined();
	expect(() => slot.write("Hint")).not.toThrow();
});

it("only considers the successful final reply of an idle, writable conversation", () => {
	const state = createEmptySessionState({ sessionId: "s", cwd: "/repo" });
	state.lastRunOutcome = "completed";
	state.items.push({
		kind: "assistant",
		id: "answer",
		timestamp: 3,
		streaming: false,
		stopReason: "stop",
		blocks: [{ type: "text", text: "Done." }],
	});
	expect(predictionReply(state)?.id).toBe("answer");
	expect(predictionReply({ ...state, status: "running" })).toBeUndefined();
	expect(predictionReply({ ...state, readOnly: true })).toBeUndefined();
	expect(predictionReply({ ...state, lastRunOutcome: "error" })).toBeUndefined();
	expect(predictionReply({ ...state, planMode: { active: true, planPath: "plan" } })).toBeUndefined();
	expect(predictionReply({ ...state, queue: { steering: [], followUp: ["test"] } })).toBeUndefined();
});

it("waits briefly for visibility without sampling in the background or retrying", async () => {
	vi.useFakeTimers();
	const page = Object.assign(new EventTarget(), { hidden: true });
	vi.stubGlobal("document", page);
	const request = vi.fn().mockResolvedValue({ reason: "none" });
	const client = { request, hasCapability: () => true } as unknown as AgentClient;
	const report = vi.fn();
	const show = vi.fn();
	const cancel = requestPrediction(client, "s", "a", show, report);
	await vi.advanceTimersByTimeAsync(500);
	expect(report).not.toHaveBeenCalled();
	expect(request).not.toHaveBeenCalled();
	page.hidden = false;
	page.dispatchEvent(new Event("visibilitychange"));
	page.dispatchEvent(new Event("visibilitychange"));
	await vi.advanceTimersByTimeAsync(0);
	expect(report).toHaveBeenLastCalledWith("none");
	expect(request).toHaveBeenCalledTimes(1);
	expect(show).not.toHaveBeenCalled();
	cancel();
	page.hidden = true;
	requestPrediction(client, "s", "b", show, report);
	await vi.advanceTimersByTimeAsync(11_000);
	expect(report).toHaveBeenLastCalledWith("hidden");
	page.hidden = false;
	page.dispatchEvent(new Event("visibilitychange"));
	expect(request).toHaveBeenCalledTimes(1);
});

it("skips a draft started during debounce and cancels an in-flight sample without showing late results", async () => {
	vi.useFakeTimers();
	let finish!: (value: { text: string }) => void;
	const result = new Promise<{ text: string }>((resolve) => {
		finish = resolve;
	});
	const request = vi.fn().mockReturnValueOnce(result).mockResolvedValue({});
	const client = { request, hasCapability: () => true } as unknown as AgentClient;
	const show = vi.fn();
	requestPrediction(client, "s", "a", show)();
	await vi.advanceTimersByTimeAsync(500);
	expect(request).not.toHaveBeenCalled();
	const cancel = requestPrediction(client, "s", "b", show);
	await vi.advanceTimersByTimeAsync(500);
	expect(request).toHaveBeenCalledWith("sessions.predictPrompt", { sessionId: "s", replyId: "b" });
	cancel();
	expect(request).toHaveBeenCalledWith("sessions.cancelPrediction", { sessionId: "s", replyId: "b" });
	finish({ text: "Run the tests" });
	await result;
	expect(show).not.toHaveBeenCalled();
});
