import { voiceCodec } from "@argonium/shared/live-codec";

// PCM providers can split a response at any sample. Keep at most one
// incomplete 40 ms frame and pad the final fragment if no more audio arrives.
export async function pcmBridge(signal: AbortSignal, send: (data: string) => void) {
	const { encoder, decoder } = await voiceCodec(signal);
	const frame = new Int16Array(960);
	let count = 0,
		timer: ReturnType<typeof setTimeout> | undefined;
	function reset() {
		clearTimeout(timer);
		count = 0;
	}
	function flush() {
		if (!count || signal.aborted) return;
		frame.fill(0, count);
		send(Buffer.from(encoder.encode(frame)).toString("base64"));
		count = 0;
	}
	signal.throwIfAborted();
	signal.addEventListener("abort", reset, { once: true });
	return {
		reset,
		decode(packet: Buffer) {
			const samples = decoder.decode(packet);
			return Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
		},
		encode(audio: string) {
			clearTimeout(timer);
			const bytes = Buffer.from(audio, "base64");
			for (let i = 0; i < bytes.length; i += 2) {
				frame[count++] = bytes.readInt16LE(i);
				if (count === frame.length) flush();
			}
			if (count) timer = setTimeout(flush, 60);
		},
	};
}
