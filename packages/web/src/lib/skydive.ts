import type { AgentClient } from "@argonium/shared";
import { automationFeatures } from "./host-features";
import { annotation, type Frame, type Mark, pointerRequest, readyCommands, updateMarks } from "./skydive-commands";
import { audioHealth, type SkydiveMicState, skydiveMic } from "./skydive-mic";
import { type VideoHealth, videoMonitor } from "./skydive-video";

export type SkydiveMode = "read" | "guide" | "control";
export type SkydivePhase =
	| "preparing"
	| "choosing"
	| "signaling"
	| "connecting"
	| "waiting"
	| "sending"
	| "sharing"
	| "stalled"
	| "reconnecting"
	| "verifying";
export const skydiveResults = [
	"gatewayLost",
	"accessLost",
	"windowHidden",
	"panelClosed",
	"displayEnded",
	"displayMuted",
	"remoteClosed",
	"channelLost",
	"mediaLost",
	"wrongSurface",
	"unknownSurface",
	"noVideo",
	"needMonitor",
	"success",
	"unsupported",
	"denied",
	"limited",
	"protocol",
	"network",
	"timeout",
	"noDisplay",
	"captureFailed",
	"stopped",
	"expired",
	"blocked",
	"videoVerified",
	"videoUnverified",
] as const;
export type SkydiveResult = (typeof skydiveResults)[number];

export type ShareSurface = "monitor" | "window" | "browser" | "unknown";
export interface ShareHealth extends VideoHealth {
	surface: ShareSurface;
	audio: "off" | "unknown" | "sending" | "idle";
	recoveries: number;
	remaining: number;
}
export interface ShareReport {
	result: SkydiveResult;
	seconds: number;
	recoveries: number;
}

export interface ScreenSession {
	ask: (text: string) => boolean;
	preview?: MediaStream;
	setMic?: (enabled: boolean) => Promise<void>;
	clear: () => void;
	extend: () => void;
}
interface ScreenCallbacks {
	mode?: SkydiveMode;
	monitorOnly?: boolean;
	testCard?: boolean;
	health?: (health: ShareHealth) => void;
	ended?: (report: ShareReport) => void;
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
	const features = automationFeatures(connection);
	if (!features.skydive) return "unsupported";
	if (typeof RTCPeerConnection !== "function") return "unsupported";
	if (screen && !screen.testCard && !globalThis.navigator?.mediaDevices?.getDisplayMedia) return "noDisplay";
	const pc = new RTCPeerConnection({ iceServers: [] });
	let closed = false;
	let pending: string | undefined;
	let track: MediaStreamTrack | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let expiry: ReturnType<typeof setTimeout> | undefined;
	let retry: ReturnType<typeof setTimeout> | undefined;
	let watch: ReturnType<typeof setInterval> | undefined;
	let monitor: ReturnType<typeof videoMonitor> | undefined;
	let grace: ReturnType<typeof setTimeout> | undefined;
	let started: number | undefined;
	let deadline = 0;
	let recoveries = 0;
	let card: string | undefined;
	let draw: ReturnType<typeof setInterval> | undefined;
	let setMic: ScreenSession["setMic"];
	let micLive = false;
	let previousAudio: number | undefined;
	let audioState: ShareHealth["audio"] = "off";
	let micRevision = 0;
	let samplingAudio = false;
	const surface = (): ShareSurface => {
		const value = track?.getSettings().displaySurface;
		return value === "monitor" || value === "window" || value === "browser" ? value : "unknown";
	};
	let finish!: (result: SkydiveResult) => void;
	const done = new Promise<SkydiveResult>((resolve) => {
		finish = (result) => {
			if (closed) return;
			closed = true;
			resolve(result);
		};
	});
	const abort = () => finish("channelLost");
	const listeners = new AbortController();
	const options = { signal: listeners.signal };
	signal.addEventListener(
		"abort",
		() => finish(signal.reason === "accessLost" || signal.reason === "panelClosed" ? signal.reason : "stopped"),
		options,
	);
	const view = globalThis.window;
	const mode = screen?.testCard ? "read" : (screen?.mode ?? "read");
	const pointer = mode === "control" ? features.pointer : undefined;
	const requireDisplay = !screen?.testCard && (mode === "control" || screen?.monitorOnly);
	// displaySurface in getDisplayMedia is only a preference. Check the actual source.
	function checkDisplay() {
		if (!requireDisplay) return true;
		const actual = surface();
		if (actual === "monitor") return true;
		finish(actual === "unknown" ? "unknownSurface" : "wrongSurface");
		return false;
	}
	const authorized = () => client.connection === connection && automationFeatures(connection).skydive;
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
	const hide = () => finish("windowHidden");
	view?.addEventListener("pagehide", hide, options);
	view?.addEventListener("argon-window-prepare-hide", hide, options);
	view?.addEventListener("argon-window-hide", hide, options);
	const off = client.onConnectionChange(() => finish("gatewayLost"));
	const offWorker = client.onGlobalEvent((event) => {
		if (event.type === "worker_changed" && event.worker.slot === 0 && !event.worker.ready) finish("gatewayLost");
	});
	view.addEventListener(
		"storage",
		() => {
			if (!authorized()) finish("accessLost");
		},
		options,
	);

