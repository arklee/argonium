// Playback, device selection and WebRTC can throw the same DOM exceptions.
// Preserve the original error but only label failures from capture itself.
const captureErrors = new WeakSet<DOMException>();

function captureFailure(error: unknown): never {
	if (error instanceof DOMException) captureErrors.add(error);
	throw error;
}

export function requestMicrophone() {
	return globalThis.window?.argonDesktop?.requestMicrophone?.().catch(captureFailure);
}

// The native host waits for prepare before hiding a resident window. Mute
// even a late grant during this interval, and restore only tracks we muted
// if hiding fails. A successful hide ends the session through its owner.
const captures = new WeakMap<AbortSignal, (stream: MediaStream) => void>();

export function stopOnWindowHide(signal: AbortSignal, stop: () => void) {
	const listeners = new AbortController();
	const options = { signal: listeners.signal };
	let preparing = false;
	let current: MediaStream | undefined;
	const muted = new Set<MediaStreamTrack>();
	const pause = () => {
		preparing = true;
		for (const track of current?.getAudioTracks() ?? []) {
			if (track.enabled) {
				track.enabled = false;
				muted.add(track);
			}
		}
	};
	captures.set(signal, (stream) => {
		current = stream;
		if (preparing) pause();
	});
	window.addEventListener("argon-window-prepare-hide", pause, options);
	window.addEventListener(
		"argon-window-hide-cancelled",
		() => {
			preparing = false;
			for (const track of muted) if (track.readyState === "live") track.enabled = true;
			muted.clear();
		},
		options,
	);
	window.addEventListener("argon-window-hide", stop, options);
	const detach = () => {
		captures.delete(signal);
		listeners.abort();
	};
	signal.addEventListener("abort", detach, { once: true });
	return detach;
}

// Install cleanup on the original capture promise, including late grants
// that arrive after the caller has already aborted the session.
export function openMicrophone(
	audio: MediaTrackConstraints,
	onStream: (stream: MediaStream) => MediaStream,
	signal?: AbortSignal,
) {
	try {
		return navigator.mediaDevices.getUserMedia({ audio }).then((stream) => {
			if (signal) captures.get(signal)?.(stream);
			return onStream(stream);
		}, captureFailure);
	} catch (error) {
		return captureFailure(error);
	}
}

export function checkMicrophoneSupport() {
	if (
		globalThis.isSecureContext === false ||
		!navigator.mediaDevices?.getUserMedia ||
		typeof AudioContext === "undefined" ||
		typeof AudioWorkletNode === "undefined"
	)
		captureFailure(new DOMException("Microphone capture unavailable", "NotSupportedError"));
}

export function microphoneHint(error: unknown) {
	if (!(error instanceof DOMException) || !captureErrors.has(error)) return;
	switch (error.name) {
		case "NotAllowedError":
		case "SecurityError":
			return globalThis.window?.argonDesktop?.requestMicrophone ? "dictation.micDeniedLinux" : "dictation.micDenied";
		case "NotFoundError":
		case "OverconstrainedError":
			return "dictation.micMissing";
		case "NotReadableError":
			return "dictation.micBusy";
		case "NotSupportedError":
			return "dictation.micUnsupported";
	}
}
