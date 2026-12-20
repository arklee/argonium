/**
 * Microphone capture for dictation (decisions D38): records 16-bit PCM, mono, 24 kHz and streams it to the backend's
 * `audio.*` methods. The backend may be remote, so all transcription happens there; this only records.
 */

import type { AgentClient } from "@argonium/shared";
import { toBase64 } from "./base64";
import { captureMeter, microphoneHint, prepareMicrophone } from "./microphone";

export function dictationHint(error: unknown) {
	// Older Gateways returned the generic service error on this path.
	if (error instanceof Error && /^(?:Transcription )?service returned HTTP 404\./i.test(error.message))
		return "dictation.endpointMissing";
	return microphoneHint(error);
}

const SAMPLE_RATE = 24_000;
/** Audio is sent in chunks of about this many milliseconds. */
const CHUNK_MS = 100;
/** Cap each `audio.append` payload (even byte count, well below backend's 1 MiB base64 limit). */
const MAX_APPEND_BYTES = 256 * 1024;

// Runs on the audio thread: converts each render quantum to Int16 and posts it to the main thread.
export const WORKLET = `
class ArgonPcmCapture extends AudioWorkletProcessor {
	process(inputs) {
		const channel = inputs[0] && inputs[0][0];
		if (channel) {
			const pcm = new Int16Array(channel.length);
			let peak = 0;
			for (let i = 0; i < channel.length; i++) {
				const s = Math.max(-1, Math.min(1, channel[i]));
				pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
				const a = s < 0 ? -s : s;
				if (a > peak) peak = a;
			}
			this.port.postMessage({ pcm, peak }, [pcm.buffer]);
		}
		return true;
	}
}
registerProcessor("argon-pcm-capture", ArgonPcmCapture);
`;

export interface Dictation {
	/** Stop recording and wait for the transcript. */
	finish(): Promise<string>;
	/** Stop recording and discard everything. */
	cancel(): void;
}

/** Bound even a hung permission prompt, stalled worklet or unanswered finish RPC. */
export function dictationDeadline(signal: AbortSignal, expire: () => void) {
	let timer: ReturnType<typeof setTimeout>;
	const clear = () => clearTimeout(timer);
	signal.addEventListener("abort", clear, { once: true });
	return (phase: "starting" | "recording" | "transcribing") => {
		clear();
		if (signal.aborted) return;
		// Gateway accepts up to five minutes of PCM and gives finish 52s.
		const ms = { starting: 30_000, recording: 300_000, transcribing: 60_000 };
		timer = setTimeout(expire, ms[phase]);
	};
}

// Neither a permission prompt nor Web Audio setup necessarily settles when
// the user cancels. Stop waiting; prepareMicrophone still owns late tracks.
async function waitForStartup<T>(signal: AbortSignal, ...pending: Promise<T>[]): Promise<T> {
	let abort!: () => void;
	const interrupted = new Promise<never>((_, reject) => {
		abort = () => reject(signal.reason);
	});
	signal.addEventListener("abort", abort);
	try {
		return await Promise.race([...pending, interrupted]);
	} finally {
		signal.removeEventListener("abort", abort);
	}
}

/**
 * Start recording. `onLevel` gets the input peak (0–1) about every chunk, for a level meter. Rejects when the
 * microphone is unavailable or denied, or the backend cannot start a stream.
 */
