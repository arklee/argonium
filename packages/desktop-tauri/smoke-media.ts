import { audioHealth } from "../web/src/lib/skydive-mic";
import { videoMonitor } from "../web/src/lib/skydive-video";

/** Exercise real WebView encoders with two local peers. No devices, signaling service or ICE servers. */
export async function smokeMedia() {
	const local = new RTCPeerConnection({ iceServers: [] });
	const remote = new RTCPeerConnection({ iceServers: [] });
	const canvas = document.createElement("canvas");
	canvas.width = 640;
	canvas.height = 360;
	const ctx = canvas.getContext("2d")!;
	const display = canvas.captureStream(10);
	const context = new AudioContext();
	const audio = context.createMediaStreamDestination();
	const tone = context.createOscillator();
	tone.connect(audio); // Never connect to speakers or play the remote stream.
	const track = display.getVideoTracks()[0]!;
	let tick = 0;
	const draw = setInterval(() => {
		ctx.fillStyle = tick++ % 2 ? "#004488" : "#008844";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
	}, 100);
	try {
		tone.start();
		// A hidden WKWebView can leave resume pending until a user gesture.
		void context.resume().catch(() => {});
		for (const [from, to] of [
			[local, remote],
			[remote, local],
		] as const) {
			from.onicecandidate = ({ candidate }) => {
				if (!candidate) return;
				const add = () => void to.addIceCandidate(candidate).catch(() => {});
				if (to.remoteDescription) add();
				else to.addEventListener("signalingstatechange", add, { once: true });
			};
		}
		const sound = local.addTransceiver("audio", { direction: "sendrecv" });
		const video = local.addTransceiver("video", { direction: "sendonly" });
		const codecs = RTCRtpSender.getCapabilities("video")?.codecs.filter(
			(c) => c.mimeType.toLowerCase() === "video/h264",
		);
		if (!codecs?.length) return "no-h264";
		video.setCodecPreferences(codecs);
		const channel = local.createDataChannel("", { negotiated: true, id: 0 });
		const responder = remote.createDataChannel("", { negotiated: true, id: 0 });
		let confirmed = false;
		channel.onmessage = ({ data }) => {
			confirmed = data === "ready";
		};
		responder.onopen = () => responder.send("ready");
		await local.setLocalDescription(await local.createOffer());
		await remote.setRemoteDescription(local.localDescription!);
		await remote.setLocalDescription(await remote.createAnswer());
		await local.setRemoteDescription(remote.localDescription!);
		const until = performance.now() + 6000;
		const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 100));
		while (!confirmed && performance.now() < until) await wait();
		if (!confirmed) return "channel-timeout";
		await video.sender.replaceTrack(track);
		await sound.sender.replaceTrack(audio.stream.getAudioTracks()[0]!);
		const stats = videoMonitor(local, video.sender, track, true);
		let sent = false;
		let received = false;
		let audioSent = false;
		let audioReceived = false;
		do {
			await wait();
			const [frame, bytes, report] = await Promise.all([stats.read(), audioHealth(sound.sender), remote.getStats()]);
			sent = frame?.width === canvas.width && frame.height === canvas.height;
			audioSent = (bytes ?? 0) > 0;
			report.forEach((s) => {
				if (s.type !== "inbound-rtp") return;
				if (s.framesDecoded > 0) received = true;
				if ((s.kind ?? s.mediaType) === "audio" && s.bytesReceived > 0 && s.packetsReceived > 0) audioReceived = true;
			});
			if (sent && received && audioSent && audioReceived) {
				await sound.sender.replaceTrack(null);
				return "ok";
			}
		} while (performance.now() < until);
		if (!sent || !received) return sent ? "decode-timeout" : "encode-timeout";
		if (context.state !== "running") return "audio-context-suspended";
		return audioSent ? "audio-receive-timeout" : "audio-send-timeout";
	} finally {
		clearInterval(draw);
		tone.stop();
		tone.disconnect();
		track.stop();
		for (const item of audio.stream.getTracks()) item.stop();
		void context.close();
		local.close();
		remote.close();
	}
}
