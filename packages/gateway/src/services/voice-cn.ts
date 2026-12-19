import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import type { Target } from "./config.ts";

export function qwenEndpoint(t: Target, path: string) {
	if (!t.workspaceId || !/^[a-z0-9-]{1,63}$/.test(t.workspaceId)) throw Error("Missing Beijing workspace ID");
	return new URL(`wss://${t.workspaceId}.cn-beijing.maas.aliyuncs.com/api-ws/v1/${path}`);
}

interface Recognition {
	url: URL;
	headers: Record<string, string>;
	open(): string | Buffer;
	audio(pcm: Buffer): Array<Buffer>;
	finish(): string | Buffer;
	read(raw: Buffer): { ready?: boolean; final?: string };
}

function qwen(t: Target): Recognition {
	const task_id = randomUUID().replaceAll("-", "");
	const sentences = new Map<number, string>();
	const command = (action: string, payload: object) =>
		JSON.stringify({ header: { action, task_id, streaming: "duplex" }, payload: { ...payload, input: {} } });
	return {
		url: qwenEndpoint(t, "inference"),
		headers: { Authorization: `Bearer ${t.key}` },
		open: () =>
			command("run-task", {
				task_group: "audio",
				task: "asr",
				function: "recognition",
				model: t.fixedModel,
				parameters: { format: "pcm", sample_rate: 16000, intermediate_result_enabled: false },
			}),
		audio: (pcm) => [pcm],
		finish: () => command("finish-task", {}),
		read(raw) {
			const { header, payload } = JSON.parse(raw.toString());
			if (header.event === "task-failed") throw Error("Qwen transcription failed");
			if (header.event === "task-started") return { ready: true };
			if (header.event === "result-generated") {
				const sentence = payload.output?.sentence;
				if (typeof sentence?.text === "string" && sentence.text && !sentence.heartbeat)
					sentences.set(sentence.sentence_id ?? sentence.begin_time ?? sentences.size, sentence.text);
			}
			return header.event === "task-finished" ? { final: [...sentences.values()].join("") } : {};
		},
	};
}

// Doubao v3 uses binary WebSocket messages. 0x22 marks the final audio
// packet without a sequence number. Responses may include a sequence number.
function packet(type: number, bytes: Buffer) {
	const data = gzipSync(bytes);
	const header = Buffer.from([0x11, type, type === 0x10 ? 0x11 : 0x01, 0, 0, 0, 0, 0]);
	header.writeUInt32BE(data.length, 4);
	return Buffer.concat([header, data]);
}
function doubao(t: Target): Recognition {
	let last = "",
		pending: Buffer = Buffer.alloc(0);
	return {
		url: new URL("wss://openspeech.bytedance.com/api/v3/sauc/bigmodel"),
		headers: {
			"X-Api-Key": t.key,
			"X-Api-Resource-Id": t.fixedModel!,
			"X-Api-Request-Id": randomUUID(),
			"X-Api-Connect-Id": randomUUID(),
			"X-Api-Sequence": "-1",
		},
		open: () =>
			packet(
				0x10,
				Buffer.from(
					JSON.stringify({
						user: { uid: randomUUID() },
						audio: { format: "pcm", codec: "raw", rate: 16000, bits: 16, channel: 1 },
						request: { model_name: "bigmodel", enable_itn: true, enable_punc: true, result_type: "full" },
					}),
				),
			),
		audio(pcm) {
			const bytes = Buffer.concat([pending, pcm]);
			const frames = [];
			let i = 0;
			for (; i + 3200 < bytes.length; i += 3200) frames.push(packet(0x20, bytes.subarray(i, i + 3200)));
			pending = bytes.subarray(i);
			return frames;
		},
		finish: () => packet(0x22, pending),
		read(raw) {
			if (raw[0] !== 0x11 || raw[1]! >> 4 !== 9) throw Error("Doubao transcription failed");
			const flags = raw[1]! & 15;
			const offset = flags & 1 ? 8 : 4;
			const body = raw.subarray(offset + 4);
			if (body.length !== raw.readUInt32BE(offset)) throw Error("Incomplete speech frame");
			const bytes = (raw[2]! & 15) === 1 ? gunzipSync(body, { maxOutputLength: 512 * 1024 }) : body;
			const { result } = JSON.parse(bytes.toString());
			const text = Array.isArray(result) ? result.map((x) => x.text).join("") : result?.text;
			if (typeof text === "string" && text) last = text;
			return { ready: true, final: flags & 2 ? last : undefined };
		},
	};
}
export function recognition(t: Target) {
	if (t.id === "qwen-voice") return qwen(t);
	if (t.id === "doubao-voice") return doubao(t);
}
