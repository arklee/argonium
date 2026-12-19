import { expect, it } from "vitest";
import { LIVE_BUFFER } from "./live-buffer";

function worklet(pcm = false, paced = false, rate = 24000) {
	const packets: number[] = [];
	const levels: number[] = [];
	class Processor {
		port = {
			onmessage: (_event: { data: unknown }) => {},
			postMessage: (data: { pcm: Int16Array } | { peak: number }) =>
				"peak" in data ? levels.push(data.peak) : packets.push(...data.pcm),
		};
	}
	// Run the exact source loaded via the AudioWorklet blob, without a sound device.
	const BufferClass = new Function(
		"AudioWorkletProcessor",
		"sampleRate",
		"registerProcessor",
		`${LIVE_BUFFER}\nreturn LiveBuffer;`,
	)(Processor, rate, () => {});
	const node = new BufferClass({ processorOptions: { pcm, paced } });
	return {
		packets,
		levels,
		send: (data: unknown) => node.port.onmessage({ data }),
		render(value: number, length = 128) {
			const out = new Float32Array(length);
			node.process([[new Float32Array(length).fill(value)]], [[out]]);
			return out;
		},
	};
}

it("meters the queued input before connecting and preserves a quiet first second on WebRTC", () => {
	const w = worklet();
	for (let i = 0; i < 200; i++) w.render(0.0005);
	expect(w.levels[0]).toBeCloseTo(0.0005, 6);
	w.send("ready");
	for (let i = 0; i < 185; i++) expect(w.render(0.5)[0]).toBeCloseTo(0.0005, 6);
});

it("keeps the first second at low gain when the gateway handshake is slow", () => {
	const w = worklet(true);
	for (let i = 0; i < 20; i++) w.render(0.0005, 1200);
	expect(w.packets).toHaveLength(0);
	w.send("ready");
	for (let i = 0; i < 11; i++) w.render(0.5, 1200);
	expect(w.packets.findIndex((v) => v !== 16)).toBe(24000);
});

it("holds WebRTC speech until ready, preserves order and returns to real time", () => {
	const w = worklet();
	expect(w.render(0.25).every((x) => x === 0)).toBe(true);
	w.render(0.5);
	w.send("ready");
	expect(w.render(0.75)[0]).toBe(0.25);
	expect(w.render(0)[0]).toBe(0.5);
	expect(w.render(0)[0]).toBe(0.75);
	for (let i = 0; i < 100; i++) w.render(0);
	expect(w.render(1)[0]).toBe(1);
});

it("limits the waiting silence to a 150ms lead-in", () => {
	const w = worklet();
	for (let i = 0; i < 300; i++) w.render(0);
	w.render(0.5);
	w.send("ready");
	const output = Array.from({ length: 28 }, () => Array.from(w.render(0))).flat();
	expect(output.findIndex((x) => x > 0)).toBeGreaterThan(3000);
	expect(output.filter((x) => x === 0.5).length).toBeGreaterThan(110);
});

it("delivers each PCM sample once including the transition into live packets", () => {
	const w = worklet(true);
	w.render(-1, 1200);
	expect(w.packets).toHaveLength(0);
	w.send("ready");
	w.render(1, 1200);
	w.render(0, 1200);
	expect(w.packets).toEqual([-32768, 32767, 0].flatMap((v) => Array(1200).fill(v)));
});

it.each([true, false])("discards speech on mute before connecting (pcm=%s)", (pcm) => {
	const w = worklet(pcm);
	w.render(-1, 1200);
	w.send({ muted: true, epoch: 1 });
	w.send("ready");
	w.render(-1, 1200);
	w.send({ muted: false, epoch: 2 });
	const out = w.render(1, 1200);
	expect(Array.from(pcm ? w.packets : out).every((x) => x > 0)).toBe(true);
});

it("changes the unopened WebRTC stream to ordered 40 ms packets without replay or speaker feedback", () => {
	const w = worklet();
	w.render(-1, 960);
	w.render(1, 960);
	expect(w.packets).toHaveLength(0);
	w.send("opus");
	const out = w.render(0, 960);
	expect(out.every((x) => x === 0)).toBe(true);
	expect(w.packets).toEqual([...Array(960).fill(-32768), ...Array(960).fill(32767)]);
	w.render(0, 960);
	expect(w.packets.slice(1920)).toEqual(Array(1920).fill(0));
});

it.each([44100, 48000, 96000])("resamples buffered speech only on fallback from %i Hz", (rate) => {
	const w = worklet(false, false, rate);
	const frame = rate / 25;
	w.render(-1, frame);
	w.send("opus");
	for (let i = 0; i < frame; i += 128) w.render(1, Math.min(128, frame - i));
	expect(w.packets).toEqual([...Array(960).fill(-32768), ...Array(960).fill(32767)]);
});

it.each(["ready", "opus"])("paces Seeduplex startup without playing the microphone into the speaker (%s)", (mode) => {
	const w = worklet(true, true);
	w.render(0.5, 1920);
	w.send(mode);
	const out = w.render(0, 960);
	expect(w.packets).toHaveLength(960);
	expect(w.packets.every((n) => n === 16383)).toBe(true);
	expect(out.every((n) => n === 0)).toBe(true);
});
