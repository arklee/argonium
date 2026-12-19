import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, expect, it, vi } from "vitest";
import type WebSocket from "ws";
import { setupModels } from "../models.ts";
import type { ClientConnection } from "../server.ts";
import { AiServices } from "./config.ts";
import { liveHandlers } from "./live.ts";
import { pcmHandlers } from "./live-pcm.ts";
import { audioHandlers } from "./voice.ts";

const dirs: string[] = [];
afterEach(() => {
	vi.useRealTimers();
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function setup() {
	const home = mkdtempSync(join(tmpdir(), "voice-cn-"));
	dirs.push(home);
	const models = await setupModels({}, home);
	const services = new AiServices({ home, providerEnv: {} }, models);
	const client = { send: vi.fn(), onClose: vi.fn(), via: "direct" } as unknown as ClientConnection;
	return { services, client, home, models };
}
const ali = { kind: "voice", source: "qwen-voice", key: "ali-secret", workspaceId: "ws-test", enabled: true };
const volc = { kind: "voice", source: "doubao-voice", key: "volc-secret", enabled: true };

it("shares service credentials without changing the dictation selection or sending keys to the client", async () => {
	const { services, client, home, models } = await setup();
	await expect(services.save({ ...ali, workspaceId: "invalid.host/path" })).rejects.toThrow();
	await expect(services.save({ ...ali, workspaceId: undefined })).rejects.toThrow();
	await services.save(ali);
	await services.save({ ...volc, credentialsOnly: true });
	const restored = new AiServices({ home, providerEnv: {} }, models);
	expect(await restored.target("voice")).toMatchObject({ key: ali.key, workspaceId: "ws-test" });
	expect(await restored.liveTarget(volc.source)).toMatchObject({ key: volc.key });
	const list = liveHandlers(restored)["audio.liveSources"]!;
	const live = await list({}, { ...client, via: "relay" });
	expect(live.map((x) => x.model)).toEqual(["qwen3.8-omni-flash-realtime", "Seeduplex 3.0"]);
	expect(live.every((x) => x.gatewayOpus && x.transport === "pcm")).toBe(true);
	expect(JSON.stringify([live, await restored.list()])).not.toContain("-secret");
	await restored.save({ ...volc, key: null, credentialsOnly: true });
	expect(await list({}, client)).toHaveLength(1);
	await expect(restored.liveTarget(volc.source)).rejects.toThrow();
});
function response(text: string, final = false) {
	const body = gzipSync(JSON.stringify({ result: { text } }));
	const header = Buffer.alloc(12);
	header.set([0x11, final ? 0x93 : 0x91, 0x11, 0]);
	header.writeInt32BE(final ? -2 : 1, 4);
	header.writeUInt32BE(body.length, 8);
	return Buffer.concat([header, body]);
}
class Wire extends EventEmitter {
	static OPEN = 1;
	static last: Wire;
	readyState = 1;
	bufferedAmount = 0;
	frames: Array<Buffer | string> = [];
	constructor(
		readonly url: URL,
		readonly options: { headers: Record<string, string> },
	) {
		super();
		Wire.last = this;
		queueMicrotask(() => {
			this.emit("open");
			if (url.pathname.endsWith("inference")) this.reply({ header: { event: "task-started" } });
			else if (url.pathname.includes("sauc")) this.emit("message", response(""));
			else {
				this.reply({ type: "session.created" });
				if (url.hostname.includes("aliyuncs")) this.reply({ type: "session.updated" });
			}
		});
	}
	send(frame: string | Buffer) {
		this.frames.push(frame);
	}
	reply(e: object) {
		this.emit("message", Buffer.from(JSON.stringify(e)));
	}
	json() {
		return this.frames.map((f) => JSON.parse(String(f)));
	}
	close() {
		this.readyState = 3;
		this.emit("close");
	}
	terminate() {
		this.close();
	}
}
const Socket = Wire as unknown as typeof WebSocket;
it.each([ali, volc])("streams 16 kHz dictation to $source and waits for final results", async (service) => {
	const { services, client } = await setup();
	await services.save(service);
	const api = audioHandlers(services, Socket);
	const stream = await api["audio.start"]!({}, client);
	const wire = Wire.last;
	api["audio.append"]!({ ...stream, data: Buffer.alloc(9600).toString("base64") }, client);
	const finished = api["audio.finish"]!(stream, client);
	if (service === ali) {
		expect(wire.url.hostname).toBe("ws-test.cn-beijing.maas.aliyuncs.com");
		expect(wire.options.headers.Authorization).toBe("Bearer ali-secret");
		expect(JSON.parse(String(wire.frames[0])).payload.model).toBe("qwen-audio-3.1-asr-flash-message");
		expect(wire.frames[1]).toHaveLength(6400);
		expect(JSON.parse(String(wire.frames.at(-1))).header.action).toBe("finish-task");
		for (const [sentence_id, text] of [
			[0, "测"],
			[0, "测试"],
			[1, "成功"],
		])
			wire.reply({ header: { event: "result-generated" }, payload: { output: { sentence: { sentence_id, text } } } });
		wire.reply({ header: { event: "task-finished" } });
	} else {
		expect(wire.options.headers).toMatchObject({
			"X-Api-Key": volc.key,
			"X-Api-Resource-Id": "volc.seedasr.sauc.duration",
		});
		const frames = wire.frames as Buffer[];
		expect(frames.map((f) => f[1])).toEqual([0x10, 0x20, 0x22]);
		expect(gunzipSync(frames[2]!.subarray(8))).toHaveLength(3200);
		wire.emit("message", response("测试"));
		wire.emit("message", response("测试成功", true));
	}
	expect(await finished).toEqual({ text: "测试成功" });
	expect(wire.readyState).toBe(3);
});

it.each([ali, volc])(
	"supports audio, captions, interruption, handoff and result delivery via $source",
	async (service) => {
		const { services, client } = await setup();
		await services.save(service);
		const api = pcmHandlers(services, "test", Socket);
		const callId = crypto.randomUUID();
		await api["audio.liveStart"]!({ source: service.source, callId }, client);
		const wire = Wire.last;
		const doubao = service === volc;
		expect(wire.json()[0].type).toBe(doubao ? "session.create" : "session.update");
		const session = wire.json()[0].session;
		expect((doubao ? session.tools[0] : session.tools[0].function).name).toBe("send_task");
		if (doubao) {
			expect(wire.options.headers["X-Api-Key"]).toBe(volc.key);
			expect(session.audio.output.format).toEqual({ type: "pcm_s16le", rate: 24000 });
		} else expect(wire.url.searchParams.get("model")).toBe("qwen3.8-omni-flash-realtime");
		api["audio.liveSend"]!({ callId, frame: { kind: "audio", data: Buffer.alloc(960, 3).toString("base64") } }, client);
		if (doubao)
			await vi.waitFor(() =>
				expect(wire.json().some((f) => f.audio === Buffer.alloc(640, 3).toString("base64"))).toBe(true),
			);
		else expect(Buffer.from(wire.json().at(-1).audio, "base64")).toHaveLength(640);
		wire.reply({
			type: doubao ? "conversation.item.input_audio_transcription.started" : "input_audio_buffer.speech_started",
		});
		wire.reply({ type: "conversation.item.input_audio_transcription.completed", transcript: "修改按钮" });
		wire.reply({ type: doubao ? "response.output_audio.delta" : "response.audio.delta", delta: "AAAAAA==" });
		const fn = { name: "send_task", call_id: "foo", arguments: JSON.stringify({ request: "修改按钮" }) };
		wire.reply({
			type: "response.function_call_arguments.done",
			...(doubao ? { items: [fn, { ...fn, call_id: "bar" }] } : fn),
		});
		const frames = vi
			.mocked(client.send)
			.mock.calls.map(([m]) => (m.kind === "global_event" && m.event.type === "live_voice" ? m.event.frame : null));
		expect(frames).toContainEqual({ kind: "interrupt" });
		expect(frames).toContainEqual({ kind: "audio", data: "AAAAAA==" });
		expect(frames).toContainEqual({ kind: "caption", speaker: "user", text: "修改按钮", append: false });
		expect(frames).toContainEqual({ kind: "task", id: "foo", text: "修改按钮" });
		const answer = (id: string) =>
			api["audio.liveSend"]!({ callId, frame: { kind: "result", id, text: "完成" } }, client);
		answer("foo");
		expect(() => answer("foo")).toThrow();
		if (doubao) {
			expect(wire.json().some((x) => x.items)).toBe(false);
			answer("bar");
			expect(
				wire
					.json()
					.at(-1)
					.items.map((x: { call_id: string }) => x.call_id),
			).toEqual(["foo", "bar"]);
			for (const muted of [true, false]) api["audio.liveSend"]!({ callId, frame: { kind: "mute", muted } }, client);
			expect(
				wire
					.json()
					.slice(-2)
					.map((x) => x.type),
			).toEqual(["input_audio_mute.commit", "input_audio_unmute.commit"]);
		} else {
			expect(wire.json().at(-2).item).toMatchObject({ type: "function_call_output", call_id: "foo", output: "完成" });
			expect(wire.json().at(-1).type).toBe("response.create");
		}
		api["audio.liveStop"]!({ callId }, client);
		expect(wire.readyState).toBe(3);
	},
);
