import type { Frame } from "./skydive-commands";

export type VideoHealth = {
	width?: number;
	height?: number;
	fps?: number;
	kbps?: number;
	rttMs?: number;
	lossPercent?: number;
	adapted: boolean;
};

function valid(value: unknown): value is number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

// Only keep numeric counters between reads, never the report (which can contain IPs).
function diagnostics() {
	let previous: { time: number; bytes: number; frames?: number } | undefined;
	return (report: RTCStatsReport, out: RTCOutboundRtpStreamStats, frame: Frame) => {
		const metrics: Omit<VideoHealth, "adapted"> = frame.width ? { ...frame } : {};
		const time = valid(out.timestamp) ? out.timestamp : performance.now();
		const frames = out.framesSent ?? out.framesEncoded;
		if (valid(out.framesPerSecond)) metrics.fps = out.framesPerSecond;
		if (previous && time > previous.time) {
			const elapsed = time - previous.time;
			if (valid(out.bytesSent) && out.bytesSent >= previous.bytes)
				metrics.kbps = ((out.bytesSent - previous.bytes) * 8) / elapsed;
			if (metrics.fps === undefined && valid(frames) && valid(previous.frames) && frames >= previous.frames)
				metrics.fps = ((frames - previous.frames) * 1000) / elapsed;
		}
		if (valid(out.bytesSent)) previous = { time, bytes: out.bytesSent, frames };

		const transport = out.transportId && report.get?.(out.transportId);
		const pairId = transport?.selectedCandidatePairId;
		report.forEach((stat) => {
			if (stat.type === "candidate-pair" && pairId && stat.id === pairId && metrics.rttMs === undefined) {
				if (valid(stat.currentRoundTripTime)) metrics.rttMs = stat.currentRoundTripTime * 1000;
			}
			if (stat.type !== "remote-inbound-rtp" || (stat.kind && stat.kind !== "video")) return;
			if (out.remoteId && stat.id !== out.remoteId) return;
			if (stat.localId && stat.localId !== out.id) return;
			if (valid(stat.ssrc) && valid(out.ssrc) && stat.ssrc !== out.ssrc) return;
			if (valid(stat.roundTripTime)) metrics.rttMs = stat.roundTripTime * 1000;
			if (valid(stat.fractionLost) && stat.fractionLost <= 1) metrics.lossPercent = stat.fractionLost * 100;
		});
		return metrics;
	};
}

function adaptiveSender(sender: RTCRtpSender) {
	let original: Pick<RTCRtpEncodingParameters, "maxBitrate" | "maxFramerate"> | undefined;
	let changing = false;
	let since: number | undefined;
	let last = 0;

	async function change() {
		changing = true;
		try {
			const params = sender.getParameters();
			const encoding = params.encodings[0];
			if (!encoding || params.encodings.length !== 1) return;
			const { maxBitrate, maxFramerate } = encoding;
			if (original) {
				if (original.maxBitrate === undefined) delete encoding.maxBitrate;
				else encoding.maxBitrate = original.maxBitrate;
				if (original.maxFramerate === undefined) delete encoding.maxFramerate;
				else encoding.maxFramerate = original.maxFramerate;
			} else {
				// Spend bits on readable text, never scale or crop the pointer surface.
				encoding.maxFramerate = Math.min(maxFramerate ?? Infinity, 8);
				encoding.maxBitrate = Math.min(maxBitrate ?? Infinity, 1_500_000);
			}
			await sender.setParameters(params);
			original = original ? undefined : { maxBitrate, maxFramerate };
		} catch {
			// Some WebViews expose the API but reject encoding changes. Keep native control.
		} finally {
			changing = false;
		}
	}

	return {
		adapted: () => !!original,
		update({ rttMs, lossPercent }: Omit<VideoHealth, "adapted">) {
			if (changing || !sender.getParameters || !sender.setParameters) return;
			const now = performance.now();
			// The watch runs every 2s; bursts of pointer reads must not shorten either window.
			if (now - last > 5_000) since = undefined;
			last = now;
			const poor = (rttMs ?? 0) >= 400 || (lossPercent ?? 0) >= 5;
			const good = (rttMs !== undefined || lossPercent !== undefined) && (rttMs ?? 0) < 250 && (lossPercent ?? 0) < 2;
			if (!(original ? good : poor)) {
				since = undefined;
				return;
			}
			since ??= now;
			if (now - since < (original ? 10_000 : 4_000)) return;
			since = undefined;
			void change();
		},
	};
}

// A sender can keep returning the last encoded dimensions after video stalls.
// Prefer actual frames sent to bytes (which can include retransmissions).
export function videoMonitor(
	pc: RTCPeerConnection,
	sender: RTCRtpSender,
	track: MediaStreamTrack,
	requireSize: boolean,
) {
	let last: number | undefined;
	let changed = 0;
	let pending: Promise<Frame | undefined> | undefined;
	const measure = diagnostics();
	const adaptive = adaptiveSender(sender);
	let metrics: Omit<VideoHealth, "adapted"> = {};
	async function sample() {
		const report = await (sender.getStats ? sender.getStats() : pc.getStats(track));
		let frame: Frame | undefined;
		let count: number | undefined;
		let outbound: RTCOutboundRtpStreamStats | undefined;
		report.forEach((stat) => {
			if (stat.type !== "outbound-rtp" || (stat.kind && stat.kind !== "video") || !(stat.bytesSent > 0)) return;
			const counter = stat.framesSent ?? stat.framesEncoded ?? stat.bytesSent;
			if (!Number.isFinite(counter) || counter <= 0) return;
			const { frameWidth: width, frameHeight: height } = stat;
			const sized = Number.isInteger(width) && width > 0 && Number.isInteger(height) && height > 0;
			if (!sized && (requireSize || !(stat.framesSent > 0 || stat.framesEncoded > 0))) return;
			// No simulcast is configured. Ambiguous streams cannot safely locate a click.
			if (frame) throw new Error("Ambiguous video streams");
			frame = sized ? { width, height } : { width: 0, height: 0 };
			count = counter;
			outbound = stat;
		});
		if (count !== undefined && last !== count) {
			last = count;
			changed = performance.now();
		}
		metrics = frame && outbound ? measure(report, outbound, frame) : {};
		adaptive.update(metrics);
		return frame;
	}
	return {
		// Never race an interval sample with a command sample.
		read: () =>
			(pending ??= sample()
				.catch(() => {
					metrics = {};
					adaptive.update(metrics);
					return undefined;
				})
				.finally(() => {
					pending = undefined;
				})),
		fresh: () => last !== undefined && performance.now() - changed < 10_000,
		health: (): VideoHealth => ({ ...metrics, adapted: adaptive.adapted() }),
	};
}
