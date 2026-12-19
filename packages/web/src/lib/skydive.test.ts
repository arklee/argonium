import type { AgentClient } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { runSkydive, type ScreenSession } from "./skydive";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function fixture() {
	vi.useFakeTimers();
	const send = vi.fn((_text: string) => {});
	const dc = { send, onopen: () => {}, onmessage: (_event: { data: unknown }) => {} };
	const receive = (event: unknown) => dc.onmessage({ data: JSON.stringify(event) });
	const confirm = () => receive({ type: "session.created", session: { id: "rtc_test" } });
	const close = vi.fn();
	const progress = vi.fn();
	const createDataChannel = vi.fn(() => dc);
	const track = Object.assign(new EventTarget(), { stop: vi.fn(), readyState: "live" });
	const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
	const capture = vi.fn(async () => stream);
	const mic = vi.fn();
	const replaceTrack = vi.fn();
	const screen = { ready: vi.fn<(_: ScreenSession) => void>(), accepted: vi.fn(), label: vi.fn(), skipped: vi.fn() };
	vi.stubGlobal("window", new EventTarget());
	vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: capture, getUserMedia: mic } });
	vi.stubGlobal(
		"RTCPeerConnection",
		class {
			close = close;
			createDataChannel = createDataChannel;
			addTransceiver(kind: string) {
				return kind === "video" ? { sender: { replaceTrack } } : {};
			}
			createOffer() {}
			setLocalDescription() {}
			localDescription = { sdp: "v=0\r\na=rtpmap:111 opus/48000/2\r\na=rtpmap:96 H264/90000\r\n" };
			setRemoteDescription() {
				dc.onopen();
			}
		},
	);
	const request = vi.fn(async () => ({ sdp: "answer", sessionId: "rtc_test" }));
	const c = new AbortController();
	let disconnect = () => {};
	const client = {
		request,
		connection: { status: "connected" },
		onConnectionChange: (listener: () => void) => {
			disconnect = listener;
			return () => {};
		},
	};
	const start = (share = false) =>
		runSkydive(client as unknown as AgentClient, "codex", c.signal, progress, share ? screen : undefined);
	return {
		start,
		dc,
		request,
		close,
		capture,
		progress,
		createDataChannel,
		c,
		send,
		receive,
		confirm,
		track,
		stream,
		mic,
		replaceTrack,
		screen,
		disconnect: () => disconnect(),
	};
}

it("does not report success on HTTP answer or channel open alone and never opens any devices", async () => {
	const f = fixture();
	const result = f.start();
	await vi.advanceTimersByTimeAsync(0);
	expect(f.createDataChannel).toHaveBeenCalledWith("", { negotiated: true, id: 0 });
	expect(f.progress).toHaveBeenLastCalledWith("waiting");
	f.dc.onmessage({ data: '{"type":"computer.commands"}' });
	await vi.advanceTimersByTimeAsync(100);
	expect(f.close).not.toHaveBeenCalled();
	const data = new TextEncoder().encode('{"type":"session.created","session":{"id":"rtc_test"}}');
	f.dc.onmessage({ data: data.buffer });
	expect(await result).toBe("success");
	expect(f.capture).not.toHaveBeenCalled();
	expect(f.mic).not.toHaveBeenCalled();
	expect(f.replaceTrack).not.toHaveBeenCalled();
	expect(f.send).not.toHaveBeenCalled();
	expect(f.close).toHaveBeenCalledOnce();
});

it.each([
	['{"type":"session.created","session":{"id":"wrong"}}', "protocol"],
	['{"type":"error","error":{"code":"forbidden"}}', "denied"],
	["invalid", "protocol"],
])("rejects unexpected handshake %s", async (data, status) => {
	const f = fixture();
	const result = f.start();
	await vi.advanceTimersByTimeAsync(0);
	f.dc.onmessage({ data });
	expect(await result).toBe(status);
	expect(f.close).toHaveBeenCalledOnce();
});

it("closes stalled connections and does not retry", async () => {
	const f = fixture();
	const result = f.start();
	await vi.advanceTimersByTimeAsync(25000);
	expect(await result).toBe("timeout");
	expect(f.request).toHaveBeenCalledOnce();
	expect(f.close).toHaveBeenCalledOnce();
});

it("does not signal after cancellation", async () => {
	const f = fixture();
	const result = f.start();
	f.c.abort();
	await result;
	expect(f.close).toHaveBeenCalledOnce();
	expect(f.request).not.toHaveBeenCalled();
});