export async function startDictation(
	client: AgentClient,
	options: {
		signal?: AbortSignal;
		onHide?: () => void;
		language?: string;
		onLevel?: (peak: number) => void;
		onError?: (error: unknown) => void;
	} = {},
): Promise<Dictation> {
	const microphone = prepareMicrophone(options.signal, options.onHide);
	const { signal, consent } = microphone;
	if (consent) await waitForStartup(signal, consent);
	signal.throwIfAborted();
	// Ask the backend for a stream while the microphone opens: connecting to the provider takes about a second, and
	// people start talking as soon as they click. Audio recorded meanwhile is buffered and sent once the stream exists.
	const connection = client.connection;
	const requestedId = crypto.randomUUID();
	const opening = client.request("audio.start", { streamId: requestedId, language: options.language });
	let context: AudioContext | undefined;
	let source: MediaStreamAudioSourceNode | undefined;
	let node: AudioWorkletNode | undefined;
	const chunkBytes = (SAMPLE_RATE * 2 * CHUNK_MS) / 1000;
	let streamId: string | undefined;
	let pending: Uint8Array[] = [];
	let pendingBytes = 0;
	let peak = 0;
	let levelBytes = 0;
	let closed = false;
	let cancelled = false;
	let failed: unknown;
	let hasFailed = false;
	let inFlight: Promise<void> | undefined;
	let returned = false;

	// Local diagnostics only: distinguish a slow permission/device request from
	// Web Audio setup and a live track that hasn't delivered usable input yet.
	let track: MediaStreamTrack | undefined;
	let workletReady = false;
	let inputReady = false;
	const slowStart = setTimeout(() => {
		console.warn("[dictation] Still waiting for microphone input after 3s", {
			microphone: track?.readyState ?? "pending",
			muted: track?.muted,
			audioContext: context?.state,
			workletReady,
			connected: !!node,
		});
	}, 3000);

	const stop = () => {
		if (closed) return;
		closed = true;
		clearTimeout(slowStart);
		if (node) node.port.onmessage = null;
		source?.disconnect();
		node?.disconnect();
		microphone.stop();
		void context?.close().catch(() => undefined);
	};

	// Streams are scoped to the socket. Never queue a cancellation for a later connection.
	const cancelStream = (streamId: string) => {
		if (client.connection === connection) void client.request("audio.cancel", { streamId }).catch(() => undefined);
	};

	// One lifetime covers the permission prompt, recording and any pending transcription.
	const cancel = () => {
		if (cancelled) return;
		cancelled = true;
		signal.removeEventListener("abort", cancel);
		pending = [];
		pendingBytes = 0;
		stop();
		cancelStream(streamId ?? requestedId);
	};
	signal.addEventListener("abort", cancel);

	const takeBatch = (): Uint8Array => {
		const size = Math.min(pendingBytes, MAX_APPEND_BYTES);
		const chunk = new Uint8Array(size);
		let offset = 0;
		while (offset < size && pending.length > 0) {
			const head = pending[0]!;
			const need = size - offset;
			if (head.length <= need) {
				chunk.set(head, offset);
				offset += head.length;
				pending.shift();
			} else {
				chunk.set(head.subarray(0, need), offset);
				pending[0] = head.subarray(need);
				offset += need;
			}
		}
		pendingBytes -= offset;
		return chunk;
	};

	// Appends go out one at a time, coalescing any chunks buffered while the previous request was in flight.
	const drain = () => {
		if (inFlight || cancelled || hasFailed || streamId === undefined || pendingBytes === 0) return;
		if (client.connection !== connection) return cancel();
		const id = streamId;
		const data = toBase64(takeBatch());
		const current = client
			.request("audio.append", { streamId: id, data })
			.then(
				() => undefined,
				(error) => {
					if (!cancelled && !hasFailed) {
						hasFailed = true;
						failed = error;
						stop();
						options.onError?.(error);
					}
				},
			)
			.finally(() => {
				if (inFlight === current) inFlight = undefined;
				drain();
			});
		inFlight = current;
	};

	void opening.then(
		(res) => {
			if (cancelled) {
				// An older gateway can allocate its own ID instead.
				if (res.streamId !== requestedId) cancelStream(res.streamId);
				return;
			}
			streamId = res.streamId;
			drain();
		},
		(error) => {
			if (!cancelled && !hasFailed) {
				hasFailed = true;
				failed = error;
				if (returned) {
					stop();
					options.onError?.(error);
				}
			}
		},
	);

	let meter: ReturnType<typeof captureMeter>;
	try {
		// Prepare the audio graph while the device opens, not after it starts delivering samples.
		context = new AudioContext({ sampleRate: SAMPLE_RATE });
		const url = URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" }));
		// macOS WebKit can interrupt other apps' playback when enabling voice processing
		// (WebKit bugs 215965 and 294623). Dictation has no remote audio to cancel.
		const macWebKit =
			navigator.platform?.startsWith("Mac") && navigator.maxTouchPoints <= 1 && navigator.vendor?.startsWith("Apple");
		const capture = Promise.all([
			microphone
				.open({
					channelCount: 1,
					echoCancellation: !macWebKit,
					noiseSuppression: true,
					autoGainControl: true,
				})
				.then((media) => {
					track = media.getAudioTracks()[0];
					return media;
				}),
			context.audioWorklet.addModule(url).finally(() => {
				workletReady = true;
				URL.revokeObjectURL(url);
			}),
			context.state === "suspended" ? context.resume() : undefined,
		]);
		const [media] = await waitForStartup(
			signal,
			capture,
			opening.then(() => capture),
		);
		signal.throwIfAborted();
		if (hasFailed) throw failed;
		meter = captureMeter(track!, SAMPLE_RATE, (peak) => {
			if (!inputReady) {
				inputReady = true;
				clearTimeout(slowStart);
			}
			options.onLevel?.(peak);
		});
		source = context.createMediaStreamSource(media);
		node = new AudioWorkletNode(context, "argon-pcm-capture");
		// Keep the graph pulled even on WebViews that skip disconnected nodes.
		// The capture processor leaves the output silent.
		node.connect(context.destination);
		source.connect(node);
	} catch (error) {
		cancel();
		throw error;
	}

	node.port.onmessage = (event: MessageEvent<{ pcm: Int16Array; peak: number }>) => {
		if (closed || cancelled || hasFailed) return;
		const bytes = new Uint8Array(event.data.pcm.buffer);
		pending.push(bytes);
		pendingBytes += bytes.length;
		peak = Math.max(peak, event.data.peak);
		// Meter cadence must not depend on the upload backlog (or network latency).
		levelBytes += bytes.length;
		if (levelBytes >= chunkBytes) {
			meter(peak, levelBytes / 2);
			peak = 0;
			levelBytes = 0;
		}
		if (pendingBytes >= chunkBytes) drain();
	};

	returned = true;
	return {
		async finish() {
			if (closed) return "";
			stop();
			try {
				await opening.catch(() => undefined);
				drain();
				while (inFlight) await inFlight;
				if (cancelled || client.connection !== connection) return "";
				if (hasFailed || streamId === undefined) throw failed;
				const result = await client.request("audio.finish", { streamId });
				return cancelled || client.connection !== connection ? "" : result.text;
			} catch (error) {
				cancel();
				throw error;
			} finally {
				signal.removeEventListener("abort", cancel);
			}
		},
		cancel,
	};
}
