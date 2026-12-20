import type { AgentClient } from "@argonium/shared";
import { hostFeatures } from "./host-features";
import { annotation, type Frame, type Mark, pointerRequest, readyCommands, updateMarks } from "./skydive-commands";
import { type SkydiveMicState, skydiveMic } from "./skydive-mic";
import { videoMonitor } from "./skydive-video";

export type SkydiveMode = "read" | "guide" | "control";
export type SkydivePhase =
	"preparing" | "choosing" | "signaling" | "connecting" | "waiting" | "sending" | "sharing" | "stalled";
export type SkydiveResult =
	| "noVideo"
	| "needMonitor"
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
	preview?: MediaStream;
	setMic?: (enabled: boolean) => Promise<void>;
	clear: () => void;
}
interface ScreenCallbacks {
	mode?: SkydiveMode;
	mic?: (state: SkydiveMicState) => void;
	marks?: (marks: Mark[]) => void;
	overlay?: (aspect: number) => Promise<boolean>;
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

/** Without screen callbacks this is a device-free probe, closed on session.created. */
export async function runSkydive(
	client: AgentClient,
	source: string,
	signal: AbortSignal,
	progress: (phase: SkydivePhase) => void,
	screen?: ScreenCallbacks,
): Promise<SkydiveResult> {
	signal.throwIfAborted();
	const connection = client.connection;
	if (connection.status !== "connected") return "network";
	const features = hostFeatures(connection);
	if (!features.skydive) return "unsupported";
	if (typeof RTCPeerConnection !== "function") return "unsupported";
	if (screen && !globalThis.navigator?.mediaDevices?.getDisplayMedia) return "noDisplay";
	const pc = new RTCPeerConnection({ iceServers: [] });
	let closed = false;
	let pending: string | undefined;
	let track: MediaStreamTrack | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let watch: ReturnType<typeof setInterval> | undefined;
	let monitor: ReturnType<typeof videoMonitor> | undefined;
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
	const mode = screen?.mode ?? "read";
	const pointer = mode === "control" ? features.pointer : undefined;
	const authorized = () => client.connection === connection && hostFeatures(connection).skydive;
	let armed = false;
	let approving = false;
	let queued = 0;
	let sequence = Promise.resolve();
	let sharing = false;
	let marks: Mark[] = [];
	const seen = new Set<string>();
	const clear = () => {
		marks = [];
		screen?.marks?.(marks);
	};
	view?.addEventListener("pagehide", stop, options);
	view?.addEventListener("argon-window-prepare-hide", stop, options);
	view?.addEventListener("argon-window-hide", stop, options);
	const off = client.onConnectionChange(abort);
	view.addEventListener(
		"storage",
		() => {
			if (!authorized()) stop();
		},
		options,
	);

	function ask(channel: RTCDataChannel, question: string) {
		if (!authorized()) {
			stop();
			return false;
		}
		const text = question.trim();
		if (closed || queued || !text || new TextEncoder().encode(text).length > 8192) return false;
		try {
			armed = !!pointer;
			pending = send(channel, { type: "input.text.append", source: "typed", text, submission_id: crypto.randomUUID() });
			return true;
		} catch {
			abort();
			return false;
		}
	}

	function commands(channel: RTCDataChannel, updates: unknown) {
		if (!screen) return;
		const ready = readyCommands(updates, seen);
		if (!ready) return finish("protocol");
		if (!ready.length) return;
		if (ready.some(({ command }) => command.type === "computer.confirm")) return finish("blocked");
		if (ready.some(({ command }) => command.type === "computer.hangup")) return stop();
		if (!sharing) return;
		// Serialize bursts of drawings, but never queue input behind a native prompt.
		if (approving || queued >= 16) return finish("blocked");
		queued++;
		sequence = sequence
			.then(() => dispatch(channel, ready))
			.catch(() => finish("protocol"))
			.finally(() => queued--);
	}

	async function dispatch(channel: RTCDataChannel, ready: NonNullable<ReturnType<typeof readyCommands>>) {
		if (closed || !screen) return;
		const frame = mode === "read" ? undefined : await monitor?.read();
		if (closed) return;
		if (!authorized()) return stop();
		if (pointer && (!frame || !monitor?.fresh())) return finish("noVideo");
		const request = armed && frame && pointerRequest(ready, frame);
		let executed = false;
		if (pointer && request && track) {
			if (queued !== 1) return finish("blocked");
			approving = true;
			armed = false;
			const live = () =>
				!closed &&
				track?.readyState === "live" &&
				!track.muted &&
				track.getSettings().displaySurface === "monitor" &&
				authorized();
			if (!live()) return finish("blocked");
			try {
				// Never let model-supplied text or shapes obscure the system confirmation.
				clear();
				screen.marks?.([{ kind: "target", id: "target", at: request }]);
				timer = setTimeout(() => finish("blocked"), 30000);
				const token = await pointer.approve(request);
				if (closed) return;
				clearTimeout(timer);
				clear();
				const latest = await monitor?.read();
				if (!live() || !monitor?.fresh() || latest?.width !== frame.width || latest?.height !== frame.height)
					return finish("blocked");
				await pointer.commit(token);
				executed = true;
				approving = false;
			} catch {
				return finish("blocked");
			}
		}
		if (closed) return;
		const results = ready.map(({ command_id, command }) => {
			let success = executed || command.type === "computer.stop";
			if (command.type === "computer.label" && typeof command.text === "string" && command.text.trim()) {
				screen.label(command.text.slice(0, 4096));
				success = true;
			}
			const change = frame && annotation(command_id, command, frame);
			if (change && screen.marks) {
				marks = updateMarks(marks, change);
				screen.marks(marks);
				success = true;
			}
			if (!success) screen.skipped();
			return { command_id, status: success ? "succeeded" : "skipped", timestamp: performance.now() / 1000 };
		});
		if (ready.some(({ command }) => ["computer.stop", "computer.move", "computer.click"].includes(command.type)))
			armed = false;
		send(channel, { type: "computer.command.results", results });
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
			track.addEventListener("mute", stop, options);
			if (mode === "control") {
				if (!pointer || !authorized() || track.getSettings().displaySurface !== "monitor") return finish("needMonitor");
			}
			if ("contentHint" in track) track.contentHint = "detail";
			progress("preparing");
		}
		timer = setTimeout(() => finish("timeout"), 25000);
		const audio = pc.addTransceiver("audio", { direction: "sendrecv" });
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
		if (closed || !authorized()) return abort();
		const sdp = pc.localDescription?.sdp;
		if (!sdp || !/ H264\/90000/im.test(sdp) || !/ opus\/48000\/2/im.test(sdp)) return finish("unsupported");
		progress("signaling");
		const params = !screen
			? { source, sdp }
			: mode === "read"
				? { source, sdp, readOnly: true as const }
				: { source, sdp, mode };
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
					if (track?.readyState !== "live" || !authorized()) return stop();
					// No screen frames are attached before the matching session confirmation.
					expiry = setTimeout(() => finish("expired"), 5 * 60_000);
					await video.sender.replaceTrack(track);
					if (closed) return;
					clearTimeout(timer);
					progress("sending");
					timer = setTimeout(() => finish("noVideo"), 10000);
					const videoStats = videoMonitor(pc, video.sender, track, mode !== "read");
					monitor = videoStats;
					let frame: Frame | undefined;
					while (!closed) {
						frame = await videoStats.read();
						if (frame || closed) break;
						await new Promise<void>((resolve) => {
							retry = setTimeout(resolve, 250);
						});
					}
					if (closed || !frame) return;
					if (mode !== "read" && track.getSettings().displaySurface === "monitor") {
						const opened = await screen.overlay?.(frame.width / frame.height);
						if (closed) return;
						if (!opened && mode === "control") return finish("needMonitor");
					}
					if (!authorized() || track.muted || track.readyState !== "live") return stop();
					clearTimeout(timer);
					let stalled = false;
					let checking = false;
					watch = setInterval(async () => {
						if (closed) return;
						if (!authorized() || track?.readyState !== "live" || track.muted) return stop();
						// A static screen can legitimately stop producing frames. Warn
						// for questions, but never allow a click on stale video.
						if (!checking) {
							checking = true;
							await videoStats.read();
							checking = false;
						}
						if (closed) return;
						const idle = !videoStats.fresh();
						if (idle && pointer) return finish("noVideo");
						if (idle !== stalled) progress(idle ? "stalled" : "sharing");
						stalled = idle;
					}, 2000);
					sharing = true;
					screen.ready({
						ask: (text) => ask(channel, text),
						setMic:
							mode !== "control" && screen.mic
								? skydiveMic(
										audio,
										channel,
										listeners.signal,
										() => !closed && authorized() && track?.readyState === "live" && !track.muted,
										screen.mic,
									)
								: undefined,
						clear,
						preview: mode === "read" ? undefined : new MediaStream([track]),
					});
					progress("sharing");
					return;
				}
				if (!confirmed || !screen) return;
				if (event.type === "input.accepted" && pending && pending === event.client_event_id) {
					pending = undefined;
					screen.accepted();
				} else if (event.type === "computer.commands") {
					commands(channel, event.updates);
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
			const code = error instanceof Error && "code" in error ? error.code : undefined;
			if (code === "unauthorized" || code === "forbidden" || /HTTP (401|403)\b/.test(message)) finish("denied");
			else if (code === "timeout" || /timed out/i.test(message)) finish("timeout");
			else if (/HTTP 429\b/.test(message)) finish("limited");
			else if (/HTTP 4\d\d\b|Invalid Skydive/.test(message)) finish("protocol");
			else finish("network");
		});
		return await done;
	} finally {
		off();
		clearTimeout(timer);
		clearTimeout(expiry);
		clearTimeout(retry);
		clearInterval(watch);
		listeners.abort();
		void pointer?.cancel().catch(() => {});
		track?.stop();
		pc.close();
	}
}
