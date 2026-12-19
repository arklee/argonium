import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { setupModels } from "../models.ts";
import type { ClientConnection } from "../server.ts";
import { AiServices } from "./config.ts";
import { liveHandlers } from "./live.ts";
import { pcmHandlers } from "./live-pcm.ts";

const sdp = "v=0\r\nm=audio 9 RTP/AVP 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
const client = () => ({ send: vi.fn(), onClose: vi.fn() }) as unknown as ClientConnection;
it("lists safe live sources independently of dictation, keeping credentials off the wire", async () => {
	const home = mkdtempSync(join(tmpdir(), "live-"));
	try {
		const models = await setupModels({}, home);
		for (const name of ["openai", "xai", "google"]) await models.add(name, { name, apiKey: "test-key" });
		const services = new AiServices({ home, providerEnv: {} }, models);
		const post = vi.fn(async () => Response.json({ transport: { sdp } }));
		const rpc = liveHandlers(services, post as unknown as typeof fetch);
		const list = await rpc["audio.liveSources"]!({}, client());
		expect(list.map((x) => x.model).sort()).toEqual(["gemini-4-live", "gpt-live-1.1", "grok-voice-latest"]);
		expect(JSON.stringify(list)).not.toContain("test-key");
		const source = list.find((x) => x.transport === "webrtc")!.id;
		expect(await rpc["audio.liveOffer"]!({ source, sdp }, client())).toEqual({ sdp });
		expect(post).toHaveBeenCalledWith(
			"https://api.openai.com/v1/live/sessions",
			expect.objectContaining({ redirect: "error" }),
		);
		await expect(rpc["audio.liveOffer"]!({ source, sdp: `${sdp}m=video 1` }, client())).rejects.toThrow();
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
it("uses the Codex live session format with a raw SDP answer", async () => {
	const services = {
		liveTarget: async () => ({
			provider: { type: "openai-codex" },
			key: "token",
			headers: { "chatgpt-account-id": "account" },
		}),
	} as unknown as AiServices;
	const post = vi.fn(async (_url: string, init: RequestInit) => {
		expect(JSON.parse(String(init.body)).session.model).toBe("gpt-live-1.1-codex");
		return new Response(sdp);
	});
	expect(
		await liveHandlers(services, post as unknown as typeof fetch)["audio.liveOffer"]!({ source: "c", sdp }, client()),
	).toEqual({ sdp });
});
it.each(["google", "xai"])("isolates %s audio and tool responses by connection", async (type) => {
	const google = type === "google";
	const services = { liveTarget: async () => ({ provider: { type }, key: "secret" }) } as unknown as AiServices;
	const sent: Record<string, unknown>[] = [];
	let socket!: Fake;
	class Fake extends EventEmitter {
		static OPEN = 1;
		readyState = 1;
		bufferedAmount = 0;
		constructor() {
			super();
			socket = this;
			queueMicrotask(() => {
				this.emit("open");
				this.receive(google ? { setupComplete: {} } : { type: "session.updated" });
			});
		}
		send(text: string) {
			sent.push(JSON.parse(text));
		}
		receive(e: object) {
			this.emit("message", JSON.stringify(e));
		}
		terminate = vi.fn();
	}
	const rpc = pcmHandlers(services, "test", Fake as unknown as typeof import("ws").default);
	const a = client(),
		b = client(),
		callId = crypto.randomUUID();
	await rpc["audio.liveStart"]!({ source: type, callId }, a);
	const frame = { kind: "audio" as const, data: "AAAAAAAA" };
	expect(() => rpc["audio.liveSend"]!({ frame, callId }, b)).toThrow();
	rpc["audio.liveSend"]!({ frame, callId }, a);
	expect(sent[1]).toMatchObject(google ? { realtimeInput: { audio: { data: "AAAAAA==" } } } : { audio: frame.data });
	socket.receive(
		google
			? { toolCall: { functionCalls: [{ name: "send_task", id: "1", args: { request: "test" } }] } }
			: {
					type: "response.function_call_arguments.done",
					name: "send_task",
					arguments: '{"request":"test"}',
					call_id: "1",
				},
	);
	expect(a.send).toHaveBeenCalledWith(
		expect.objectContaining({ event: { type: "live_voice", callId, frame: { kind: "task", text: "test", id: "1" } } }),
	);
	rpc["audio.liveSend"]!({ frame: { kind: "result", id: "1", text: "answer" }, callId }, a);
	expect(JSON.stringify(sent[2])).toContain("answer");
	rpc["audio.liveStop"]!({ callId }, a);
	expect(socket.terminate).toHaveBeenCalledOnce();

	// A phone on the same Gateway can opt into compression without
	// changing the PCM format expected by either upstream provider.
	const { voiceCodec } = await import("@argonium/shared/live-codec");
	const controller = new AbortController();
	const { encoder, decoder } = await voiceCodec(controller.signal);
	const compressedId = crypto.randomUUID();
	const phone = { ...client(), via: "relay" as const };
	const packet = Buffer.from(encoder.encode(new Int16Array(960))).toString("base64");
	const reply = Buffer.alloc(1920).toString("base64");
	sent.length = 0;
	await rpc["audio.liveStart"]!({ source: type, callId: compressedId, codec: "opus" }, phone);
	rpc["audio.liveSend"]!({ callId: compressedId, frame: { kind: "audio", data: packet } }, phone);
	const upstream = sent[1] as { realtimeInput: { audio: { data: string } }; audio: string };
	expect(Buffer.from(google ? upstream.realtimeInput.audio.data : upstream.audio, "base64")).toHaveLength(
		google ? 1280 : 1920,
	);
	socket.receive(
		google
			? { serverContent: { modelTurn: { parts: [{ inlineData: { data: reply } }] } } }
			: { type: "response.output_audio.delta", delta: reply },
	);
	const event = vi.mocked(phone.send).mock.calls[0]![0];
	if (event.kind !== "global_event" || event.event.type !== "live_voice" || event.event.frame.kind !== "audio")
		throw Error("missing voice audio");
	expect(decoder.decode(Buffer.from(event.event.frame.data, "base64"))).toHaveLength(960);
	vi.mocked(phone.onClose).mock.calls[0]![0]();
	expect(socket.terminate).toHaveBeenCalledOnce();
	controller.abort();
});

it("offers compressed PCM connections over relay and WebRTC bridging independently", async () => {
	const services = {
		liveRoutes: async () => ["openai-codex", "google", "xai"].map((type) => ({ id: type, provider: { type } })),
	} as unknown as AiServices;
	const list = liveHandlers(services)["audio.liveSources"]!;
	expect((await list({}, client())).map((x) => x.gatewayOpus)).toEqual([true, false, false]);
	expect((await list({}, { ...client(), via: "relay" })).map((x) => x.gatewayOpus)).toEqual([true, true, true]);
});

it("converts PCM provider replies across packet boundaries and discards interrupted audio", async () => {
	const { pcmBridge } = await import("./live-opus.ts");
	const c = new AbortController(),
		sent: string[] = [];
	const bridge = await pcmBridge(c.signal, (s) => sent.push(s));
	const raw = Buffer.alloc(1920);
	for (let i = 0; i < 960; i++) raw.writeInt16LE(Math.round(12000 * Math.sin(i / 10)), i * 2);
	bridge.encode(raw.subarray(0, 100).toString("base64"));
	expect(sent).toHaveLength(0);
	bridge.encode(raw.subarray(100).toString("base64"));
	expect(sent).toHaveLength(1);
	const packet = Buffer.from(sent[0]!, "base64");
	expect(packet.length).toBeLessThan(400);
	const decoded = bridge.decode(packet);
	expect(decoded.length).toBe(1920);
	expect(decoded.some((x) => x !== 0)).toBe(true);
	bridge.encode(raw.subarray(0, 100).toString("base64"));
	bridge.reset();
	await new Promise((resolve) => setTimeout(resolve, 80));
	expect(sent).toHaveLength(1);
	c.abort();
});
