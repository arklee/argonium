import type { Frame } from "./skydive-commands";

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
	async function sample() {
		const report = await (sender.getStats ? sender.getStats() : pc.getStats(track));
		let frame: Frame | undefined;
		let count: number | undefined;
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
		});
		if (count !== undefined && last !== count) {
			last = count;
			changed = performance.now();
		}
		return frame;
	}
	return {
		// Never race an interval sample with a command sample.
		read: () =>
			(pending ??= sample()
				.catch(() => undefined)
				.finally(() => {
					pending = undefined;
				})),
		fresh: () => last !== undefined && performance.now() - changed < 10_000,
	};
}
