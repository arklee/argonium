import type { AgentClient } from "@argonium/shared";

export type SkydivePhase = "preparing" | "choosing" | "signaling" | "connecting" | "waiting" | "sharing";
export type SkydiveResult =
	| "success"
	| "unsupported"
	| "denied"
	| "limited"
	| "protocol"
	| "network"
	| "timeout"
	| "noDisplay"
	| "captureFailed"
	| "stopped"
	| "expired"
	| "blocked";

export interface ScreenSession {
	ask: (text: string) => boolean;
}
interface ScreenCallbacks {
	ready: (session: ScreenSession) => void;
	accepted: () => void;
	label: (text: string) => void;
	skipped: () => void;
}

function send(channel: RTCDataChannel, event: Record<string, unknown>) {
	const id = crypto.randomUUID();
	channel.send(JSON.stringify({ ...event, event_id: id }));
	return id;
}

// Never dispatch commands to the OS, development session or tools. Only final
// labels become plain text in the panel. Confirmation requests are not acks.
function readCommands(channel: RTCDataChannel, screen: ScreenCallbacks, updates: unknown): SkydiveResult | undefined {
	if (!Array.isArray(updates) || updates.length > 128) return "protocol";
	const results = [];
	for (const update of updates) {
		if (update?.op !== "ready") continue;
		const { command_id, command } = update;
		if (typeof command_id !== "string" || !command_id || command_id.length > 128 || typeof command?.type !== "string")
			return "protocol";
		if (command.type === "computer.hangup") return "stopped";
		if (command.type === "computer.confirm") return "blocked";
		let status = "skipped";
		if (command.type === "computer.label" && typeof command.text === "string" && command.text.trim()) {
			screen.label(command.text.slice(0, 4096));
			status = "succeeded";
		} else if (command.type === "computer.stop") {
			status = "succeeded";
		} else {
			screen.skipped();
		}
		results.push({ command_id, status, timestamp: performance.now() / 1000 });
	}
	if (results.length) send(channel, { type: "computer.command.results", results });
}

/** Without screen callbacks this is a device-free probe, closed on session.created. */
export async function runSkydive(
	client: AgentClient,
	source: string,
	signal: AbortSignal,
	progress: (phase: SkydivePhase) => void,
	screen?: ScreenCallbacks,
): Promise<SkydiveResult> {
	signal.throwIfAborted();
	if (typeof RTCPeerConnection !== "function") return "unsupported";
	if (screen && !globalThis.navigator?.mediaDevices?.getDisplayMedia) return "noDisplay";
	const connection = client.connection;
	if (connection.status !== "connected") return "network";
	const pc = new RTCPeerConnection({ iceServers: [] });
	let closed = false;
	let pending: string | undefined;
	let track: MediaStreamTrack | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let finish!: (result: SkydiveResult) => void;
	const done = new Promise<SkydiveResult>((resolve) => {
		finish = (result) => {
			closed = true;
			resolve(result);
		};
	});
	const abort = () => finish("network");
	const stop = () => finish("stopped");
	const listeners = new AbortController();
	const options = { signal: listeners.signal };
	signal.addEventListener("abort", stop, options);
	const view = globalThis.window;
	view?.addEventListener("pagehide", stop, options);
	view?.addEventListener("argon-window-prepare-hide", stop, options);
	view?.addEventListener("argon-window-hide", stop, options);
	const off = client.onConnectionChange(abort);

	function ask(channel: RTCDataChannel, question: string) {
		const text = question.trim();
		if (closed || !text || new TextEncoder().encode(text).length > 8192) return false;
		try {
			pending = send(channel, { type: "input.text.append", source: "typed", text, submission_id: crypto.randomUUID() });
			return true;
		} catch {
			abort();
			return false;
		}
	}

	async function negotiate() {
		if (screen) {
			progress("choosing");
			let stream: MediaStream;
			try {
				// Must run in the original click. Don't create a paid session until consent.
				stream = await navigator.mediaDevices.getDisplayMedia({
					audio: false,
					video: { width: { max: 1920 }, height: { max: 1080 }, frameRate: { max: 10 } },
				});
			} catch {
				return finish("captureFailed");
			}
			// A system picker may outlive a cancelled session or a closed dialog.
			track = closed ? undefined : stream.getVideoTracks()[0];
			for (const item of stream.getTracks()) if (item !== track) item.stop();
			if (track?.readyState !== "live") return finish("captureFailed");
			track.addEventListener("ended", stop, options);
			progress("preparing");
		}
		timer = setTimeout(() => finish("timeout"), 25000);
		pc.addTransceiver("audio", { direction: "sendrecv" });
		const video = pc.addTransceiver("video", { direction: "sendonly" });
		const h264 = globalThis.RTCRtpSender?.getCapabilities?.("video")?.codecs.filter(
			(c) => c.mimeType.toLowerCase() === "video/h264",
		);
		if (h264?.length) video.setCodecPreferences?.(h264);
		const channel = pc.createDataChannel("", { negotiated: true, id: 0 });
		channel.binaryType = "arraybuffer";
		channel.onclose = channel.onerror = abort;
		pc.onconnectionstatechange = () => {
			if (["failed", "disconnected", "closed"].includes(pc.connectionState)) abort();
		};
		await pc.setLocalDescription(await pc.createOffer());
		if (closed || connection !== client.connection) return abort();
		const sdp = pc.localDescription?.sdp;
		if (!sdp || !/ H264\/90000/im.test(sdp) || !/ opus\/48000\/2/im.test(sdp)) return finish("unsupported");
		progress("signaling");
		const params = screen ? { source, sdp, readOnly: true as const } : { source, sdp };
		const answer = await client.request("skydive.offer", params, { timeoutMs: 20000 });
		if (closed) return;
		progress("connecting");
		let confirmed = false;
		channel.onopen = () => {
			if (!closed && !confirmed) progress("waiting");
		};
		channel.onmessage = async ({ data }) => {
			if (closed) return;
			try {
				const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
				if (bytes.byteLength > 65536) return finish("protocol");
				const event = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
				if (event.type === "error") return finish(event.error?.code === "forbidden" ? "denied" : "protocol");
				if (event.type === "session.closed") return finish(confirmed ? "stopped" : "protocol");
				if (event.type === "session.created") {
					if (confirmed || event.session?.id !== answer.sessionId) return finish("protocol");
					confirmed = true;
					if (!screen) return finish("success");
					if (track?.readyState !== "live") return stop();
					// No screen frames are attached before the matching session confirmation.
					await video.sender.replaceTrack(track);
					if (closed) return;
					clearTimeout(timer);
					timer = setTimeout(() => finish("expired"), 5 * 60_000);
					screen.ready({ ask: (text) => ask(channel, text) });
					progress("sharing");
					return;
				}
				if (!confirmed || !screen) return;
				if (event.type === "input.accepted" && pending && pending === event.client_event_id) {
					pending = undefined;
					screen.accepted();
				} else if (event.type === "computer.commands") {
					const result = readCommands(channel, screen, event.updates);
					if (result) finish(result);
				}
			} catch {
				finish("protocol");
			}
		};
		await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
	}
	try {
		void negotiate().catch((error) => {
			const message = error instanceof Error ? error.message : "";
			if (/HTTP (401|403)\b/.test(message)) finish("denied");
			else if (/HTTP 429\b/.test(message)) finish("limited");
			else if (/HTTP 4\d\d\b|Invalid Skydive/.test(message)) finish("protocol");
			else finish("network");
		});
		return await done;
	} finally {
		off();
		clearTimeout(timer);
		listeners.abort();
		track?.stop();
		pc.close();
	}
}
