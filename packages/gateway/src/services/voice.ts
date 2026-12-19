import { randomUUID } from "node:crypto";
import WebSocket from "ws";
import type { Handlers } from "../methods.ts";
import { type ClientConnection, RequestError } from "../server.ts";
import { type AiServices, chatgpt, type Target } from "./config.ts";
import { deadline, requestJson, ServiceHttpError } from "./http.ts";
import { recognition } from "./voice-cn.ts";

const error = (message = "Voice transcription failed. Check your account or try again.") =>
	new RequestError("bad_request", message);
const rate = 24000;
function wav(samples: Buffer) {
	const header = Buffer.alloc(44);
	header.write("RIFF");
	header.writeUInt32LE(36 + samples.length, 4);
	header.write("WAVEfmt ", 8);
	header.writeUInt32LE(16, 16);
	header.writeUInt16LE(1, 20);
	header.writeUInt16LE(1, 22);
	header.writeUInt32LE(16000, 24);
	header.writeUInt32LE(32000, 28);
	header.writeUInt16LE(2, 32);
	header.writeUInt16LE(16, 34);
	header.write("data", 36);
	header.writeUInt32LE(samples.length, 40);
	return Buffer.concat([header, samples]);
}
// Three 24 kHz samples span two 16 kHz samples. Keep any incomplete group across frames.
export function resampler() {
	let tail: Buffer = Buffer.alloc(0);
	return (chunk: Buffer) => {
		const input = tail.length ? Buffer.concat([tail, chunk]) : chunk;
		const n = Math.floor(input.length / 6);
		tail = Buffer.from(input.subarray(n * 6));
		const out = Buffer.alloc(n * 4);
		for (let i = 0; i < n; i++) {
			const a = input.readInt16LE(6 * i),
				b = input.readInt16LE(6 * i + 2),
				c = input.readInt16LE(6 * i + 4);
			out.writeInt16LE(Math.round((2 * a + b) / 3), 4 * i);
			out.writeInt16LE(Math.round((b + 2 * c) / 3), 4 * i + 2);
		}
		return out;
	};
}

interface Recorder {
	append(chunk: Buffer): void;
	finish(): Promise<string>;
}
function upload(t: Target, signal: AbortSignal, language?: string): Recorder {
	const buffers: Buffer[] = [];
	const convert = resampler();
	return {
		append(chunk) {
			buffers.push(convert(chunk));
		},
		async finish() {
			const data = new FormData();
			data.append(
				"file",
				new Blob([new Uint8Array(wav(Buffer.concat(buffers)))], { type: "audio/wav" }),
				"dictation.wav",
			);
			data.append(
				"model",
				t.model ?? (t.provider?.type === "groq" ? "whisper-large-v3-turbo" : "gpt-4o-mini-transcribe"),
			);
			if (language) data.append("language", language);
			const url = t.url?.endsWith("/audio/transcriptions") ? t.url : `${t.url}/audio/transcriptions`;
			const result = await requestJson(url, t.headers, data, deadline(50000, signal), 512 * 1024).catch((e) => {
				if (e instanceof ServiceHttpError && e.status === 404)
					throw new RequestError(
						"not_found",
						"Transcription service returned HTTP 404. Check support for /audio/transcriptions and the selected model, or choose another dictation source.",
					);
				throw e;
			});
			if (!result || typeof result !== "object" || !("text" in result) || typeof result.text !== "string")
				throw error();
			return result.text;
		},
	};
}

