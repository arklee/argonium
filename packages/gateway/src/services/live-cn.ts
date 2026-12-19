import { randomUUID } from "node:crypto";
import type { LiveVoiceFrame } from "@argonium/shared";
import type { Target } from "./config.ts";
import { qwenEndpoint } from "./voice-cn.ts";

export const qwenLive = "qwen3.8-omni-flash-realtime";
export const doubaoLive = "Seeduplex 3.0";
type Send = (event: object) => void;
type ToolCall = { name: string; call_id: string; arguments: string };
type Event = {
	type: string;
	items?: ToolCall[];
	delta?: string;
	transcript?: string;
	text?: string;
} & Partial<ToolCall>;

// The client and Relay deliver variable packet sizes. Seeduplex expects
// 16 kHz s16le at wall-clock speed, even while buffered speech is draining.
function pacer(signal: AbortSignal, send: Send, close: () => void) {
	const silence = Buffer.alloc(640);
	let queue: Buffer = Buffer.alloc(0),
		muted = false;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let due = 0;
	function tick() {
		if (signal.aborted) return;
		if (!muted) {
			const frame = queue.length >= 640 ? queue.subarray(0, 640) : silence;
			if (frame !== silence) queue = queue.subarray(640);
			try {
				send({ type: "input_audio_buffer.append", audio: frame.toString("base64") });
			} catch {
				close();
				return;
			}
		}
		const now = performance.now();
		due = Math.max(now + 10, due + 20);
		timer = setTimeout(tick, due - now);
	}
	signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
	return {
		start() {
			if (timer === undefined) {
				due = performance.now();
				tick();
			}
		},
		push(data: Buffer) {
			if (muted) return;
			if (queue.length + data.length > 64000) {
				close();
				return;
			}
			queue = Buffer.concat([queue, data]);
		},
		mute(value: boolean) {
			if (value === muted) return;
			muted = value;
			queue = Buffer.alloc(0);
			send({ type: muted ? "input_audio_mute.commit" : "input_audio_unmute.commit" });
		},
	};
}

export function cnLive(
	t: Target,
	instructions: string,
	tool: object,
	signal: AbortSignal,
	write: Send,
	close: () => void,
	emit: (frame: LiveVoiceFrame) => void,
	task: (id: unknown, text: unknown) => void,
) {
	if (t.id !== "qwen-voice" && t.id !== "doubao-voice") return;
	const doubao = t.id === "doubao-voice";
	const send: Send = (event) => write({ event_id: randomUUID(), ...event });
	const pace = doubao ? pacer(signal, send, close) : undefined;
	const format = (rate: number) =>
		doubao ? { type: rate === 16000 ? "pcm" : "pcm_s16le", rate } : { type: "pcm", sample_rate: rate };
	const session = {
		instructions: `${instructions} Use send_task for delegation.`,
		audio: {
			input: { format: format(16000) },
			output: { format: format(24000), voice: doubao ? "zh_female_vv_jupiter_bigtts" : "Tina" },
		},
		...(doubao
			? { model: "1.2.6.1", tools: [{ type: "function", ...tool }] }
			: {
					modalities: ["text", "audio"],
					tools: [{ type: "function", function: tool }],
					turn_detection: { type: "server_vad" },
					input_audio_transcription: { model: "qwen3-asr-flash-realtime" },
				}),
	};
	const batches = new Map<string, Map<string, string | undefined>>();
	let userDelta = false,
		assistantDelta = false;
	const headers: Record<string, string> = doubao ? { "X-Api-Key": t.key } : { Authorization: `Bearer ${t.key}` };
	return {
		url: doubao
			? new URL("wss://openspeech.bytedance.com/api/v3/duplex/realtime/dialogue")
			: qwenEndpoint(t, `realtime?model=${qwenLive}`),
		headers,
		open() {
			if (doubao) send({ type: "session.create", session });
		},
		handshake(type: string) {
			if (type === "session.created" && !doubao) send({ type: "session.update", session });
			const ready = type === (doubao ? "session.created" : "session.updated");
			if (ready) pace?.start();
			return ready;
		},
		audio(data: Buffer) {
			if (pace) pace.push(data);
			else send({ type: "input_audio_buffer.append", audio: data.toString("base64") });
		},
		mute(value: boolean) {
			pace?.mute(value);
		},
		receive(e: Event) {
			switch (e.type) {
				case "input_audio_buffer.speech_started":
				case "conversation.item.input_audio_transcription.started":
					emit({ kind: "interrupt" });
					break;
				case "conversation.item.input_audio_transcription.delta":
					if (doubao && typeof e.delta === "string" && e.delta) {
						userDelta = true;
						emit({ kind: "caption", speaker: "user", text: e.delta, append: true });
					}
					break;
				case "conversation.item.input_audio_transcription.completed": {
					const text = e.transcript ?? e.text;
					if (!userDelta && typeof text === "string") emit({ kind: "caption", speaker: "user", text, append: false });
					userDelta = false;
					break;
				}
				case "response.audio_transcript.delta":
				case "response.output_text.delta":
					if (typeof e.delta === "string" && e.delta) {
						assistantDelta = true;
						emit({ kind: "caption", speaker: "assistant", text: e.delta, append: true });
					}
					break;
				case "response.audio_transcript.done":
				case "response.output_text.done": {
					const text = e.transcript ?? e.text;
					if (!assistantDelta && typeof text === "string")
						emit({ kind: "caption", speaker: "assistant", text, append: false });
					assistantDelta = false;
					break;
				}
				case "response.output_audio.delta":
				case "response.audio.delta":
					if (typeof e.delta === "string" && e.delta) emit({ kind: "audio", data: e.delta });
					break;
				case "response.function_call_arguments.done": {
					const calls = doubao ? (e.items ?? []) : [e];
					const batch = new Map<string, string | undefined>();
					for (const f of calls) {
						if (f.name !== "send_task" || !f.call_id || !f.arguments || batches.has(f.call_id)) continue;
						const request = JSON.parse(f.arguments).request;
						batch.set(f.call_id, undefined);
						batches.set(f.call_id, batch);
						task(f.call_id, request);
					}
					break;
				}
			}
		},
		reply(id: string, text: string) {
			const batch = batches.get(id);
			if (!batch) return;
			batch.set(id, text);
			if ([...batch.values()].includes(undefined)) return;
			for (const key of batch.keys()) batches.delete(key);
			if (doubao)
				send({
					type: "conversation.item.create",
					items: [...batch].map(([call_id, text]) => ({
						call_id,
						role: "tool",
						content: [{ type: "input_text", text }],
					})),
				});
			else {
				send({ type: "conversation.item.create", item: { type: "function_call_output", call_id: id, output: text } });
				send({ type: "response.create" });
			}
		},
	};
}
