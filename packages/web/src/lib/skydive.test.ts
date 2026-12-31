import type { AgentClient, GlobalEvent } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { prepareMicrophone } from "./microphone";
import { runSkydive, type ScreenSession, type SkydiveMode } from "./skydive";
import { clearShareReport, lastShareReport, saveShareReport } from "./skydive-report";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function fixture(mode: SkydiveMode = "read") {
	vi.useFakeTimers();
	const send = vi.fn((_text: string) => {});
	const dc = { send, onopen: () => {}, onclose: () => {}, onmessage: (_event: { data: unknown }) => {} };
	const receive = (event: unknown) => dc.onmessage({ data: JSON.stringify(event) });
	const confirm = () => receive({ type: "session.created", session: { id: "rtc_test" } });
	const close = vi.fn();
	const progress = vi.fn();
	const createDataChannel = vi.fn(() => dc);
	const track = Object.assign(new EventTarget(), {
		stop: vi.fn(),
		readyState: "live",
		contentHint: "",
		getSettings: vi.fn(() => ({ displaySurface: "monitor" })),
	});
	const stats = {
		type: "outbound-rtp",
		kind: "video",
		frameWidth: 1280,
		frameHeight: 720,
		bytesSent: 4096,
		framesSent: 1,
	};
	const getStats = vi.fn(async () => [stats]);
	const stream = { getTracks: () => [track], getVideoTracks: () => [track] };
	const capture = vi.fn(async () => stream);
	const voice = Object.assign(new EventTarget(), { enabled: true, readyState: "live", stop: vi.fn() });
	const micStream = { getTracks: () => [voice], getAudioTracks: () => [voice] };
	const mic = vi.fn(async () => micStream);
	const audio = { currentDirection: "sendrecv", sender: { replaceTrack: vi.fn(async (_track: unknown) => {}) } };
	const replaceTrack = vi.fn();
	const screen = {
		mode,
		monitorOnly: false,
		testCard: false,
		health: vi.fn(),
		ended: vi.fn(),
		mic: vi.fn(),
		marks: vi.fn(),
		overlay: vi.fn(async () => true),
		ready: vi.fn<(_: ScreenSession) => void>(),
		accepted: vi.fn(),
		label: vi.fn(),
		skipped: vi.fn(),
	};
	const pointer = {
		approve: vi.fn(async () => "ticket"),
		commit: vi.fn(async () => {}),
		cancel: vi.fn(async () => {}),
	};
	const local = vi.fn(() => true);
	vi.stubGlobal(
		"window",
		Object.assign(new EventTarget(), {
			argonDesktop: { edition: "desktop", managed: true, isLocalGateway: local, skydivePointer: pointer },
		}),
	);
	vi.stubGlobal("MediaStream", class {});
	vi.stubGlobal("AudioContext", class {});
	vi.stubGlobal("AudioWorkletNode", class {});
	vi.stubGlobal("navigator", { mediaDevices: { getDisplayMedia: capture, getUserMedia: mic } });
	let peer!: { connectionState: string; onconnectionstatechange: () => void };
	vi.stubGlobal(
		"RTCPeerConnection",
		class {
			connectionState = "connected";
			onconnectionstatechange = () => {};
			constructor() {
				peer = this;
			}
			close = close;
			createDataChannel = createDataChannel;
			addTransceiver(kind: string) {
				return kind === "video" ? { sender: { replaceTrack, getStats } } : audio;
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
	let global: (event: GlobalEvent) => void;
	const client = {
		request,
		connection: { status: "connected", capabilities: ["skydive.offer"] },
		onGlobalEvent: (listener: typeof global) => {
			global = listener;
			return () => {};
		},
		onConnectionChange: (listener: () => void) => {
			disconnect = listener;
			return () => {};
		},
	};
	const start = (share = false) =>
		runSkydive(client as unknown as AgentClient, "codex", c.signal, progress, share ? screen : undefined);
	return {
		state: (value: string) => {
			peer.connectionState = value;
			peer.onconnectionstatechange();
		},
		audio,
		voice,
		micStream,
		getStats,
		pointer,
		local,
		stats,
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
		primaryLost: () => global({ type: "worker_changed", worker: { slot: 0, ready: false, generation: "next" } }),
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

it.each([
	["unauthorized", "denied"],
	["forbidden", "denied"],
	["timeout", "timeout"],
])("reports signaling error %s without leaking details or retrying", async (code, expected) => {
	const f = fixture();
	f.request.mockRejectedValueOnce(Object.assign(new Error("private details"), { code }));
	expect(await f.start(true)).toBe(expected);
	expect(f.request).toHaveBeenCalledOnce();
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(f.replaceTrack).not.toHaveBeenCalled();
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
	await vi.advanceTimersByTimeAsync(0);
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

it("requires Desktop's own local connection even for a probe", async () => {
	const f = fixture();
	f.local.mockReturnValue(false);
	expect(await f.start()).toBe("unsupported");
	expect(await f.start(true)).toBe("unsupported");
	expect(f.capture).not.toHaveBeenCalled();
	expect(f.request).not.toHaveBeenCalled();
});

it("does not attach a screen when local authority changes during signaling", async () => {
	const f = fixture("guide");
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.local.mockReturnValue(false);
	f.confirm();
	expect(await result).toBe("accessLost");
	expect(f.replaceTrack).not.toHaveBeenCalled();
	expect(f.track.stop).toHaveBeenCalledOnce();
});

it("does not claim to share when the encoder sends no bytes", async () => {
	const f = fixture();
	f.stats.bytesSent = 0;
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.confirm();
	await vi.advanceTimersByTimeAsync(10000);
	expect(await result).toBe("noVideo");
	expect(f.screen.ready).not.toHaveBeenCalled();
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

const move = { type: "computer.move", x: { absolute: 320 }, y: { absolute: 360 } };
const click = { type: "computer.click", button: "left" };
function batch(...commands: unknown[]) {
	return {
		type: "computer.commands",
		updates: commands.map((command, i) => ({ op: "ready", command_id: String(i), command })),
	};
}

async function share(mode: SkydiveMode) {
	const f = fixture(mode);
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.confirm();
	await vi.advanceTimersByTimeAsync(0);
	if (mode !== "read") {
		expect(f.screen.overlay).toHaveBeenCalledWith(1280 / 720);
		expect(f.request).toHaveBeenCalledWith("skydive.offer", expect.objectContaining({ mode }), expect.anything());
	}
	return { ...f, result, session: f.screen.ready.mock.calls[0]![0] };
}

it.each(["guide", "read"] as const)(
	"streams mic only by explicit choice in %s and releases it on mute",
	async (mode) => {
		const f = await share(mode);
		expect(f.mic).not.toHaveBeenCalled();
		f.audio.sender.replaceTrack.mockImplementationOnce(async (track) => {
			expect(track).toBe(f.voice);
			expect(f.voice.enabled).toBe(false);
		});
		await f.session.setMic!(true);
		await f.session.setMic!(true);
		expect(f.mic).toHaveBeenCalledOnce();
		expect(f.screen.mic.mock.calls).toEqual([["opening"], ["live"]]);
		expect(f.voice.enabled).toBe(true);
		await f.session.setMic!(false);
		await f.session.setMic!(false);
		expect(f.voice.stop).toHaveBeenCalledOnce();
		expect(f.audio.sender.replaceTrack).toHaveBeenLastCalledWith(null);
		expect(f.send).toHaveBeenCalledExactlyOnceWith('{"type":"audio_clear"}');
		expect(f.screen.mic).toHaveBeenLastCalledWith("off");
		expect(f.session.ask("still sharing")).toBe(true);
		f.c.abort();
		await f.result;
		await f.session.setMic!(true);
		expect(f.mic).toHaveBeenCalledOnce();
	},
);

it("never offers a microphone in control mode", async () => {
	const f = await share("control");
	expect(f.session.setMic).toBeUndefined();
	f.c.abort();
	await f.result;
});

it("keeps typed questions usable after denial or an existing recording", async () => {
	const f = await share("guide");
	const dictation = prepareMicrophone();
	await dictation.open({});
	await f.session.setMic!(true);
	expect(f.screen.mic).toHaveBeenLastCalledWith("busy");
	expect(f.mic).toHaveBeenCalledOnce();
	dictation.stop();
	f.mic.mockRejectedValueOnce(new DOMException("denied", "NotAllowedError"));
	await f.session.setMic!(true);
	expect(f.screen.mic).toHaveBeenLastCalledWith("denied");
	expect(f.audio.sender.replaceTrack).not.toHaveBeenCalled();
	expect(f.session.ask("still sharing")).toBe(true);
	f.c.abort();
	await f.result;
});

it.each(["abort", "off", "timeout"])("discards a late mic grant on %s", async (reason) => {
	const f = await share("guide");
	let grant!: (value: typeof f.micStream) => void;
	f.mic.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				grant = resolve;
			}),
	);
	const start = f.session.setMic!(true);
	if (reason === "abort") f.c.abort();
	if (reason === "off") await f.session.setMic!(false);
	if (reason === "timeout") await vi.advanceTimersByTimeAsync(30000);
	grant(f.micStream);
	await start;
	expect(f.voice.stop).toHaveBeenCalledOnce();
	expect(f.audio.sender.replaceTrack).not.toHaveBeenCalled();
	expect(f.screen.mic).not.toHaveBeenCalledWith("live");
	f.c.abort();
	await f.result;
});

it.each([
	["hide", "windowHidden"],
	["mute", "displayMuted"],
	["authority", "accessLost"],
])("stops both devices on %s", async (reason, expected) => {
	const f = await share("guide");
	await f.session.setMic!(true);
	if (reason === "hide") window.dispatchEvent(new Event("argon-window-prepare-hide"));
	if (reason === "mute") f.track.dispatchEvent(new Event("mute"));
	if (reason === "authority") {
		f.local.mockReturnValue(false);
		await vi.advanceTimersByTimeAsync(2000);
	}
	expect(await f.result).toBe(expected);
	expect(f.voice.stop).toHaveBeenCalledOnce();
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("marks a still feed as idle without ending guidance, then recovers on sent frames", async () => {
	const f = await share("guide");
	f.stats.bytesSent += 400;
	await vi.advanceTimersByTimeAsync(12000);
	expect(f.progress).toHaveBeenLastCalledWith("stalled");
	f.stats.framesSent++;
	await vi.advanceTimersByTimeAsync(4000);
	expect(f.progress).toHaveBeenLastCalledWith("sharing");
	f.c.abort();
	await f.result;
});

it("stops control if WebView stops answering video stats requests", async () => {
	const f = await share("control");
	f.getStats.mockImplementationOnce(() => new Promise(() => {}));
	await vi.advanceTimersByTimeAsync(12000);
	expect(await f.result).toBe("noVideo");
	expect(f.getStats).toHaveBeenCalledTimes(2);
	expect(f.track.stop).toHaveBeenCalledOnce();
});

it("revokes pending mouse approval if frames stop advancing", async () => {
	const f = await share("control");
	let grant!: (token: string) => void;
	f.pointer.approve.mockImplementationOnce(
		() =>
			new Promise((resolve) => {
				grant = resolve;
			}),
	);
	f.session.ask("click");
	f.receive(batch(move, click));
	await vi.advanceTimersByTimeAsync(12000);
	expect(await f.result).toBe("noVideo");
	grant("late");
	await vi.advanceTimersByTimeAsync(0);
	expect(f.pointer.commit).not.toHaveBeenCalled();
	expect(f.pointer.cancel).toHaveBeenCalledOnce();
});

it("ignores audio RTP and retries a failed video sample before announcing sharing", async () => {
	const f = fixture("guide");
	f.getStats.mockRejectedValueOnce(new Error("not ready")).mockResolvedValueOnce([{ ...f.stats, kind: "audio" }]);
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.confirm();
	await vi.advanceTimersByTimeAsync(490);
	expect(f.screen.ready).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(10);
	expect(f.screen.ready).toHaveBeenCalledOnce();
	f.c.abort();
	await result;
});

it("scales marks from encoded pixels, clears a canvas and never executes in guide mode", async () => {
	const f = await share("guide");
	f.session.ask("draw");
	f.receive(
		batch(
			{ type: "computer.box", canvas_id: "a", from: [0, 0], to: [640, 360] },
			{ type: "computer.label", canvas_id: "b", at: [320, 360], text: "<b>left</b>" },
			{ type: "computer.annotations.clear", canvas_id: "a" },
			{ type: "computer.line", from: [0, 0], to: [2000, 400] },
			move,
			click,
		),
	);
	await vi.advanceTimersByTimeAsync(0);
	expect(f.screen.marks).toHaveBeenCalledTimes(3);
	expect(f.screen.marks).toHaveBeenLastCalledWith([
		expect.objectContaining({ kind: "label", text: "<b>left</b>", at: { x: 0.25, y: 0.5 } }),
	]);
	expect(f.pointer.approve).not.toHaveBeenCalled();
	f.session.clear();
	expect(f.screen.marks).toHaveBeenLastCalledWith([]);
	f.c.abort();
	await f.result;
});

it.each([
	["window", "wrongSurface"],
	["", "unknownSurface"],
])("rejects unverified display control before signaling: %s", async (displaySurface, expected) => {
	const f = fixture("control");
	f.track.getSettings.mockReturnValue({ displaySurface });
	expect(await f.start(true)).toBe(expected);
	expect(f.request).not.toHaveBeenCalled();
	expect(f.track.stop).toHaveBeenCalledOnce();
});

it("commits a single confirmed click and rejects replay", async () => {
	const f = await share("control");
	f.session.ask("click");
	f.receive(batch(move, click));
	await vi.advanceTimersByTimeAsync(0);
	expect(f.pointer.approve).toHaveBeenCalledWith({ action: "click", x: 0.25, y: 0.5, aspect: 1280 / 720 });
	expect(f.pointer.commit).toHaveBeenCalledWith("ticket");
	expect(JSON.parse(f.send.mock.calls[1]![0]).results.map((r: { status: string }) => r.status)).toEqual([
		"succeeded",
		"succeeded",
	]);
	f.receive(batch(move, click));
	expect(await f.result).toBe("protocol");
	expect(f.pointer.commit).toHaveBeenCalledOnce();
});

it.each(["stop", "resize", "remote", "denied"])("never commits after %s during confirmation", async (reason) => {
	const f = await share("control");
	f.pointer.approve.mockImplementation(async () => {
		if (reason === "stop") f.c.abort();
		if (reason === "resize") f.stats.frameWidth = 720;
		if (reason === "remote") f.local.mockReturnValue(false);
		if (reason === "denied") throw new Error("denied");
		return "late";
	});
	f.session.ask("move");
	f.receive(batch(move));
	expect(await f.result).toBe(reason === "stop" ? "stopped" : "blocked");
	expect(f.pointer.commit).not.toHaveBeenCalled();
	expect(f.pointer.cancel).toHaveBeenCalledOnce();
});

it.each([
	[click],
	[move, { ...click, button: "right" }],
	[move, { ...click, count: 2 }],
	[{ ...move, x: { relative: 1 } }],
	[{ ...move, x: { absolute: 1500 } }],
	[move, { type: "computer.text", text: "x" }],
])("skips unsupported input %j", async (...commands) => {
	const f = await share("control");
	f.session.ask("act");
	f.receive(batch(...commands));
	await vi.advanceTimersByTimeAsync(0);
	expect(f.screen.skipped).toHaveBeenCalled();
	expect(f.pointer.approve).not.toHaveBeenCalled();
	f.c.abort();
	await f.result;
});

it.each([
	["ended", "displayEnded"],
	["hide", "windowHidden"],
	["abort", "stopped"],
	["disconnect", "gatewayLost"],
	["primary", "gatewayLost"],
	["expiry", "expired"],
	["server", "remoteClosed"],
])("stops capture on %s", async (reason, expected) => {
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
	if (reason === "primary") f.primaryLost();
	if (reason === "expiry") await vi.advanceTimersByTimeAsync(300000);
	if (reason === "server") f.receive({ type: "session.closed" });
	expect(await result).toBe(expected);
	expect(f.screen.ended).toHaveBeenCalledExactlyOnceWith({
		result: expected,
		seconds: reason === "expiry" ? 300 : 25,
		recoveries: 0,
	});
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(f.close).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("survives a brief disconnect without reopening capture, audio or paid signaling", async () => {
	const f = await share("guide");
	await f.session.setMic!(true);
	f.state("disconnected");
	expect(f.voice.stop).toHaveBeenCalledOnce();
	expect(f.progress).toHaveBeenLastCalledWith("reconnecting");
	expect(f.session.ask("do not replay")).toBe(false);
	await f.session.setMic!(true);
	await vi.advanceTimersByTimeAsync(7500);
	f.state("connected");
	expect(f.progress).toHaveBeenLastCalledWith("sharing");
	expect(f.screen.health).toHaveBeenLastCalledWith(
		expect.objectContaining({ recoveries: 1, audio: "off", surface: "monitor" }),
	);
	await vi.advanceTimersByTimeAsync(1000);
	expect(f.session.ask("new")).toBe(true);
	expect(f.mic).toHaveBeenCalledOnce();
	expect(f.capture).toHaveBeenCalledOnce();
	expect(f.request).toHaveBeenCalledOnce();
	f.c.abort();
	expect(await f.result).toBe("stopped");
	expect(vi.getTimerCount()).toBe(0);
});

it("does not reset the disconnect deadline or extend it for pointer control", async () => {
	const f = await share("read");
	f.state("disconnected");
	await vi.advanceTimersByTimeAsync(7000);
	f.state("disconnected");
	await vi.advanceTimersByTimeAsync(1000);
	expect(await f.result).toBe("mediaLost");
	expect(f.track.stop).toHaveBeenCalledOnce();
	const g = await share("control");
	g.state("disconnected");
	expect(await g.result).toBe("mediaLost");
	expect(g.pointer.cancel).toHaveBeenCalledOnce();
});

it("stops immediately when the command channel closes during recovery", async () => {
	const f = await share("read");
	f.state("disconnected");
	f.dc.onclose();
	expect(await f.result).toBe("channelLost");
	expect(vi.getTimerCount()).toBe(0);
});

it("only allows an explicit five minute extension in the last minute", async () => {
	const f = await share("read");
	f.session.extend();
	await vi.advanceTimersByTimeAsync(240000);
	expect(f.screen.health).toHaveBeenLastCalledWith(expect.objectContaining({ remaining: 60 }));
	f.session.extend();
	f.session.extend();
	expect(f.screen.health).toHaveBeenLastCalledWith(expect.objectContaining({ remaining: 360 }));
	await vi.advanceTimersByTimeAsync(359999);
	expect(f.close).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(await f.result).toBe("expired");
	f.session.extend();
	expect(f.request).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("checks the requested screen again immediately before attaching the video", async () => {
	const f = fixture();
	f.screen.monitorOnly = true;
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.track.getSettings.mockReturnValue({ displaySurface: "window" });
	f.confirm();
	expect(await result).toBe("wrongSurface");
	expect(f.replaceTrack).not.toHaveBeenCalled();
});

it("reports window sharing without mistaking a window for the whole display", async () => {
	const f = fixture();
	f.track.getSettings.mockReturnValue({ displaySurface: "window" });
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.confirm();
	await vi.advanceTimersByTimeAsync(0);
	expect(f.screen.health).toHaveBeenCalledWith(
		expect.objectContaining({ surface: "window", width: 1280, height: 720 }),
	);
	f.c.abort("panelClosed");
	expect(await result).toBe("panelClosed");
});

it.each(["window", "browser", ""])(
	"rejects %s before signaling when the user requested a display",
	async (displaySurface) => {
		const f = fixture();
		f.screen.monitorOnly = true;
		f.track.getSettings.mockReturnValue({ displaySurface });
		expect(await f.start(true)).toBe(displaySurface ? "wrongSurface" : "unknownSurface");
		expect(f.capture).toHaveBeenCalledWith(
			expect.objectContaining({ audio: false, video: expect.objectContaining({ displaySurface: "monitor" }) }),
		);
		expect(f.track.stop).toHaveBeenCalledOnce();
		expect(f.request).not.toHaveBeenCalled();
	},
);

it.each([true, false])("verifies a random number visible only in synthetic video: match=%s", async (match) => {
	const f = fixture("control");
	f.screen.testCard = true;
	const fillText = vi.fn();
	vi.stubGlobal("document", {
		createElement: () => ({ captureStream: () => f.stream, getContext: () => ({ fillText, fillRect: vi.fn() }) }),
	});
	const result = f.start(true);
	await vi.advanceTimersByTimeAsync(0);
	f.confirm();
	await vi.advanceTimersByTimeAsync(1100);
	const digits = fillText.mock.calls[0]![0];
	expect(digits).toMatch(/^\d{5}$/);
	expect(f.capture).not.toHaveBeenCalled();
	expect(f.mic).not.toHaveBeenCalled();
	expect(f.screen.ready).not.toHaveBeenCalled();
	expect(f.request).toHaveBeenCalledWith(
		"skydive.offer",
		expect.objectContaining({ readOnly: true }),
		expect.anything(),
	);
	expect(JSON.parse(f.send.mock.calls[0]![0]).text).not.toContain(digits);
	f.receive(batch({ type: "computer.label", text: match ? digits : "00000" }));
	await vi.advanceTimersByTimeAsync(20000);
	expect(await result).toBe(match ? "videoVerified" : "videoUnverified");
	expect(f.track.stop).toHaveBeenCalledOnce();
	expect(vi.getTimerCount()).toBe(0);
});

it("only persists a single redacted end summary and expires it on the next read after a day", () => {
	vi.useFakeTimers();
	let raw = "";
	vi.stubGlobal("localStorage", {
		getItem: () => raw,
		setItem: (_: string, s: string) => {
			raw = s;
		},
		removeItem: () => {
			raw = "";
		},
	});
	const end = { result: "displayEnded" as const, seconds: 14, recoveries: 1, question: "private" };
	saveShareReport(end);
	expect(raw).not.toContain("private");
	expect(lastShareReport()).toEqual({ result: "displayEnded", seconds: 14, recoveries: 1, time: Date.now() });
	saveShareReport({ ...end, result: "accessLost" });
	expect(raw).not.toContain("displayEnded");
	vi.advanceTimersByTime(86400001);
	expect(lastShareReport()).toBeUndefined();
	expect(raw).toBe("");
	raw = '{"result":"invalid","seconds":0,"recoveries":0,"time":0}';
	expect(lastShareReport()).toBeUndefined();
	clearShareReport();
	expect(raw).toBe("");
});
