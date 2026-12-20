import { microphoneHint, prepareMicrophone } from "./microphone";

export type SkydiveMicState = "off" | "opening" | "live" | "denied" | "busy" | "failed";

/** Sample only an already enabled audio track; zero is a valid counter. */
export async function audioHealth(sender: RTCRtpSender): Promise<number | undefined> {
	const track = sender.track;
	if (track?.kind !== "audio" || !track.enabled || track.readyState !== "live") return;
	try {
		const report = await sender.getStats();
		if (sender.track !== track || !track.enabled || track.readyState !== "live") return;
		let total: number | undefined;
		report.forEach(({ type, kind, mediaType, bytesSent }) => {
			if (type !== "outbound-rtp" || (kind ?? mediaType) !== "audio") return;
			if (Number.isFinite(bytesSent) && bytesSent >= 0) total = (total ?? 0) + bytesSent;
		});
		return total;
	} catch {
		return undefined;
	}
}

/** Only created for a confirmed, non-control share. No audio buffering or gateway fallback. */
export function skydiveMic(
	audio: RTCRtpTransceiver,
	channel: RTCDataChannel,
	signal: AbortSignal,
	authorized: () => boolean,
	changed: (state: SkydiveMicState) => void,
) {
	let active: AbortController | undefined;
	let sending = false;
	let timeout: ReturnType<typeof setTimeout> | undefined;

	function stop(state: SkydiveMicState = "off") {
		if (!active) return;
		const previous = active;
		active = undefined;
		clearTimeout(timeout);
		previous.abort(); // stop capture synchronously, even if replaceTrack is pending
		if (sending) {
			sending = false;
			void audio.sender.replaceTrack(null).catch(() => {});
			try {
				channel.send(JSON.stringify({ type: "audio_clear" }));
			} catch {
				// The channel can close before the local peer tears down.
			}
		}
		if (!signal.aborted) changed(state);
	}
	signal.addEventListener("abort", () => stop(), { once: true });

	return async function setMic(enabled: boolean) {
		if (!enabled) return stop();
		if (active || signal.aborted || !authorized()) return;
		if (audio.currentDirection !== "sendrecv" && audio.currentDirection !== "sendonly") return changed("failed");
		const controller = new AbortController();
		active = controller;
		changed("opening");
		timeout = setTimeout(() => stop("failed"), 30000);
		try {
			const mic = prepareMicrophone(controller.signal, () => stop());
			const stream = await mic.open({ channelCount: 1, echoCancellation: true, noiseSuppression: true });
			if (active !== controller) return;
			const track = stream.getAudioTracks()[0];
			if (!authorized() || track?.readyState !== "live") return stop("failed");
			// Never send the first sample before checking the same share after attachment.
			track.enabled = false;
			track.addEventListener("ended", () => stop("failed"), { signal: controller.signal });
			await audio.sender.replaceTrack(track);
			if (active !== controller) return;
			if (!authorized() || track.readyState !== "live") return stop("failed");
			clearTimeout(timeout);
			sending = true;
			track.enabled = true;
			changed("live");
		} catch (error) {
			if (active !== controller) return;
			const hint = microphoneHint(error);
			stop(hint === "dictation.micDenied" ? "denied" : hint === "dictation.micBusy" ? "busy" : "failed");
		}
	};
}
