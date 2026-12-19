import { EventEmitter } from "node:events";
import { expect, it, vi } from "vitest";
import type { ClientConnection } from "../server.ts";
import type { AiServices } from "./config.ts";
import { audioHandlers } from "./voice.ts";

class FakeSocket extends EventEmitter {
	static last: FakeSocket;
	static OPEN = 1;
	readyState = 1;
	bufferedAmount = 0;
	frames: unknown[] = [];
	constructor(readonly url: URL) {
		super();
		FakeSocket.last = this;
		queueMicrotask(() => {
			this.emit("open");
			if (url.hostname === "api.x.ai") this.reply({ type: "transcript.created" });
			if (url.hostname === "generativelanguage.googleapis.com") this.reply({ setupComplete: {} });
		});
	}
	reply(event: object) {
		this.emit("message", Buffer.from(JSON.stringify(event)));
	}
	send(data: string | Buffer) {
		this.frames.push(typeof data === "string" ? JSON.parse(data) : data);
	}
	close() {
		this.readyState = 3;
		this.emit("close");
	}
	terminate() {
		this.close();
	}
}
function setup(type: string) {
	const services = { target: async () => ({ provider: { type }, headers: {}, key: "test" }) } as unknown as AiServices;
	const rpc = audioHandlers(services, FakeSocket as unknown as typeof import("ws").default);
	const client = { onClose: vi.fn() } as unknown as ClientConnection;
	return { rpc, client };
}
it.each(["google", "openai-codex", "xai"])("streams audio and waits for the final %s transcript", async (type) => {
	const { rpc, client } = setup(type);
	const stream = await rpc["audio.start"]!({}, client);
	const socket = FakeSocket.last;
	await rpc["audio.append"]!({ ...stream, data: Buffer.alloc(4800).toString("base64") }, client);
	const result = rpc["audio.finish"]!(stream, client);
	if (type === "google") {
		expect(socket.frames.at(-1)).toEqual({ realtimeInput: { activityEnd: {} } });
		socket.reply({ serverContent: { inputTranscription: { text: "hello" } } });
	} else if (type === "xai") {
		expect(socket.frames[0]).toEqual(Buffer.alloc(3200));
		expect(socket.frames.at(-1)).toEqual({ type: "audio.done" });
		socket.reply({ type: "transcript.partial", is_final: true, text: "hello" });
		socket.reply({ type: "transcript.done", text: "" });
	} else {
		expect(socket.frames[0]).toMatchObject({ type: "session.update" });
		expect(socket.frames.at(-1)).toEqual({ type: "input_audio_buffer.commit" });
		socket.reply({ type: "conversation.item.input_audio_transcription.completed", transcript: "hello" });
	}
	expect(await result).toEqual({ text: "hello" });
	expect(socket.readyState).toBe(3);
});
it("cancels a pending final transcript when the connection closes", async () => {
	const { rpc, client } = setup("openai-codex");
	const stream = await rpc["audio.start"]!({}, client);
	await rpc["audio.append"]!({ ...stream, data: Buffer.alloc(4800).toString("base64") }, client);
	const result = rpc["audio.finish"]!(stream, client);
	vi.mocked(client.onClose).mock.calls[0]![0]();
	await expect(result).rejects.toThrow();
	expect(FakeSocket.last.readyState).toBe(3);
});

it("releases a cancelled handshake immediately and ignores its late failure", async () => {
	const { rpc, client } = setup("openai-codex");
	const streamId = crypto.randomUUID();
	const pending = rpc["audio.start"]!({ streamId }, client);
	await rpc["audio.cancel"]!({ streamId }, client);
	const retry = rpc["audio.start"]!({}, client);
	await expect(pending).rejects.toThrow();
	const stream = await retry;
	await rpc["audio.cancel"]!({ streamId }, client);
	expect(rpc["audio.append"]!({ ...stream, data: "AAA=" }, client)).toEqual({});
	await rpc["audio.cancel"]!(stream, client);
});

it("reports a missing transcription endpoint without exposing provider errors or retrying elsewhere", async () => {
	const services = {
		target: async () => ({ provider: { type: "openai" }, url: "https://example.test/v1", headers: {} }),
	} as unknown as AiServices;
	const rpc = audioHandlers(services);
	const client = { onClose: vi.fn() } as unknown as ClientConnection;
	const fetch = vi.fn(async () => new Response("private provider response", { status: 404 }));
	vi.stubGlobal("fetch", fetch);
	try {
		const stream = await rpc["audio.start"]!({}, client);
		await rpc["audio.append"]!({ ...stream, data: Buffer.alloc(4800).toString("base64") }, client);
		await expect(rpc["audio.finish"]!(stream, client)).rejects.toMatchObject({
			code: "not_found",
			message: expect.stringMatching(
				/^Transcription service returned HTTP 404\..*\/audio\/transcriptions.*model.*source\.$/,
			),
		});
		expect(fetch).toHaveBeenCalledWith(
			"https://example.test/v1/audio/transcriptions",
			expect.objectContaining({ method: "POST" }),
		);
		expect(fetch).toHaveBeenCalledOnce();
	} finally {
		vi.unstubAllGlobals();
	}
});
