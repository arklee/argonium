import { type AgentClient, createEmptySessionState, predictionReply } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { requestPrediction } from "./prompt-prediction";

afterEach(() => {
	vi.useRealTimers();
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