async function realtime(
	Socket: typeof WebSocket,
	t: Target,
	signal: AbortSignal,
	language?: string,
): Promise<Recorder> {
	const xai = t.provider?.type === "xai",
		google = t.provider?.type === "google";
	const cn = recognition(t);
	const url =
		cn?.url ??
		new URL(
			xai
				? "wss://api.x.ai/v1/stt?sample_rate=16000&encoding=pcm&interim_results=true&endpointing=400"
				: google
					? "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
					: "wss://api.openai.com/v1/realtime?intent=transcription",
		);
	if (xai && language) url.searchParams.set("language", language);
	if (google) url.searchParams.set("key", t.key);
	const socket = new Socket(url, {
		headers: cn?.headers ?? (google ? {} : { ...t.headers, "x-session-id": randomUUID() }),
		maxPayload: 128 * 1024,
		handshakeTimeout: 10000,
	});
	const send = (event: object) => socket.send(JSON.stringify(event));
	const convert = resampler();
	let done = false,
		finishing = false,
		started = false,
		segments = "";
	let accept!: (text: string) => void, reject!: (e: Error) => void;
	const transcript = new Promise<string>((ok, no) => {
		accept = ok;
		reject = no;
	});
	void transcript.catch(() => {});
	await new Promise<void>((ready, failed) => {
		const fail = () => {
			if (done) return;
			done = true;
			failed(error());
			reject(error());
			socket.terminate();
		};
		const timer = setTimeout(fail, 15000);
		const open = () => {
			clearTimeout(timer);
			ready();
		};
		socket.on("error", fail).on("close", () => {
			clearTimeout(timer);
			fail();
		});
		signal.addEventListener("abort", fail, { once: true });
		socket.on("open", () => {
			if (cn) socket.send(cn.open());
			else if (google)
				send({
					setup: {
						model: "models/gemini-3.5-transcribe-live",
						generationConfig: { responseModalities: ["TEXT"] },
						inputAudioTranscription: {},
						realtimeInputConfig: { automaticActivityDetection: { disabled: true } },
					},
				});
			else if (!xai) {
				send({
					type: "session.update",
					session: {
						type: "transcription",
						audio: {
							input: {
								format: { type: "audio/pcm", rate },
								noise_reduction: { type: "near_field" },
								transcription: { model: "gpt-4o-mini-transcribe", language },
								turn_detection: null,
							},
						},
					},
				});
				open();
			}
		});
		socket.on("message", (raw) => {
			try {
				if (cn) {
					const event = cn.read(Buffer.isBuffer(raw) ? raw : Buffer.from(raw.toString()));
					if (event.ready) open();
					if (finishing && event.final !== undefined) {
						done = true;
						accept(event.final);
						socket.close();
					}
					return;
				}
				const m = JSON.parse(raw.toString());
				if (m.error || m.type === "error" || m.type?.endsWith(".failed")) return fail();
				if (m.type === "transcript.created" || m.setupComplete) open();
				let result: unknown;
				if (xai) {
					if (m.type === "transcript.partial" && m.is_final) segments += ` ${m.text}`;
					if (m.type === "transcript.done") result = m.text?.trim() || segments;
				} else if (google) {
					const part = m.serverContent?.inputTranscription;
					if (part) {
						segments += ` ${part.text ?? ""}`;
						if (finishing) result = segments;
					}
				} else if (m.type?.endsWith("input_audio_transcription.completed")) result = m.transcript;
				if (segments.length > 65536) return fail();
				if (finishing && typeof result === "string") {
					done = true;
					accept(result);
					socket.close();
				}
			} catch {
				fail();
			}
		});
	});
	return {
		append(pcm) {
			if (done || socket.readyState !== Socket.OPEN || socket.bufferedAmount > 1024 * 1024) throw error();
			if (cn) {
				for (const frame of cn.audio(convert(pcm))) socket.send(frame);
			} else if (xai) socket.send(convert(pcm));
			else if (google) {
				if (!started) send({ realtimeInput: { activityStart: {} } });
				send({ realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: convert(pcm).toString("base64") } } });
			} else send({ type: "input_audio_buffer.append", audio: pcm.toString("base64") });
			started = true;
		},
		finish() {
			if (done) throw error();
			finishing = true;
			if (cn) socket.send(cn.finish());
			else
				send(
					google ? { realtimeInput: { activityEnd: {} } } : { type: xai ? "audio.done" : "input_audio_buffer.commit" },
				);
			return transcript;
		},
	};
}

