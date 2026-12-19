import { Application, createDecoder, createEncoder } from "libopus-wasm";

export async function voiceCodec(signal: AbortSignal) {
	signal.throwIfAborted();
	const encoder = await createEncoder({
		sampleRate: 24000,
		channels: 1,
		frameSize: 960,
		bitrate: 24000,
		application: Application.Voip,
	});
	const decoder = await createDecoder({ sampleRate: 24000, channels: 1 }).catch((e) => {
		encoder.free();
		throw e;
	});
	const close = () => {
		encoder.free();
		decoder.free();
	};
	if (signal.aborted) close();
	signal.throwIfAborted();
	signal.addEventListener("abort", close, { once: true });
	return { encoder, decoder };
}
