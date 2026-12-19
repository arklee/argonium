import { type LiveVoiceFrame, liveReply, parseLiveEvent } from "@argonium/shared";
import { MediaStreamTrack, RTCPeerConnection, RtpHeader, RtpPacket, useOPUS } from "werift";

// Only loaded for a Gateway WebRTC call. Forward encoded Opus directly;
// never open a sound device on the server or accept a client-supplied peer.
export async function openPeer(
	signal: AbortSignal,
	exchange: (offer: string) => Promise<string>,
	emit: (frame: LiveVoiceFrame) => void,
	close: () => void,
) {
	signal.throwIfAborted();
	const pc = new RTCPeerConnection({
		iceServers: [],
		iceUseDefaultStunServer: false,
		bundlePolicy: "max-bundle",
		codecs: { audio: [useOPUS({ payloadType: 111 })] },
	});
	let resolve!: () => void, reject!: (err: unknown) => void;
	const ready = new Promise<void>((ok, fail) => {
		resolve = ok;
		reject = fail;
	});
	void ready.catch(() => {});
	signal.addEventListener(
		"abort",
		() => {
			reject(signal.reason);
			void pc.close().catch(() => {});
		},
		{ once: true },
	);
	const track = new MediaStreamTrack({ kind: "audio" });
	pc.addTrack(track);
	pc.onTrack.subscribe((remote) => {
		remote.onReceiveRtp.subscribe(({ payload }) => {
			if (!signal.aborted && payload.length) emit({ kind: "audio", data: payload.toString("base64") });
		});
	});
	const dc = pc.createDataChannel("oai-events");
	pc.connectionStateChange.subscribe((state) => {
		if (["failed", "disconnected", "closed"].includes(state)) close();
	});
	dc.stateChanged.subscribe((state) => {
		if (state === "open") resolve();
		if (state === "closed") close();
	});
	dc.onerror = close;
	dc.onMessage.subscribe((data) => {
		if (signal.aborted) return;
		try {
			const frame = parseLiveEvent(data.toString());
			if (frame) emit(frame);
		} catch {
			close();
		}
	});
	const offer = await pc.createOffer();
	signal.throwIfAborted();
	await pc.setLocalDescription(offer);
	signal.throwIfAborted();
	const sdp = await exchange(offer.sdp);
	signal.throwIfAborted();
	await pc.setRemoteDescription({ type: "answer", sdp });
	await ready;
	signal.throwIfAborted();
	let sequenceNumber = 0,
		timestamp = 0;
	return {
		audio(payload: Buffer) {
			// One 40 ms Opus frame per client packet, 48 kHz RTP clock.
			track.writeRtp(new RtpPacket(new RtpHeader({ payloadType: 111, sequenceNumber, timestamp }), payload));
			sequenceNumber = (sequenceNumber + 1) & 0xffff;
			timestamp = (timestamp + 1920) >>> 0;
		},
		reply(id: string, text: string) {
			dc.send(liveReply(id, text));
		},
	};
}