it("does not request a session when the display picker is cancelled", async () => {
	const f = fixture();
	f.capture.mockRejectedValueOnce(new DOMException("cancel", "NotAllowedError"));
	expect(await f.start(true)).toBe("captureFailed");
	expect(f.request).not.toHaveBeenCalled();
	expect(f.close).toHaveBeenCalledOnce();
});

it("releases a late display selection after the panel closes", async () => {
	const f = fixture();
	let grant!: (stream: typeof f.stream) => void;
	f.capture.mockImplementationOnce(() => new Promise((resolve) => (grant = resolve)));
	const result = f.start(true);
	f.c.abort();
	await result;
	grant(f.stream);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(f.request).not.toHaveBeenCalled();
});

it("never attaches a display to an unconfirmed or mismatched session", async () => {
	const f = fixture();
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.receive({ type: "session.created", session: { id: "other" } });
	expect(await result).toBe("protocol");
	f.confirm();
	expect(f.replaceTrack).not.toHaveBeenCalled();
	expect(f.track.stop).toHaveBeenCalledOnce();
});

it("only attaches video after confirmation, sends typed questions and skips desktop commands", async () => {
	const f = fixture();
	const result = f.start(true);
	expect(f.capture).toHaveBeenCalledWith(expect.objectContaining({ audio: false }));
	await vi.advanceTimersByTimeAsync(0);
	expect(f.request).toHaveBeenCalledWith(
		"skydive.offer",
		expect.objectContaining({ readOnly: true }),
		expect.anything(),
	);
	expect(f.replaceTrack).not.toHaveBeenCalled();
	expect(f.screen.ready).not.toHaveBeenCalled();
	f.confirm();
	await vi.advanceTimersByTimeAsync(0);
	expect(f.replaceTrack).toHaveBeenCalledWith(f.track);
	expect(f.mic).not.toHaveBeenCalled();
	expect(f.progress).toHaveBeenLastCalledWith("sharing");
	const session = f.screen.ready.mock.calls[0]![0];
	expect(session.ask(" ")).toBe(false);
	expect(session.ask("字".repeat(3000))).toBe(false);
	expect(session.ask("  Where is Save?  ")).toBe(true);
	const question = JSON.parse(f.send.mock.calls[0]![0]);
	expect(question).toEqual({
		type: "input.text.append",
		source: "typed",
		event_id: expect.any(String),
		submission_id: expect.any(String),
		text: "Where is Save?",
	});
	f.receive({ type: "input.accepted", client_event_id: "wrong" });
	expect(f.screen.accepted).not.toHaveBeenCalled();
	f.receive({ type: "input.accepted", client_event_id: question.event_id });
	expect(f.screen.accepted).toHaveBeenCalledOnce();
	f.receive({
		type: "computer.commands",
		updates: [
			{ op: "delta", append: "preview" },
			{ op: "ready", command_id: "a", command: { type: "computer.label", text: "Top right" } },
			{ op: "ready", command_id: "b", command: { type: "computer.click" } },
			{ op: "ready", command_id: "c", command: { type: "computer.text", text: "never type this" } },
		],
	});
	expect(f.screen.label.mock.calls).toEqual([["Top right"]]);
	expect(f.screen.skipped).toHaveBeenCalled();
	expect(JSON.parse(f.send.mock.calls[1]![0])).toMatchObject({
		type: "computer.command.results",
		results: [
			{ command_id: "a", status: "succeeded" },
			{ command_id: "b", status: "skipped" },
			{ command_id: "c", status: "skipped" },
		],
	});
	f.receive({
		type: "computer.commands",
		updates: [{ op: "ready", command_id: "d", command: { type: "computer.confirm" } }],
	});
	expect(await result).toBe("blocked");
	expect(session.ask("again")).toBe(false);
	expect(f.send).toHaveBeenCalledTimes(2);
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(f.close).toHaveBeenCalledOnce();
});

it.each(["ended", "hide", "abort", "disconnect", "expiry", "server"])("stops capture on %s", async (reason) => {
	const f = fixture();
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.confirm();
	await vi.advanceTimersByTimeAsync(25001);
	expect(f.close).not.toHaveBeenCalled();
	if (reason === "ended") f.track.dispatchEvent(new Event("ended"));
	if (reason === "hide") window.dispatchEvent(new Event("argon-window-prepare-hide"));
	if (reason === "abort") f.c.abort();
	if (reason === "disconnect") f.disconnect();
	if (reason === "expiry") await vi.advanceTimersByTimeAsync(300000);
	if (reason === "server") f.receive({ type: "session.closed" });
	expect(await result).toBe(reason === "expiry" ? "expired" : reason === "disconnect" ? "network" : "stopped");
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(f.close).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});
