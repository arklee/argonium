import type { LiveVoiceFrame } from "@argonium/shared";
import WebSocket from "ws";
import type { Handlers } from "../methods.ts";
import { type ClientConnection, RequestError } from "../server.ts";
import { type AiServices, chatgpt, type Target } from "./config.ts";
import { cnLive } from "./live-cn.ts";
import { resampler } from "./voice.ts";

const schema = {
	type: "object",
	properties: { request: { type: "string" } },
	required: ["request"],
	additionalProperties: false,
};
const tool = {
	name: "send_task",
	description: "Ask the coding agent to perform the user's task, preserving constraints.",
};
function setup(google: boolean, instructions: string) {
	const format = { type: "audio/pcm", rate: 24000 };
	if (google)
		return {
			setup: {
				model: "models/gemini-4-live",
				generationConfig: { responseModalities: ["AUDIO"] },
				inputAudioTranscription: {},
				outputAudioTranscription: {},
				systemInstruction: { parts: [{ text: instructions }] },
				tools: [{ functionDeclarations: [{ ...tool, parametersJsonSchema: schema, behavior: "NON_BLOCKING" }] }],
			},
		};
	return {
		type: "session.update",
		session: {
			instructions,
			voice: "eve",
			tools: [{ type: "function", ...tool, parameters: schema }],
			tool_choice: "auto",
			turn_detection: { type: "server_vad" },
			audio: { input: { format }, output: { format } },
		},
	};
}
const error = () => new RequestError("bad_request", "Voice connection failed. Check model access and credentials.");
type Call = {
	id: string;
	close: () => void;
	send: (frame: object) => void;
	google: boolean;
	cn?: ReturnType<typeof cnLive>;
	convert: ReturnType<typeof resampler>;
	tasks: Set<string>;
	peer?: Awaited<ReturnType<typeof import("./live-peer.ts").openPeer>>;
	opus?: Awaited<ReturnType<typeof import("./live-opus.ts").pcmBridge>>;
};
export function pcmHandlers(
	services: AiServices,
	instructions: string,
	Socket = WebSocket,
	exchange?: (t: Target, offer: string, signal: AbortSignal) => Promise<string>,
): Handlers {
	const calls = new WeakMap<ClientConnection, Call>();
	const watched = new WeakSet<ClientConnection>();
	return {
		"audio.liveStart": async ({ source, callId, codec }, client) => {
			if (
				typeof source !== "string" ||
				typeof callId !== "string" ||
				!/^[-a-f0-9]{36}$/i.test(callId) ||
				calls.has(client)
			)
				throw error();
			let resolve!: () => void, reject!: (error: Error) => void;
			const promise = new Promise<void>((ok, fail) => {
				resolve = ok;
				reject = fail;
			});
			const ready = { promise, resolve, reject };
			void ready.promise.catch(() => {});
			let socket: WebSocket | undefined,
				connected = false;
			const controller = new AbortController();
			const { signal } = controller;
			const deliver = (frame: LiveVoiceFrame) =>
				client.send({ kind: "global_event", event: { type: "live_voice", callId, frame } });
			const emit = (frame: LiveVoiceFrame) => {
				if (signal.aborted) return;
				if (frame.kind === "audio" && call.opus) return call.opus.encode(frame.data);
				if (frame.kind === "interrupt") call.opus?.reset();
				if (frame.kind === "task") {
					if (call.tasks.has(frame.id)) return;
					call.tasks.add(frame.id);
				}
				deliver(frame);
			};
			const close = () => {
				if (calls.get(client) !== call) return;
				calls.delete(client);
				controller.abort();
				clearTimeout(timer);
				socket?.terminate();
				ready.reject(error());
				if (connected) deliver({ kind: "closed" });
			};
			const send = (frame: object) => {
				if (socket?.readyState !== Socket.OPEN || socket.bufferedAmount > 256 * 1024) {
					close();
					throw error();
				}
				socket.send(JSON.stringify(frame));
			};
			const call: Call = { id: callId, send, close, google: false, convert: resampler(), tasks: new Set() };
			calls.set(client, call);
			const timer = setTimeout(close, 20000).unref();
			if (!watched.has(client)) {
				watched.add(client);
				client.onClose(() => calls.get(client)?.close());
			}
			try {
				const t = await services.liveTarget(source);
				const google = t.provider?.type === "google";
				call.google = google;
				signal.throwIfAborted();
				if (t.provider && (chatgpt(t.provider) || t.provider.type === "openai")) {
					if (codec !== "opus" || !exchange) throw error();
					const { openPeer } = await import("./live-peer.ts");
					call.peer = await openPeer(signal, (offer) => exchange(t, offer, signal), emit, close);
					signal.throwIfAborted();
					clearTimeout(timer);
					connected = true;
					ready.resolve();
					return {};
				}
				const cn = cnLive(t, instructions, { ...tool, parameters: schema }, signal, send, close, emit, task);
				call.cn = cn;
				if (!cn && !google && t.provider?.type !== "xai") throw error();
				if (codec === "opus") {
					const { pcmBridge } = await import("./live-opus.ts");
					call.opus = await pcmBridge(signal, (data) => deliver({ kind: "audio", data }));
					signal.throwIfAborted();
				}
				const url =
					cn?.url ??
					new URL(
						google
							? "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent"
							: "wss://api.x.ai/v1/realtime?model=grok-voice-latest",
					);
				if (google) url.searchParams.set("key", t.key);
				socket = new Socket(url, {
					headers: cn?.headers ?? (google ? {} : { Authorization: `Bearer ${t.key}` }),
					handshakeTimeout: 15000,
					maxPayload: 4 * 1024 * 1024,
				});
				socket.on("error", close).on("close", close);
				socket.on("open", () => {
					try {
						if (cn) cn.open();
						else send(setup(google, `${instructions} Use send_task for delegation.`));
					} catch {
						close();
					}
				});
				function task(id: unknown, text: unknown) {
					if (typeof id !== "string" || !id || typeof text !== "string" || !text.trim() || text.length > 16384)
						throw error();
					emit({ kind: "task", id, text });
				}
				socket.on("message", (data) => {
					if (calls.get(client) !== call) return;
					try {
						const e = JSON.parse(data.toString());
						if (e.error || e.type === "error") return close();
						if (cn ? !connected && cn.handshake(e.type) : google ? e.setupComplete : e.type === "session.updated") {
							clearTimeout(timer);
							connected = true;
							ready.resolve();
							return;
						}
						if (!connected) return;
						if (cn) return cn.receive(e);
						const input = google
							? e.serverContent?.inputTranscription?.text
							: e.type === "conversation.item.input_audio_transcription.completed"
								? e.transcript
								: null;
						const output = google
							? e.serverContent?.outputTranscription?.text
							: e.type === "response.output_audio_transcript.done"
								? e.transcript
								: null;
						if (typeof input === "string") emit({ kind: "caption", speaker: "user", text: input, append: google });
						if (typeof output === "string")
							emit({ kind: "caption", speaker: "assistant", text: output, append: google });
						if (e.serverContent?.interrupted || e.type === "input_audio_buffer.speech_started")
							emit({ kind: "interrupt" });
						if (google) {
							for (const p of e.serverContent?.modelTurn?.parts ?? [])
								if (typeof p.inlineData?.data === "string") emit({ kind: "audio", data: p.inlineData.data });
							for (const f of e.toolCall?.functionCalls ?? []) if (f.name === "send_task") task(f.id, f.args?.request);
						} else {
							if (e.type === "response.output_audio.delta" && typeof e.delta === "string")
								emit({ kind: "audio", data: e.delta });
							if (e.type === "response.function_call_arguments.done" && e.name === "send_task")
								task(e.call_id, JSON.parse(e.arguments).request);
						}
					} catch {
						close();
					}
				});
				await ready.promise;
				return {};
			} catch {
				close();
				throw error();
			}
		},
		"audio.liveSend": ({ callId, frame }, client) => {
			const c = calls.get(client);
			if (!c || c.id !== callId) throw error();
			if (frame?.kind === "mute" && c.cn && typeof frame.muted === "boolean") {
				c.cn.mute(frame.muted);
				return {};
			}
			if (frame?.kind === "audio" && typeof frame.data === "string" && frame.data.length <= 32768) {
				const packet = Buffer.from(frame.data, "base64");
				if (!packet.length || packet.toString("base64") !== frame.data) throw error();
				if ((c.peer || c.opus) && packet.length > 1275) throw error();
				if (c.peer) {
					c.peer.audio(packet);
					return {};
				}
				const pcm = c.opus ? c.opus.decode(packet) : packet;
				if (!pcm.length || pcm.length % 2) throw error();
				if (c.cn) {
					c.cn.audio(c.convert(pcm));
					return {};
				}
				c.send(
					c.google
						? {
								realtimeInput: { audio: { mimeType: "audio/pcm;rate=16000", data: c.convert(pcm).toString("base64") } },
							}
						: { type: "input_audio_buffer.append", audio: pcm.toString("base64") },
				);
			} else if (
				frame?.kind === "result" &&
				typeof frame.text === "string" &&
				frame.text.length <= 8192 &&
				c.tasks.delete(frame.id)
			) {
				if (c.cn) c.cn.reply(frame.id, frame.text);
				else if (c.peer) c.peer.reply(frame.id, frame.text);
				else if (c.google)
					c.send({
						toolResponse: {
							functionResponses: [
								{ id: frame.id, name: "send_task", response: { result: frame.text }, scheduling: "WHEN_IDLE" },
							],
						},
					});
				else {
					c.send({
						type: "conversation.item.create",
						item: { type: "function_call_output", call_id: frame.id, output: frame.text },
					});
					c.send({ type: "response.create" });
				}
			} else throw error();
			return {};
		},
		"audio.liveStop": ({ callId }, client) => {
			const c = calls.get(client);
			if (c?.id === callId) c?.close();
			return {};
		},
	};
}
