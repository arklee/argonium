import { type AgentClient, liveReply, parseLiveEvent } from "@argonium/shared";

export type VoiceRoute = "auto" | "direct" | "gateway";

// A failed direct attempt followed by a successful bridge is useful only
// on this open Gateway connection. Never persist or preflight the result.
const recent = new WeakMap<AgentClient["connection"], { source: string; until: number }>();
export function preferGateway(client: AgentClient, source: string) {
	const last = recent.get(client.connection);
	return last?.source === source && last.until > Date.now();
}
export function rememberRoute(client: AgentClient, source: string, bridged: boolean) {
	if (bridged) recent.set(client.connection, { source, until: Date.now() + 300000 });
	else recent.delete(client.connection);
}

// The budget starts after SDP exchange. A slow Gateway or a rejected provider
// request is not evidence that the device cannot reach the WebRTC endpoint.
export async function tryDirect(
	client: AgentClient,
	source: string,
	uplink: MediaStream,
	signal: AbortSignal,
	retry: "never" | "before-offer" | "until-connected",
	onCaption: ((speaker: "user" | "assistant", text: string, append: boolean) => void) | undefined,
	task: (reply: (id: string, text: string) => void) => (id: string, text: string) => void,
	fail: (err: unknown) => void,
) {
	signal.throwIfAborted();
	if (retry !== "never" && typeof RTCPeerConnection === "undefined") return false;
	let pc: RTCPeerConnection;
	try {
		pc = new RTCPeerConnection();
	} catch (err) {
		if (retry !== "never") return false;
		throw err;
	}
	const player = new Audio();
	player.autoplay = true;
	let active = false,
		disposed = false;
	let settle!: (ok: boolean) => void;
	const opened = new Promise<boolean>((resolve) => {
		settle = resolve;
	});
	function dispose() {
		if (disposed) return;
		disposed = true;
		settle(false);
		pc.close();
		player.pause();
		player.srcObject = null;
		signal.removeEventListener("abort", dispose);
	}
	function lost() {
		if (disposed) return;
		if (active) fail(new Error("Voice disconnected"));
		else settle(false);
	}
	signal.addEventListener("abort", dispose, { once: true });
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		pc.ontrack = (e) => {
			if (disposed) return;
			player.srcObject = new MediaStream([e.track]);
			void player.play().catch((err) => {
				if (!disposed) fail(err);
			});
		};
		let dc: RTCDataChannel;
		let offer: string;
		try {
			pc.addTrack(uplink.getAudioTracks()[0]!, uplink);
			dc = pc.createDataChannel("oai-events");
			await pc.setLocalDescription(await pc.createOffer());
			if (!pc.localDescription?.sdp) throw new Error("Missing WebRTC offer");
			offer = pc.localDescription.sdp;
		} catch (err) {
			signal.throwIfAborted();
			if (retry !== "never") return false;
			throw err;
		}
		signal.throwIfAborted();
		const delegate = task((id, text) => {
			if (!disposed && dc.readyState === "open") dc.send(liveReply(id, text));
		});
		dc.onmessage = ({ data }) => {
			if (!active || disposed) return;
			try {
				const frame = parseLiveEvent(data);
				if (frame?.kind === "caption") onCaption?.(frame.speaker, frame.text, frame.append);
				if (frame?.kind === "task") delegate(frame.id, frame.text);
			} catch (e) {
				fail(e);
			}
		};
		dc.onclose = dc.onerror = lost;
		pc.onconnectionstatechange = () => {
			if (["failed", "closed", "disconnected"].includes(pc.connectionState)) lost();
		};
		dc.onopen = () => settle(true);
		const { sdp } = await client.request("audio.liveOffer", { source, sdp: offer });
		signal.throwIfAborted();
		const fallback = retry === "until-connected";
		if (fallback) timer = setTimeout(() => settle(false), 3500);
		try {
			await pc.setRemoteDescription({ type: "answer", sdp });
		} catch (err) {
			signal.throwIfAborted();
			if (fallback) return false;
			throw err;
		}
		const ok = await opened;
		signal.throwIfAborted();
		if (!ok || dc.readyState !== "open") {
			if (!fallback) throw new Error("Voice connection failed");
			return false;
		}
		active = true;
		return true;
	} finally {
		clearTimeout(timer);
		if (!active) dispose();
	}
}
