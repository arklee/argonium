// Playback, device selection and WebRTC can throw the same DOM exceptions.
// Preserve the original error but only label failures from capture itself.
const captureErrors = new WeakSet<DOMException>();
// Skydive and settings previews have no chat session to reserve. Share the
// device lock with calls and dictation, including pending OS permission prompts.
let owner: AbortSignal | undefined;

function captureFailure(error: unknown): never {
	if (error instanceof DOMException) captureErrors.add(error);
	throw error;
}

// One owner for consent, tracks and resident-window events. Ending a recording
// detaches the hide listeners without cancelling a pending transcription.
export function prepareMicrophone(parent?: AbortSignal, onHide?: () => void) {
	parent?.throwIfAborted();
	checkMicrophoneSupport();
	const hidden = new AbortController();
	const signal = parent ? AbortSignal.any([parent, hidden.signal]) : hidden.signal;
	const listeners = new AbortController();
	const options = { signal: listeners.signal };
	let preparing = false;
	let current: MediaStream | undefined;
	const muted = new Set<MediaStreamTrack>();

	function stop() {
		if (owner === listeners.signal) owner = undefined;
		listeners.abort();
		for (const track of current?.getTracks() ?? []) track.stop();
		current = undefined;
		muted.clear();
	}
	function pause() {
		preparing = true;
		for (const track of current?.getAudioTracks() ?? []) {
			if (track.enabled) {
				track.enabled = false;
				muted.add(track);
			}
		}
	}
	function restore() {
		preparing = false;
		for (const track of muted) if (track.readyState === "live") track.enabled = true;
		muted.clear();
	}
	function hide() {
		hidden.abort();
		onHide?.();
	}
	signal.addEventListener("abort", stop, options);
	const view = globalThis.window;
	view?.addEventListener?.("argon-window-prepare-hide", pause, options);
	view?.addEventListener?.("argon-window-hide-cancelled", restore, options);
	view?.addEventListener?.("argon-window-hide", hide, options);

	// Keep the user gesture on platforms without a native consent step.
	const consent = view?.argonDesktop?.requestMicrophone?.().then(
		() => signal.throwIfAborted(),
		(error) => {
			stop();
			captureFailure(error);
		},
	);
	async function open(audio: MediaTrackConstraints) {
		if (consent) await consent;
		listeners.signal.throwIfAborted();
		try {
			if (owner) throw new DOMException("Microphone already in use", "NotReadableError");
			owner = listeners.signal;
			current = await navigator.mediaDevices.getUserMedia({ audio });
		} catch (error) {
			stop();
			return captureFailure(error);
		}
		// The OS can grant access after cancellation or a failed Gateway handshake.
		if (listeners.signal.aborted) {
			stop();
			throw new DOMException("Recording ended", "AbortError");
		}
		if (preparing) pause();
		return current;
	}
	return { signal, consent, open, stop };
}

function checkMicrophoneSupport() {
	if (
		globalThis.isSecureContext === false ||
		!navigator.mediaDevices?.getUserMedia ||
		typeof AudioContext === "undefined" ||
		typeof AudioWorkletNode === "undefined"
	)
		captureFailure(new DOMException("Microphone capture unavailable", "NotSupportedError"));
}

// A granted track can still be warming up and outputting zeros. Drive the
// recording indicator from the capture path, never gate the audio itself.
export function captureMeter(track: MediaStreamTrack, rate: number, onLevel?: (peak: number) => void) {
	let silentSamples = 0;
	let started = false;
	return (peak: number, samples: number) => {
		if (!started) {
			if (track.muted || !track.enabled) {
				silentSamples = 0;
				return;
			}
			// Noise suppression can also produce absolute silence in a quiet room.
			silentSamples += samples;
			if (peak === 0 && silentSamples < rate) return;
			started = true;
		}
		onLevel?.(peak);
	};
}

/** Bar height in CSS pixels for a normalized microphone peak. */
export function meterBarHeight(peak: number) {
	return Math.min(20, 3 + peak * 64);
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
