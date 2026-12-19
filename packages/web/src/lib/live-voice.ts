import type { AgentClient, MethodResult, SessionEvent } from "@argonium/shared";
import { toBase64 } from "./base64";
import { LIVE_BUFFER } from "./live-buffer";
import { preferGateway, rememberRoute, tryDirect, type VoiceRoute } from "./live-route";
import { captureMeter, prepareMicrophone } from "./microphone";
export type VoiceSource = MethodResult<"audio.liveSources">[number];
type Task = (id: string, text: string) => void;
type Reply = (id: string, text: string) => void;
export type VoiceOptions = {
	device?: string;
	route?: VoiceRoute;
	local?: boolean;
	connected?: (route: "direct" | "gateway") => void;
	capturing?: (track: MediaStreamTrack, mute: (value: boolean) => void) => void;
	onLevel?: (peak: number) => void;
	caption?: (speaker: "user" | "assistant", text: string, append: boolean) => void;
	confirm?: (text: string, steering: boolean, decide: (yes: boolean) => void) => void;
	submitted?: (text: string, steering: boolean) => void;
	canSteer?: () => boolean;
};
export function handoff(
	client: AgentClient,
	sessionId: string,
	signal: AbortSignal,
	allow: boolean,
	idle: () => boolean,
	reply: Reply,
	busy: (value: boolean) => void,
	options: VoiceOptions = {},
): Task {
	const seen = new Set<string>();
	let active = false,
		reviewing = false;
	let steer: Task | undefined;
	return (id, text) => {
		if (signal.aborted || !id || seen.has(id)) return;
		seen.add(id);
		if (!allow) return reply(id, "Task delegation is off. Ask the user to enable it before starting the next call.");
		const blocked = () => reply(id, "The agent is busy. The request was not sent. Ask again later.");
		if (reviewing || (active ? !steer || !options.canSteer?.() : !idle())) return blocked();
		if (!text.trim() || text.length > 16384) return reply(id, "Invalid request. Nothing was submitted.");
		const continuation = steer;
		const decide = (yes: boolean) => {
			if (signal.aborted) return;
			reviewing = false;
			if (!yes) return reply(id, "The user declined this task. Do not submit it again.");
			if (continuation) {
				if (continuation !== steer || !options.canSteer?.()) return blocked();
				return continuation(id, text);
			}
			if (active || !idle()) return blocked();
			submit(id, text);
		};
		if (options.confirm) {
			reviewing = true;
			options.confirm(text, !!continuation, decide);
		} else decide(true);
	};
	function submit(id: string, text: string) {
		active = true;
		busy(true);
		// Mark voice turns as plain text so a delegated slash command cannot trigger a client command.
		const prompt = `[Voice] ${text.trim()}`;
		const expected = new Set<string>();
		let matched = false,
			finished = false,
			last = "",
			accepted = false,
			settled: string | undefined;
		const finish = (result: string) => {
			if (finished) return;
			finished = true;
			off();
			clearTimeout(timer);
			active = false;
			steer = undefined;
			signal.removeEventListener("abort", cancel);
			if (!signal.aborted) {
				busy(false);
				reply(id, result.slice(0, 4000));
			}
		};
		const cancel = () => finish("");
		const timer = setTimeout(() => finish("No final result yet. Check the session; do not resubmit."), 10 * 60_000);
		const event = (e: SessionEvent) => {
			if (e.type === "reset")
				return finish("The session was reloaded. Check the conversation for results. Do not retry.");
			if (e.type === "item_added" && e.item.kind === "user") {
				if (matched && expected.delete(e.item.text)) {
					last = "";
					return;
				}
				if (matched || e.item.text !== prompt) return finish("Session changed. Check the conversation for the result.");
				matched = true;
				steer = (requestId, description) => {
					const update = `[Voice] ${description.trim()}`;
					if (expected.size) {
						reply(requestId, "A previous update is still queued. Please wait.");
						return;
					}
					expected.add(update);
					void client
						.request("sessions.prompt", {
							sessionId,
							clientMessageId: crypto.randomUUID(),
							text: update,
							streamingBehavior: "steer",
						})
						.then(
							({ disposition }) => {
								if (signal.aborted) return;
								if (!finished) options.submitted?.(description, true);
								reply(
									requestId,
									disposition === "queued"
										? "Update queued for the active coding task. Wait for the final result."
										: "Update submitted separately. Check the session for its result.",
								);
							},
							() => {
								expected.delete(update);
								if (!signal.aborted) reply(requestId, "Update delivery uncertain. Check the session, do not retry.");
							},
						);
				};
			}
			if (!matched) return;
			if ((e.type === "item_replaced" || e.type === "item_added") && e.item.kind === "assistant" && !e.item.streaming)
				last = e.item.blocks
					.flatMap((b) => (b.type === "text" ? [b.text] : []))
					.join("\n")
					.trim();
			if (e.type === "run_settled") {
				settled = e.aborted
					? "Task stopped."
					: e.outcome === "error"
						? "Task failed. Check the session."
						: last || "Turn ended without a text response.";
				if (accepted) finish(settled);
			}
		};
		const off = client.onSessionEvent((e) => {
			if (e.sessionId === sessionId) event(e.event);
		});
		signal.addEventListener("abort", cancel, { once: true });
		void client.request("sessions.prompt", { sessionId, clientMessageId: crypto.randomUUID(), text: prompt }).then(
			({ disposition }) => {
				if (disposition !== "started") return finish("Check the conversation for status. Do not submit again.");
				accepted = true;
				if (!finished) options.submitted?.(text, false);
				if (settled) finish(settled);
			},
			() => finish("Submission uncertain. Check the conversation before retrying."),
		);
	}
}
export async function startLive(
	client: AgentClient,
	source: VoiceSource,
	sessionId: string,
	controller: AbortController,
	allow: boolean,
	idle: () => boolean,
	busy: (v: boolean) => void,
	fail: (err: unknown) => void,
	options: VoiceOptions = {},
) {
	const { signal } = controller;
	const clean = (fn: () => void) => {
		if (signal.aborted) fn();
		else signal.addEventListener("abort", fn, { once: true });
	};
	const die = (err: unknown) => {
		if (!signal.aborted) fail(err);
	};
	const offline = () => die(new Error("Voice disconnected"));
	clean(
		client.onConnectionChange((state) => {
			if (state.status !== "connected") offline();
		}),
	);
	window.addEventListener("pagehide", () => controller.abort(), { signal });
	const route = options.route ?? "direct";
	const fallback = source.transport === "webrtc" && route === "auto" && !!source.gatewayOpus;
	const cached = fallback && !options.local && preferGateway(client, source.id);
	const canOffer =
		typeof RTCPeerConnection === "function" &&
		typeof AudioContext !== "undefined" &&
		typeof AudioContext.prototype.createMediaStreamDestination === "function";
	const pcm = source.transport !== "webrtc" || route === "gateway" || cached || (fallback && !canOffer);
	if (!pcm && !canOffer) throw new Error("WebRTC unavailable. Choose automatic routing with a compatible Gateway.");
	if (route === "gateway" && source.transport === "webrtc" && !source.gatewayOpus)
		throw new Error("Update Gateway to use voice forwarding");
	const microphone = prepareMicrophone(signal, () => controller.abort());
	if (microphone.consent) await microphone.consent;
	signal.throwIfAborted();
	const timeout = setTimeout(() => die(new Error("Voice connection timed out")), 30000);
	clean(() => clearTimeout(timeout));
	// Only a call already routed through the Gateway needs a fixed-rate context.
	const context = new AudioContext(pcm ? { sampleRate: 24000 } : {});
	clean(() => void context.close());
	const url = URL.createObjectURL(new Blob([LIVE_BUFFER], { type: "text/javascript" }));
	const capture = microphone.open({
		...(options.device ? { deviceId: { exact: options.device } } : {}),
		channelCount: 1,
		echoCancellation: true,
		noiseSuppression: true,
	});
	const [stream] = await Promise.all([
		capture,
		context.audioWorklet.addModule(url).finally(() => URL.revokeObjectURL(url)),
		context.resume(),
	]);
	signal.throwIfAborted();
	const mic = stream.getAudioTracks()[0]!;
	mic.onended = offline;
	const paced = source.id === "doubao-voice";
	let syncMute: (() => void) | undefined;
	const node = new AudioWorkletNode(context, "argon-live-buffer", {
		processorOptions: { pcm, paced },
		channelCount: 1,
		channelCountMode: "explicit",
		outputChannelCount: [1],
	});
	const input = context.createMediaStreamSource(stream);
	let uplink: MediaStreamAudioDestinationNode | undefined;
	if (!pcm) {
		try {
			uplink = context.createMediaStreamDestination();
		} catch (error) {
			if (!fallback) throw error;
		}
	}
	const sender = uplink?.stream.getAudioTracks()[0];
	let epoch = 0;
	const meter = captureMeter(mic, context.sampleRate, options.onLevel);
	let sendPacket: ((pcm: Int16Array) => void) | undefined;
	node.onprocessorerror = offline;
	node.port.onmessage = ({ data }) => {
		if (signal.aborted) return;
		if (data === "overflow") return offline();
		if (data.epoch !== epoch || !mic.enabled) return;
		if (data.peak !== undefined) meter(data.peak, data.samples);
		else sendPacket?.(data.pcm);
	};
	clean(() => {
		sender?.stop();
		input.disconnect();
		node.disconnect();
		node.port.close();
	});
	node.connect(uplink ?? context.destination);
	input.connect(node);
	options.capturing?.(mic, (muted) => {
		mic.enabled = !muted;
		if (sender) sender.enabled = !muted;
		node.port.postMessage({ muted, epoch: ++epoch });
		syncMute?.();
	});
	signal.throwIfAborted();
	const task = (reply: Reply) => handoff(client, sessionId, signal, allow, idle, reply, busy, options);
	// On loopback, the Gateway normally reaches the same network. Never open
	// another provider session just because the original handshake was slow.
	const retry = !fallback ? "never" : options.local ? "before-offer" : "until-connected";
	const direct =
		uplink && (await tryDirect(client, source.id, uplink.stream, signal, retry, options.caption, task, die));
	signal.throwIfAborted();
	const opus = !direct && source.gatewayOpus;
	if (!direct) {
		if (uplink) {
			sender?.stop();
			node.disconnect();
			node.connect(context.destination);
		}
		const codec = opus ? await (await import("@argonium/shared/live-codec")).voiceCodec(signal) : undefined;
		signal.throwIfAborted();
		const callId = crypto.randomUUID();
		const playing = new Set<AudioBufferSourceNode>();
		let next = 0;
		const delegate = task((id, text) => {
			void client.request("audio.liveSend", { callId, frame: { kind: "result", id, text } }).catch(die);
		});
		clean(
			client.onGlobalEvent((e) => {
				if (e.type !== "live_voice" || e.callId !== callId) return;
				const f = e.frame;
				if (f.kind === "caption") return options.caption?.(f.speaker, f.text, f.append);
				if (f.kind === "closed") return die(new Error("Voice disconnected"));
				if (f.kind === "task") return delegate(f.id, f.text);
				if (f.kind === "interrupt") {
					for (const node of playing) node.stop();
					next = 0;
					return;
				}
				if (f.kind !== "audio") return;
				try {
					const bytes = Uint8Array.from(atob(f.data), (c) => c.charCodeAt(0));
					const pcm = codec ? codec.decoder.decode(bytes) : new Int16Array(bytes.buffer);
					const buffer = context.createBuffer(1, pcm.length, 24000);
					const channel = buffer.getChannelData(0);
					for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i]! / 32768;
					const node = context.createBufferSource();
					node.buffer = buffer;
					node.connect(context.destination);
					// Add a small jitter buffer only when playback has run dry.
					if (next < context.currentTime) next = context.currentTime + (opus ? 0.06 : 0);
					node.start(next);
					next += buffer.duration;
					playing.add(node);
					node.onended = () => playing.delete(node);
				} catch (err) {
					die(err);
				}
			}),
		);
		let pending = 0;
		sendPacket = (packet) => {
			if (++pending > 60) return die(new Error("Audio connection stalled"));
			let audio: string;
			try {
				audio = toBase64(codec ? codec.encoder.encode(packet) : new Uint8Array(packet.buffer));
			} catch (e) {
				return die(e);
			}
			void client
				.request("audio.liveSend", { callId, frame: { kind: "audio", data: audio } })
				.then(() => pending--, die);
		};
		clean(() => void client.request("audio.liveStop", { callId }).catch(() => {}));
		try {
			await client.request("audio.liveStart", { callId, source: source.id, codec: opus ? "opus" : undefined });
		} catch (e) {
			if (cached) rememberRoute(client, source.id, false);
			throw e;
		}
		if (paced && !signal.aborted) {
			syncMute = () =>
				void client.request("audio.liveSend", { callId, frame: { kind: "mute", muted: !mic.enabled } }).catch(die);
			if (!mic.enabled) syncMute();
		}
	}
	clearTimeout(timeout);
	signal.throwIfAborted();
	if (source.transport === "webrtc" && !options.local && !cached && route !== "gateway")
		rememberRoute(client, source.id, !direct);
	node.port.postMessage(opus ? "opus" : "ready");
	options.connected?.(direct ? "direct" : "gateway");
	return mic;
}
