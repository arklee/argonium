// The worklet owns the only path to the sender. No raw mic track bypasses
// the queue when the connection opens. The queue lives for one call only.
export const LIVE_BUFFER = `
class LiveBuffer extends AudioWorkletProcessor {
	constructor({ processorOptions: { pcm, paced } }) {
		super();
		this.queue = new Float32Array(sampleRate * 31);
		this.read = this.write = this.quiet = this.epoch = 0;
		this.paced = paced;
		this.packet = pcm ? new Int16Array(paced ? 480 : 1200) : null;
		this.count = 0;
		this.peak = this.samples = 0;
		this.leading = true;
		this.weight = this.sum = 0;
		this.port.onmessage = ({data}) => {
			if (data === "opus") {
				this.packet = new Int16Array(960);
				this.ready = true;
			} else if (data === "ready") this.ready = true;
			else {
				this.muted = data.muted;
				this.epoch = data.epoch;
				this.read = this.write = this.quiet = this.count = 0;
				this.peak = this.samples = 0;
				this.leading = true;
				this.weight = this.sum = 0;
				this.queue.fill(0);
				if (this.packet) this.packet.fill(0);
			}
		};
	}

	pack(sample) {
		const x = Math.max(-1, Math.min(1, sample));
		this.packet[this.count++] = x < 0 ? x * 32768 : x * 32767;
		if (this.count === this.packet.length) {
			this.port.postMessage({pcm: this.packet, epoch: this.epoch});
			this.count = 0;
		}
	}

	// After a WebRTC fallback the queue still contains native-rate audio.
	// Integrate each 24 kHz output interval across input samples, carrying
	// the fractional part across render quanta (e.g. at 44.1 kHz).
	packGateway(sample) {
		if (sampleRate === 24000) return this.pack(sample);
		let left = 24000;
		while (left > 0) {
			const weight = Math.min(left, sampleRate - this.weight);
			this.sum += weight * sample;
			this.weight += weight;
			left -= weight;
			if (this.weight === sampleRate) {
				this.pack(this.sum / sampleRate);
				this.weight = this.sum = 0;
			}
		}
	}

	process(inputs, outputs) {
		const input = inputs[0][0];
		if (!input || this.muted) return true;
		const q = this.queue;
		if (this.write - this.read + input.length > q.length) {
			this.port.postMessage("overflow");
			return false;
		}
		for (const x of input) {
			q[this.write++ % q.length] = x;
			this.peak = Math.max(this.peak, Math.abs(x));
		}
		// Only trim digital silence. Quiet speech during device gain ramp-up is still audio.
		if (this.peak > 0) this.leading = false;
		if (this.leading) this.read = Math.max(this.read, this.write - Math.round(sampleRate * 0.15));
		this.samples += input.length;
		if (this.samples >= sampleRate * 0.075) {
			this.port.postMessage({peak: this.peak, samples: this.samples, epoch: this.epoch});
			this.samples = this.peak = 0;
		}
		if (!this.ready) return true;
		this.leading = false;

		if (this.packet && !this.paced) {
			// PCM can catch up at twice the normal packet rate.
			const end = Math.min(this.write, this.read + input.length * 2);
			while (this.read < end) this.packGateway(q[this.read++ % q.length]);
			return true;
		}

		// WebRTC consumes exactly one render quantum. Keep pauses for turn
		// detection, skip excess silence and bound catch-up work per quantum.
		const out = outputs[0][0];
		let budget = out.length * 16;
		for (let i = 0; i < out.length; i++) {
			const limit = this.write - (out.length - i);
			while (budget > 0 && this.read < limit && this.quiet >= sampleRate * 0.35
				&& q[Math.floor(this.read) % q.length] === 0) {
				this.read = Math.floor(this.read) + 1;
				budget--;
			}
			const k = Math.floor(this.read);
			const x = q[k % q.length];
			const frac = this.read - k;
			const value = frac ? x + frac * (q[(k+1) % q.length] - x) : x;
			if (this.packet) this.pack(value);
			else out[i] = value;
			this.quiet = Math.abs(value) < 0.001 ? this.quiet + 1 : 0;
			// In continuous speech or background noise, gradually remove lag.
			this.read = Math.min(limit, this.read + 0.06) + 1;
		}
		return true;
	}
}
registerProcessor("argon-live-buffer", LiveBuffer);
`;