interface Stream {
	id: string;
	controller: AbortController;
	timer: NodeJS.Timeout;
	recorder?: Recorder;
	bytes: number;
	limit: number;
	finishing: boolean;
}
export function audioHandlers(services: AiServices, Socket = WebSocket): Handlers {
	const clients = new WeakSet<ClientConnection>();
	const active = new Map<ClientConnection, Stream>();
	function stop(client: ClientConnection, id?: string) {
		const s = active.get(client);
		if (!s || (id !== undefined && id !== s.id)) return;
		active.delete(client);
		clearTimeout(s.timer);
		s.controller.abort();
	}
	function get(client: ClientConnection, id: string) {
		const s = active.get(client);
		if (!s?.recorder || s.id !== id || s.finishing) throw error("Recording is no longer active.");
		return s;
	}
	return {
		"audio.transcriptionStatus": async () => ({
			enabled: services.configFor("voice").enabled,
			available: !!(await services.route("voice")),
		}),
		"audio.start": async ({ language, streamId }, client) => {
			if (active.has(client) || active.size >= 16) throw error("A recording is already active or the gateway is busy.");
			if (language !== undefined && (typeof language !== "string" || !/^[a-z]{2}$/i.test(language)))
				throw error("Invalid language.");
			if (!clients.has(client)) {
				clients.add(client);
				client.onClose(() => stop(client));
			}
			const id = streamId ?? randomUUID();
			if (typeof id !== "string" || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id))
				throw error("Invalid recording ID.");
			const controller = new AbortController();
			const s: Stream = {
				id,
				controller,
				timer: setTimeout(() => stop(client, id), 6 * 60_000).unref(),
				bytes: 0,
				limit: rate * 2 * 300,
				finishing: false,
			};
			active.set(client, s);
			try {
				const t = await services.target("voice");
				if (controller.signal.aborted) throw error();
				if (t.id === "zhipu") s.limit = rate * 2 * 30;
				s.recorder =
					t.id === "qwen-voice" ||
					t.id === "doubao-voice" ||
					(t.provider && (chatgpt(t.provider) || t.provider.type === "google" || t.provider.type === "xai"))
						? await realtime(Socket, t, controller.signal, language)
						: upload(t, controller.signal, language);
				if (controller.signal.aborted) throw error();
				return { streamId: id };
			} catch (e) {
				if (active.get(client) === s) stop(client, id);
				throw e instanceof RequestError ? e : error();
			}
		},
		"audio.append": ({ streamId, data }, client) => {
			const s = get(client, streamId);
			try {
				if (typeof data !== "string" || !data.length || data.length > 512 * 1024) throw error("Invalid audio chunk.");
				const bytes = Buffer.from(data, "base64");
				if (bytes.length % 2 || bytes.toString("base64") !== data) throw error("Invalid PCM audio.");
				s.bytes += bytes.length;
				if (s.bytes > s.limit) throw error(`Recording exceeds ${s.limit / (2 * rate)} seconds.`);
				s.recorder!.append(bytes);
				return {};
			} catch (e) {
				stop(client, streamId);
				throw e instanceof RequestError ? e : error();
			}
		},
		"audio.finish": async ({ streamId }, client) => {
			const s = get(client, streamId);
			s.finishing = true;
			clearTimeout(s.timer);
			s.timer = setTimeout(() => stop(client, streamId), 52000).unref();
			try {
				const text = s.bytes < 4800 ? "" : await s.recorder!.finish();
				if (s.controller.signal.aborted || text.length > 65536) throw error();
				return { text: text.trim() };
			} catch (e) {
				throw e instanceof RequestError ? e : error();
			} finally {
				if (active.get(client) === s) stop(client, streamId);
			}
		},
		"audio.cancel": ({ streamId }, client) => {
			if (typeof streamId === "string") stop(client, streamId);
			return {};
		},
	};
}
