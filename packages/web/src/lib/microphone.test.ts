import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { captureMeter, meterBarHeight, microphoneHint, prepareMicrophone } from "./microphone";

it("shows quiet speech above the idle bars and caps loud peaks at the meter height", () => {
	expect(meterBarHeight(0)).toBe(3);
	expect(meterBarHeight(0.05)).toBeCloseTo(6.2);
	expect(meterBarHeight(0.1)).toBeCloseTo(9.4);
	expect(meterBarHeight(1)).toBe(20);
});

it("ignores muted startup frames but does not wait forever for speech in a silent room", () => {
	const track = { enabled: true, muted: true };
	const level = vi.fn();
	const meter = captureMeter(track as MediaStreamTrack, 48000, level);
	meter(0, 48000);
	track.muted = false;
	meter(0, 47999);
	expect(level).not.toHaveBeenCalled();
	meter(0, 1);
	expect(level).toHaveBeenCalledWith(0);
});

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
