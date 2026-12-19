import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { microphoneHint, prepareMicrophone } from "./microphone";

beforeEach(() => {
	vi.stubGlobal("AudioContext", class {});
	vi.stubGlobal("AudioWorkletNode", class {});
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn() } });
});
afterEach(() => vi.unstubAllGlobals());

it.each([
	["NotAllowedError", "dictation.micDenied"],
	["NotFoundError", "dictation.micMissing"],
	["NotReadableError", "dictation.micBusy"],
	["NotSupportedError", "dictation.micUnsupported"],
])("only diagnoses capture failures for %s", async (name, hint) => {
	const error = new DOMException("capture", name);
	vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: vi.fn().mockRejectedValue(error) } });
	await expect(prepareMicrophone().open({})).rejects.toBe(error);
	expect(microphoneHint(error)).toBe(hint);
	expect(microphoneHint(new DOMException("playback", name))).toBeUndefined();
});

it("distinguishes native microphone consent from playback denial", async () => {
	const error = new DOMException("prompt", "NotAllowedError");
	vi.stubGlobal("window", { argonDesktop: { requestMicrophone: vi.fn().mockRejectedValue(error) } });
	await expect(prepareMicrophone().consent).rejects.toBe(error);
	expect(microphoneHint(error)).toBe("dictation.micDeniedLinux");
	expect(microphoneHint(new DOMException("playback", "NotAllowedError"))).toBeUndefined();
});

it.each([true, false])(
	"silences capture before hiding, including pending consent (%s), and rolls back failed hides",
	async (pending) => {
		vi.stubGlobal("window", new EventTarget());
		const active = { enabled: true, readyState: "live" };
		const silent = { enabled: false, readyState: "live" };
		const stream = { getTracks: () => [], getAudioTracks: () => [active, silent] };
		vi.stubGlobal("navigator", { mediaDevices: { getUserMedia: async () => stream } });
		const c = new AbortController();
		const stop = vi.fn(() => c.abort());
		const mic = prepareMicrophone(c.signal, stop);
		const grant = mic.open({});
		if (!pending) await grant;
		window.dispatchEvent(new Event("argon-window-prepare-hide"));
		await grant;
		expect(active.enabled).toBe(false);
		window.dispatchEvent(new Event("argon-window-hide-cancelled"));
		expect(active.enabled).toBe(true);
		expect(silent.enabled).toBe(false);
		expect(stop).not.toHaveBeenCalled();
		window.dispatchEvent(new Event("argon-window-prepare-hide"));
		window.dispatchEvent(new Event("argon-window-hide"));
		window.dispatchEvent(new Event("argon-window-hide"));
		expect(stop).toHaveBeenCalledOnce();
		expect(active.enabled).toBe(false);
	},
);
