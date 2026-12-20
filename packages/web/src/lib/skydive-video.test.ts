import { afterEach, expect, it, vi } from "vitest";
import { videoMonitor } from "./skydive-video";

afterEach(() => {
	vi.useRealTimers();
});

function fixture() {
	vi.useFakeTimers();
	const out = {
		type: "outbound-rtp",
		id: "v",
		kind: "video",
		timestamp: 1000,
		frameWidth: 1920,
		frameHeight: 1080,
		framesSent: 10,
		bytesSent: 1000,
		transportId: "t",
	};
	const remote = { type: "remote-inbound-rtp", localId: "v", roundTripTime: 0.12, fractionLost: 0.01 };
	const report = new Map<string, object>([
		["v", out],
		["remote", remote],
	]);
	let params: { encodings: RTCRtpEncodingParameters[] } = {
		encodings: [{ maxFramerate: 15, scaleResolutionDownBy: 1 }],
	};
	const getStats = vi.fn(async () => report);
	const setParameters = vi.fn(async (next: typeof params) => {
		params = next;
	});
	const sender = { getStats, getParameters: () => structuredClone(params), setParameters };
	const monitor = videoMonitor(
		{} as RTCPeerConnection,
		sender as unknown as RTCRtpSender,
		{} as MediaStreamTrack,
		true,
	);
	async function tick(times = 1) {
		for (let i = 0; i < times; i++) {
			vi.advanceTimersByTime(2000);
			out.timestamp += 2000;
			await monitor.read();
		}
	}
	return { monitor, out, remote, report, getStats, setParameters, tick };
}

it("shares reads and exposes only numeric video metrics, handling resets and missing feedback", async () => {
	const { monitor, out, report, getStats, tick } = fixture();
	report.set("other", { type: "remote-inbound-rtp", localId: "other", roundTripTime: 3 });
	const frame = { width: 1920, height: 1080 };
	expect(await Promise.all([monitor.read(), monitor.read()])).toEqual([frame, frame]);
	expect(getStats).toHaveBeenCalledTimes(1);
	expect(monitor.health()).toStrictEqual({ ...frame, adapted: false, rttMs: 120, lossPercent: 1 });
	out.framesSent += 24;
	out.bytesSent += 250_000;
	report.delete("remote");
	await tick();
	expect(monitor.health()).toStrictEqual({ ...frame, adapted: false, fps: 12, kbps: 1000 });
	out.framesSent = 1;
	out.bytesSent = 10;
	report.set("t", { selectedCandidatePairId: "p" });
	report.set("p", { type: "candidate-pair", id: "p", currentRoundTripTime: 0.2, address: "private" });
	await tick();
	expect(monitor.health()).toStrictEqual({ ...frame, adapted: false, rttMs: 200 });
});

it("does not infer dimensions or fps from bytes on a read-only WebView", async () => {
	const track = {} as MediaStreamTrack;
	const getStats = vi.fn(async () => [{ type: "outbound-rtp", bytesSent: 123, framesEncoded: 2 }]);
	const pc = { getStats } as unknown as RTCPeerConnection;
	const monitor = videoMonitor(pc, {} as RTCRtpSender, track, false);
	expect(await monitor.read()).toEqual({ width: 0, height: 0 });
	expect(getStats).toHaveBeenCalledWith(track);
	expect(monitor.health()).toStrictEqual({ adapted: false });
	expect(await videoMonitor(pc, {} as RTCRtpSender, track, true).read()).toBeUndefined();
});

it("waits through spikes, preserves pointer dimensions and restores original limits only after sustained recovery", async () => {
	const { monitor, remote, setParameters, tick, out, report } = fixture();
	remote.fractionLost = 0.06;
	await tick(2);
	for (let i = 0; i < 10; i++) await monitor.read();
	remote.fractionLost = 0.03;
	await tick();
	remote.roundTripTime = 0.5;
	await tick(2);
	expect(setParameters).not.toHaveBeenCalled();
	await tick();
	expect(setParameters).toHaveBeenCalledWith({
		encodings: [{ maxFramerate: 8, maxBitrate: 1_500_000, scaleResolutionDownBy: 1 }],
	});
	expect(monitor.health().adapted).toBe(true);
	out.bytesSent += 100;
	expect(await monitor.read()).toEqual({ width: 1920, height: 1080 });
	expect(monitor.fresh()).toBe(false);
	report.delete("remote");
	await tick(6);
	report.set("remote", { ...remote, roundTripTime: 0.1, fractionLost: 0 });
	await tick(5);
	expect(setParameters).toHaveBeenCalledTimes(1);
	await tick();
	expect(setParameters).toHaveBeenLastCalledWith({ encodings: [{ maxFramerate: 15, scaleResolutionDownBy: 1 }] });
	expect(monitor.health().adapted).toBe(false);
});

it("keeps reads available when encoding changes fail, but rejects ambiguous frames", async () => {
	const { monitor, out, remote, report, setParameters, tick } = fixture();
	setParameters.mockRejectedValue(new Error("unsupported"));
	remote.fractionLost = 0.2;
	await tick(3);
	expect(setParameters).toHaveBeenCalledTimes(1);
	expect(monitor.health().adapted).toBe(false);
	expect(await monitor.read()).toEqual({ width: 1920, height: 1080 });
	report.set("second", { ...out, id: "second" });
	expect(await monitor.read()).toBeUndefined();
	expect(monitor.health()).toStrictEqual({ adapted: false });
});
