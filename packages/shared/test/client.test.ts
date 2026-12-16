import { afterEach, expect, it, vi } from "vitest";
import { WebSocketAgentClient } from "../src/client.ts";
import { MIN_PROTOCOL_VERSION } from "../src/protocol.ts";

class FakeSocket {
	static latest: FakeSocket;
	onopen?: () => void;
	onmessage?: (event: { data: string }) => void;
	onclose?: (event: { code: number; reason: string }) => void;
	onerror?: () => void;
	sent: Array<{ kind: string; nonce?: string; minProtocolVersion?: number }> = [];
	close = vi.fn((code = 1000, reason = "") => this.onclose?.({ code, reason }));
	constructor() {
		FakeSocket.latest = this;
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	receive(frame: unknown) {
		this.onmessage?.({ data: JSON.stringify(frame) });
	}
}
let client: WebSocketAgentClient;
function connect(capabilities?: string[]) {
	vi.useFakeTimers();
	client = new WebSocketAgentClient({
		url: "ws://test",
		token: "test",
		clientName: "test",
		WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
	});
	const socket = FakeSocket.latest;
	socket.onopen?.();
	expect(socket.sent[0]?.minProtocolVersion).toBe(MIN_PROTOCOL_VERSION);
	socket.receive({ kind: "welcome", environment: {}, capabilities, instanceId: "instance" });
	return socket;
}
afterEach(() => {
	client?.close();
	vi.useRealTimers();
});
it("only pings with heartbeat capability and defaults capabilities to empty", () => {
	const socket = connect();
	expect(client.hasCapability("heartbeat")).toBe(false);
	expect(client.connection).toMatchObject({ capabilities: [], instanceId: "instance" });
	vi.advanceTimersByTime(30_000);
	expect(socket.sent.map((f) => f.kind)).toEqual(["hello"]);
});
it("sends fresh nonces, times out with 4000, and reconnects", () => {
	const socket = connect(["heartbeat"]);
	expect(client.hasCapability("heartbeat")).toBe(true);
	vi.advanceTimersByTime(20_000);
	expect(socket.sent.filter((f) => f.kind === "ping").map((f) => f.nonce)).toEqual(["1", "2", "3"]);
	expect(socket.close).toHaveBeenCalledWith(4000, "heartbeat timeout");
	expect(client.hasCapability("heartbeat")).toBe(false);
	vi.advanceTimersByTime(250);
	expect(FakeSocket.latest).not.toBe(socket);
});
it("does not time out after a delayed tick", () => {
	const socket = connect(["heartbeat"]);
	vi.setSystemTime(Date.now() + 60_000);
	vi.advanceTimersByTime(5000);
	expect(socket.close).not.toHaveBeenCalled();
	expect(socket.sent.at(-1)?.kind).toBe("ping");
});
it.each([{ kind: "pong", nonce: "x" }, { kind: "future_frame" }])("any frame resets liveness: %j", (frame) => {
	const socket = connect(["heartbeat"]);
	vi.advanceTimersByTime(15_000);
	socket.receive(frame);
	vi.advanceTimersByTime(15_000);
	expect(socket.close).not.toHaveBeenCalled();
	vi.advanceTimersByTime(5000);
	expect(socket.close).toHaveBeenCalledWith(4000, "heartbeat timeout");
});

it("delivers terminal frames independently and unsubscribes listeners", () => {
	const socket = connect(["terminal"]);
	const terminal = vi.fn();
	const global = vi.fn();
	const session = vi.fn();
	const unsubscribe = client.onTerminalEvent(terminal);
	client.onGlobalEvent(global);
	client.onSessionEvent(session);
	const event = { type: "output", terminalId: "t1", data: "😀", seq: 2 };
	socket.receive({ kind: "terminal_event", event });
	expect(terminal).toHaveBeenCalledWith(event);
	expect(global).not.toHaveBeenCalled();
	expect(session).not.toHaveBeenCalled();
	unsubscribe();
	socket.receive({ kind: "terminal_event", event });
	expect(terminal).toHaveBeenCalledTimes(1);
});

it("keeps increasing backoff across short-lived welcomes, resets once stable, and supports reconnectNow", () => {
	const first = connect(["heartbeat"]);
	// Drop within 1s (< 5s stability window): backoff advances instead of flapping at 250ms forever.
	vi.advanceTimersByTime(1000);
	first.onclose?.({ code: 4002, reason: "remote ended" });
	expect(client.connection).toMatchObject({ status: "disconnected", retryInMs: 250 });

	vi.advanceTimersByTime(250);
	const second = FakeSocket.latest;
	expect(second).not.toBe(first);
	second.onopen?.();
	second.receive({ kind: "welcome", environment: {}, capabilities: ["heartbeat"], instanceId: "instance" });
	vi.advanceTimersByTime(500);
	second.onclose?.({ code: 4002, reason: "remote ended" });
	expect(client.connection).toMatchObject({ status: "disconnected", retryInMs: 500 });

	// Manual reconnectNow skips the remaining backoff timer immediately.
	client.reconnectNow();
	const third = FakeSocket.latest;
	expect(third).not.toBe(second);
	third.onopen?.();
	third.receive({ kind: "welcome", environment: {}, capabilities: ["heartbeat"], instanceId: "instance" });

	// Staying connected for >= 5s resets backoff back to 250ms.
	vi.advanceTimersByTime(5500);
	third.onclose?.({ code: 4002, reason: "remote ended" });
	expect(client.connection).toMatchObject({ status: "disconnected", retryInMs: 250 });
});