	function publish() {
		if (closed || !monitor || !sharing) return;
		screen?.health?.({
			...monitor.health(),
			audio: audioState,
			surface: surface(),
			recoveries,
			remaining: Math.max(0, Math.ceil((deadline - performance.now()) / 1000)),
		});
	}

	function extend() {
		if (closed || !authorized()) return;
		const left = deadline - performance.now();
		if (deadline && (left <= 0 || left > 60_000 || grace || approving)) return;
		deadline = (deadline || performance.now()) + 300_000;
		clearTimeout(expiry);
		expiry = setTimeout(() => finish("expired"), deadline - performance.now());
		publish();
	}

	function sampleAudio(sender: RTCRtpSender) {
		if (!micLive || samplingAudio) return;
		const revision = micRevision;
		samplingAudio = true;
		void audioHealth(sender).then((bytes) => {
			if (closed || revision !== micRevision) return;
			samplingAudio = false;
			audioState =
				bytes === undefined || previousAudio === undefined ? "unknown" : bytes > previousAudio ? "sending" : "idle";
			previousAudio = bytes;
			publish();
		});
	}

	function ask(channel: RTCDataChannel, question: string) {
		if (!authorized()) {
			finish("accessLost");
			return false;
		}
		const text = question.trim();
		if (closed || grace || queued || !text || new TextEncoder().encode(text).length > 8192) return false;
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
		if (ready.some(({ command }) => command.type === "computer.hangup")) return finish("remoteClosed");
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
		if (!authorized()) return finish("accessLost");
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
				if (card) {
					if (command.text.trim() === card) finish("videoVerified");
				} else screen.label(command.text.slice(0, 4096));
				success = true;
			}
			const change = frame && monitor?.fresh() && annotation(command_id, command, frame);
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
			let stream: MediaStream;
			if (screen.testCard) {
				// A disposable number appears only in the synthetic video, never in the prompt.
				const canvas = document.createElement("canvas");
				if (!canvas.captureStream) return finish("unsupported");
				canvas.width = 640;
				canvas.height = 360;
				const ctx = canvas.getContext("2d");
				if (!ctx) return finish("unsupported");
				card = String(10000 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 90000));
				stream = canvas.captureStream(5);
				let tick = 0;
				draw = setInterval(() => {
					ctx.fillStyle = tick++ % 2 ? "#fff" : "#f8f8f8";
					ctx.fillRect(0, 0, 640, 360);
					ctx.fillStyle = "#111";
					ctx.font = "bold 140px monospace";
					ctx.textAlign = "center";
					ctx.fillText(card!, 320, 220);
				}, 200);
			} else {
				try {
					progress("choosing");
					// Must run in the original click. Don't create a paid session until consent.
					stream = await navigator.mediaDevices.getDisplayMedia({
						audio: false,
						video: {
							...(requireDisplay ? { displaySurface: "monitor" } : {}),
							width: { max: 1920 },
							height: { max: 1080 },
							frameRate: { max: 10 },
						},
					});
				} catch {
					return finish("captureFailed");
				}
			}
			// A system picker may outlive a cancelled session or a closed dialog.
			track = closed ? undefined : stream.getVideoTracks()[0];
			for (const item of stream.getTracks()) if (item !== track) item.stop();
			if (track?.readyState !== "live") return finish("captureFailed");
			track.addEventListener("ended", () => finish("displayEnded"), options);
			track.addEventListener("mute", () => finish("displayMuted"), options);
			if (!authorized()) return finish("accessLost");
			if (!checkDisplay()) return;
			if (mode === "control" && !pointer) return finish("needMonitor");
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
		pc.onconnectionstatechange = pc.oniceconnectionstatechange = () => {
			if (closed) return;
			const states: string[] = [pc.connectionState, pc.iceConnectionState];
			if (states.includes("failed") || states.includes("closed")) return finish("mediaLost");
			if (states.includes("disconnected")) {
				// Only wait for an existing connection to recover. No new offer, capture or action replay.
				if (!sharing || pointer || card) return finish("mediaLost");
				if (grace) return;
				grace = setTimeout(() => finish("mediaLost"), 8000);
				void setMic?.(false);
				progress("reconnecting");
			} else if (grace && (states.includes("connected") || states.includes("completed"))) {
				if (!authorized()) return finish("accessLost");
				clearTimeout(grace);
				grace = undefined;
				recoveries++;
				progress(monitor?.fresh() ? "sharing" : "stalled");
				publish();
			}
		};
		await pc.setLocalDescription(await pc.createOffer());
		if (closed || !authorized()) return finish("accessLost");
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
				if (event.type === "error") {
					const code = event.error?.code;
					if (code === "forbidden" || code === "unauthorized") return finish("denied");
					if (code === "rate_limit_exceeded" || code === "insufficient_quota") return finish("limited");
					return finish("protocol");
				}
				if (event.type === "session.closed") return finish(confirmed ? "remoteClosed" : "protocol");
				if (event.type === "session.created") {
					if (confirmed || event.session?.id !== answer.sessionId) return finish("protocol");
					confirmed = true;
					if (!screen) return finish("success");
					if (!authorized()) return finish("accessLost");
					if (track?.readyState !== "live") return finish("displayEnded");
					if (track.muted) return finish("displayMuted");
					if (!checkDisplay()) return;
					// No screen frames are attached before the matching session confirmation.
					started = performance.now();
					extend();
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
					if (!authorized()) return finish("accessLost");
					if (track.muted || track.readyState !== "live") return finish(track.muted ? "displayMuted" : "displayEnded");
					clearTimeout(timer);
					if (card) {
						progress("verifying");
						timer = setTimeout(() => finish("videoUnverified"), 20000);
						// Give the remote decoder time to receive the first keyframe.
						retry = setTimeout(() => {
							sharing = true;
							if (
								!ask(channel, "Read the five digits in the image. Reply using computer.label with just those digits.")
							)
								finish("videoUnverified");
						}, 1000);
						return;
					}
					let stalled = false;
					let checking = false;
					watch = setInterval(async () => {
						if (closed) return;
						if (!authorized()) return finish("accessLost");
						if (track?.readyState !== "live") return finish("displayEnded");
						if (track.muted) return finish("displayMuted");
						if (!checkDisplay()) return;
						sampleAudio(audio.sender);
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
						if (!grace && idle !== stalled) progress(idle ? "stalled" : "sharing");
						stalled = idle;
						publish();
					}, 2000);
					sharing = true;
					if (!pointer && screen.mic) {
						setMic = skydiveMic(
							audio,
							channel,
							listeners.signal,
							() => !closed && !grace && authorized() && track?.readyState === "live" && !track.muted,
							(state) => {
								micRevision++;
								micLive = state === "live";
								samplingAudio = false;
								previousAudio = undefined;
								audioState = micLive ? "unknown" : "off";
								screen.mic?.(state);
								if (micLive) sampleAudio(audio.sender);
								publish();
							},
						);
					}
					screen.ready({
						ask: (text) => ask(channel, text),
						setMic,
						extend,
						clear,
						preview: mode === "read" ? undefined : new MediaStream([track]),
					});
					publish();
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
		const result = await done;
		screen?.ended?.({
			result,
			seconds: started === undefined ? 0 : Math.floor((performance.now() - started) / 1000),
			recoveries,
		});
		return result;
	} finally {
		off();
		offWorker();
		clearTimeout(timer);
		clearTimeout(expiry);
		clearTimeout(grace);
		clearTimeout(retry);
		clearInterval(watch);
		clearInterval(draw);
		listeners.abort();
		void pointer?.cancel().catch(() => {});
		track?.stop();
		pc.close();
	}
}
