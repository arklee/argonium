import { type AgentClient, createEmptySessionState, type GlobalEvent } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { Remote } from "../src/remote";

it("keeps an unloaded conversation read-only after a failed resume and retries on the next resume", async () => {
	const state = createEmptySessionState({ sessionId: "s", sessionPath: "argonium:s", cwd: "/test" });
	const snapshot = { state, seq: 0 };
	const reopen = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(snapshot);
	const listeners = new Set<(event: GlobalEvent) => void>();
	const subscribe = () => () => {};
	const phone = new Remote({
		connection: { status: "connected" },
		hasCapability: () => false,
		onSessionEvent: subscribe,
		onConnectionChange: subscribe,
		onGlobalEvent(listener: (event: GlobalEvent) => void) {
			listeners.add(listener);
			return () => listeners.delete(listener);
		},
		async request(method: string) {
			if (method === "sessions.create") return snapshot;
			if (method === "sessions.open") return reopen();
			return { projects: [{ cwd: state.cwd }], sessions: [], models: [] };
		},
		close: vi.fn(),
	} as unknown as AgentClient);
	try {
		await phone.refresh();
		const id = await phone.create({ cwd: state.cwd });
		expect(phone.ready(id)).toBe(true);
		for (const listener of listeners) listener({ type: "session_unloaded", sessionId: id });
		phone.resume();
		await vi.waitFor(() => expect(phone.connectionHint).toContain("重试"));
		expect(phone.ready(id)).toBe(false);
		phone.resume();
		await vi.waitFor(() => expect(phone.ready(id)).toBe(true));
		expect(phone.connectionHint).toBe("");
		expect(reopen).toHaveBeenCalledTimes(2);
	} finally {
		phone.dispose();
	}
});
