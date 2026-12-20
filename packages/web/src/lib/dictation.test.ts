import type { AgentClient } from "@argonium/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { dictationDeadline, dictationHint, startDictation } from "./dictation";

it("recognizes transcription 404s from current and older Gateways only", () => {
	expect(dictationHint(new Error("Transcription service returned HTTP 404."))).toBe("dictation.endpointMissing");
	expect(dictationHint(new Error("Service returned HTTP 404. Check the selected endpoint, key and quota."))).toBe(
		"dictation.endpointMissing",
	);
	expect(dictationHint(new Error("Service returned HTTP 401."))).toBeUndefined();
	expect(dictationHint(new Error("WebSocket HTTP 404."))).toBeUndefined();
});

function deferred<T>() {
	let resolve!: (value: T) => void;
	let reject!: (reason?: unknown) => void;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function setupAudioEnv(platform = "", vendor = "", maxTouchPoints = 0) {
	const worklet = deferred<void>();
	const trackStop = vi.fn();
	const contextClose = vi.fn(async () => undefined);
	const contextResume = vi.fn(async () => undefined);
	const sourceDisconnect = vi.fn();
	const nodeDisconnect = vi.fn();
	const port: { onmessage: ((event: MessageEvent<{ pcm: Int16Array; peak: number }>) => void) | null } = {
		onmessage: null,
	};
	const getUserMediaDeferred = deferred<MediaStream>();

	vi.stubGlobal("navigator", {
		platform,
		vendor,
		maxTouchPoints,
		mediaDevices: {
			getUserMedia: vi.fn(() => getUserMediaDeferred.promise),
		},
	});
	vi.stubGlobal(
		"AudioContext",
		class {
			state = "suspended";
			audioWorklet = {
				addModule: vi.fn(async () => {
					worklet.resolve();
				}),
			};
			resume = contextResume;
			close = contextClose;
			createMediaStreamSource = vi.fn(() => ({
				connect: vi.fn(),
				disconnect: sourceDisconnect,
			}));
		},
	);
	vi.stubGlobal(
		"AudioWorkletNode",
		class {
			port = port;
			connect = vi.fn();
			disconnect = nodeDisconnect;
		},
	);
	vi.stubGlobal("URL", {
		createObjectURL: vi.fn(() => "blob:worklet"),
		revokeObjectURL: vi.fn(),
	});

	const grantMic = () => {
		getUserMediaDeferred.resolve({
			getTracks: () => [{ stop: trackStop }],
			getAudioTracks: () => [{ enabled: true, muted: false, readyState: "live" }],
		} as unknown as MediaStream);
	};
	const emitPcm = (samples = 2400, value = 16384) => {
		const pcm = new Int16Array(samples).fill(value);
		port.onmessage?.({ data: { pcm, peak: Math.abs(value) / 32768 } } as MessageEvent<{
			pcm: Int16Array;
			peak: number;
		}>);
	};

	return { worklet: worklet.promise, grantMic, emitPcm, trackStop, contextClose, contextResume };
}

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("startDictation", () => {
	it.each(["permission", "first input", "ready", "cancelled"])(
		"reports only stalled local startup, not a pending gateway (%s)",
		async (stage) => {
			vi.useFakeTimers();
			const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
			const env = setupAudioEnv();
			const request = vi.fn(() => new Promise(() => {}));
			const controller = new AbortController();
			const pending = startDictation({ request } as unknown as AgentClient, { signal: controller.signal });
			if (stage !== "permission") {
				env.grantMic();
				await pending;
			}
			if (stage === "ready") env.emitPcm();
			if (stage === "cancelled") controller.abort();
			await vi.advanceTimersByTimeAsync(3000);
			if (stage === "ready" || stage === "cancelled") expect(warn).not.toHaveBeenCalled();
			else {
				expect(warn).toHaveBeenCalledWith(
					expect.stringContaining("[dictation]"),
					expect.objectContaining({
						microphone: stage === "permission" ? "pending" : "live",
						workletReady: true,
						connected: stage !== "permission",
					}),
				);
			}
			controller.abort();
			if (stage === "permission") await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		},
	);

	it.each([
		["MacIntel", "Apple Computer, Inc.", 0, false],
		["MacIntel", "Apple Computer, Inc.", 5, true],
		["MacIntel", "Google Inc.", 0, true],
		["Win32", "Google Inc.", 0, true],
	] as const)("sets echo cancellation for %s / %s / %i touch points", async (os, vendor, touch, echo) => {
		const env = setupAudioEnv(os, vendor, touch);
		const request = vi.fn(async () => ({ streamId: "mic" }));
		const pending = startDictation({ request } as unknown as AgentClient);
		env.grantMic();
		const recording = await pending;
		expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalledWith({
			audio: { channelCount: 1, echoCancellation: echo, noiseSuppression: true, autoGainControl: true },
		});
		recording.cancel();
	});

	it("detects missing capture support before prompting or opening a stream", async () => {
		setupAudioEnv();
		const request = vi.fn();
		const requestMicrophone = vi.fn();
		vi.stubGlobal("window", { argonDesktop: { requestMicrophone } });
		vi.stubGlobal("AudioWorkletNode", undefined);
		await expect(startDictation({ request } as unknown as AgentClient)).rejects.toMatchObject({
			name: "NotSupportedError",
		});
		expect(requestMicrophone).not.toHaveBeenCalled();
		expect(request).not.toHaveBeenCalled();
	});

	it("does not open a gateway stream or start capture after a denied desktop prompt", async () => {
		setupAudioEnv();
		const request = vi.fn();
		const denied = new DOMException("Microphone access denied", "NotAllowedError");
		vi.stubGlobal("window", { argonDesktop: { requestMicrophone: vi.fn().mockRejectedValue(denied) } });
		await expect(startDictation({ request } as unknown as AgentClient)).rejects.toBe(denied);
		expect(request).not.toHaveBeenCalled();
		expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
	});

	it("discards a late desktop grant after cancellation", async () => {
		setupAudioEnv();
		const request = vi.fn();
		const permission = deferred<void>();
		vi.stubGlobal("window", { argonDesktop: { requestMicrophone: () => permission.promise } });
		const controller = new AbortController();
		const pending = startDictation({ request } as unknown as AgentClient, { signal: controller.signal });
		controller.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		permission.resolve();
		await Promise.resolve();
		expect(request).not.toHaveBeenCalled();
		expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
	});

	it("rejects directly and stops mic tracks when audio.start fails before getUserMedia resolves", async () => {
		const env = setupAudioEnv();
		const startDeferred = deferred<{ streamId: string }>();
		const client = {
			request: vi.fn((method: string) => {
				if (method === "audio.start") return startDeferred.promise;
				return Promise.resolve({});
			}),
		} as unknown as AgentClient;
		const onError = vi.fn();

		const pending = startDictation(client, { onError });
		startDeferred.reject(new Error("no credentials"));
		await expect(pending).rejects.toThrow("no credentials");
		env.grantMic();
		await Promise.resolve();
		expect(onError).not.toHaveBeenCalled();
		expect(env.trackStop).toHaveBeenCalledOnce();
		expect(env.contextClose).toHaveBeenCalledOnce();
		expect(env.contextResume).toHaveBeenCalledOnce();
	});

	it("prepares the worklet during mic startup and flushes the first word even when finished before connection", async () => {
		const env = setupAudioEnv();
		const opening = deferred<{ streamId: string }>();
		const onLevel = vi.fn();
		const chunks: Buffer[] = [];
		const request = vi.fn(async (method: string, params: { data: string }) => {
			if (method === "audio.start") return opening.promise;
			if (method === "audio.append") chunks.push(Buffer.from(params.data, "base64"));
			return { text: "hello" };
		});
		const pending = startDictation({ request } as unknown as AgentClient, { onLevel });
		await env.worklet;
		env.grantMic();
		const rec = await pending;
		env.emitPcm(2400, 0);
		expect(onLevel).not.toHaveBeenCalled();
		env.emitPcm(2400, 10);
		expect(onLevel).toHaveBeenCalledOnce();
		env.emitPcm(21600, 2000);
		const finishing = rec.finish();
		expect(chunks).toHaveLength(0);
		opening.resolve({ streamId: "mic" });
		await expect(finishing).resolves.toBe("hello");
		const data = Buffer.concat(chunks);
		expect(data.length).toBe(52800);
		expect(data.readInt16LE(4800)).toBe(10);
		expect(data.readInt16LE(9600)).toBe(2000);
	});

	it("drops queued chunks on cancel without sending audio.append and sends audio.cancel", async () => {
		const env = setupAudioEnv();
		const startDeferred = deferred<{ streamId: string }>();
		const calls: Array<{ method: string; params: unknown }> = [];
		const client = {
			request: vi.fn((method: string, params: unknown) => {
				calls.push({ method, params });
				if (method === "audio.start") return startDeferred.promise;
				return Promise.resolve({});
			}),
		} as unknown as AgentClient;

		const pending = startDictation(client);
		env.grantMic();
		const dictation = await pending;

		// Buffer audio before audio.start resolves.
		env.emitPcm(2400);
		dictation.cancel();

		// Release the pending slot before the handshake responds.
		const { streamId } = calls[0]!.params as { streamId: string };
		expect(streamId).toBeTruthy();
		expect(calls[1]).toEqual({ method: "audio.cancel", params: { streamId } });
		startDeferred.resolve({ streamId });
		await Promise.resolve();
		await Promise.resolve();

		expect(calls.map((c) => c.method)).toEqual(["audio.start", "audio.cancel"]);
		expect(env.trackStop).toHaveBeenCalledOnce();
	});

	it("coalesces chunks produced while an audio.append is in flight and flushes in order on finish", async () => {
		const env = setupAudioEnv();
		const append1 = deferred<Record<string, never>>();
		const append2 = deferred<Record<string, never>>();
		let appendCount = 0;
		const appendedByteLengths: number[] = [];
		const calls: string[] = [];
		const onLevel = vi.fn();

		const client = {
			request: vi.fn((method: string, params: { streamId?: string; data?: string }) => {
				calls.push(method);
				if (method === "audio.start") return Promise.resolve({ streamId: "stream-1" });
				if (method === "audio.append") {
					appendCount++;
					appendedByteLengths.push(Buffer.from(params.data!, "base64").byteLength);
					return appendCount === 1 ? append1.promise : append2.promise;
				}
				if (method === "audio.finish") return Promise.resolve({ text: "hello world" });
				return Promise.resolve({});
			}),
		} as unknown as AgentClient;

		const pending = startDictation(client, { onLevel });
		env.grantMic();
		const dictation = await pending;

		// First chunk triggers the first audio.append (4800 bytes).
		env.emitPcm(2400);
		await Promise.resolve();
		expect(appendCount).toBe(1);

		// Two more chunks arrive while the first append is still in flight.
		env.emitPcm(2400);
		env.emitPcm(2400);
		expect(appendCount).toBe(1);
		expect(onLevel).toHaveBeenCalledTimes(3);
		// A stalled upload must not turn each audio render quantum into a meter bar.
		env.emitPcm(128);
		env.emitPcm(128);
		expect(onLevel).toHaveBeenCalledTimes(3);

		const finishing = dictation.finish();
		append1.resolve({});
		await Promise.resolve();
		await Promise.resolve();

		// Buffered chunks and the two render quanta should be coalesced into one append.
		expect(appendCount).toBe(2);
		expect(appendedByteLengths).toEqual([4800, 10112]);

		append2.resolve({});
		await expect(finishing).resolves.toBe("hello world");
		expect(calls).toEqual(["audio.start", "audio.append", "audio.append", "audio.finish"]);
	});
});

describe("dictation bound to the window reservation", () => {
	function recording() {
		const env = setupAudioEnv();
		const target = new AbortController();
		const transcript = deferred<{ text: string }>();
		const finishing = deferred<void>();
		const request = vi.fn((method: string) => {
			if (method === "audio.start") return Promise.resolve({ streamId: "mic" });
			if (method === "audio.finish") {
				finishing.resolve();
				return transcript.promise;
			}
			return Promise.resolve({});
		});
		const socket = { connection: { status: "connected" }, request };
		const start = () => startDictation(socket as unknown as AgentClient, { signal: target.signal });
		const calls = () => request.mock.calls.map(([method]) => method);
		return { ...env, start, socket, target, calls, transcript, finishing: finishing.promise };
	}

	it("does not request microphone access or a stream for a revoked target", async () => {
		const mic = recording();
		mic.target.abort();
		await expect(mic.start()).rejects.toMatchObject({ name: "AbortError" });
		expect(navigator.mediaDevices.getUserMedia).not.toHaveBeenCalled();
		expect(mic.calls()).toEqual([]);
	});

	it("cancels the stream before a pending permission prompt resolves and discards a late grant", async () => {
		const mic = recording();
		const pending = mic.start();
		await Promise.resolve();
		mic.target.abort();
		expect(mic.calls()).toEqual(["audio.start", "audio.cancel"]);
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		mic.grantMic();
		await Promise.resolve();
		expect(mic.trackStop).toHaveBeenCalledOnce();
		expect(mic.contextClose).toHaveBeenCalledOnce();
		expect(mic.calls()).toEqual(["audio.start", "audio.cancel"]);
	});

	it("cancels even when the audio context never resumes", async () => {
		const mic = recording();
		mic.contextResume.mockReturnValueOnce(new Promise<undefined>(() => {}));
		const pending = mic.start();
		mic.grantMic();
		await mic.worklet;
		mic.target.abort();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(mic.trackStop).toHaveBeenCalledOnce();
		expect(mic.contextClose).toHaveBeenCalledOnce();
		expect(mic.calls()).toEqual(["audio.start", "audio.cancel"]);
	});

	it("stops microphone tracks synchronously during worklet setup", async () => {
		const mic = recording();
		const pending = mic.start();
		mic.grantMic();
		await mic.worklet;
		mic.target.abort();
		expect(mic.trackStop).toHaveBeenCalledOnce();
		expect(mic.contextClose).toHaveBeenCalledOnce();
		await expect(pending).rejects.toMatchObject({ name: "AbortError" });
		expect(mic.contextResume).toHaveBeenCalledOnce();
		expect(mic.calls()).toEqual(["audio.start", "audio.cancel"]);
	});

	it("never queues buffered audio and finish for a replacement connection before UI cleanup", async () => {
		const mic = recording();
		mic.grantMic();
		const active = await mic.start();
		mic.emitPcm(128);
		mic.socket.connection = { status: "connected" };
		mic.emitPcm();
		mic.transcript.resolve({ text: "discard" });
		await expect(active.finish()).resolves.toBe("");
		expect(mic.calls()).toEqual(["audio.start"]);
		expect(mic.trackStop).toHaveBeenCalledOnce();
	});

	it("cancels a stream when the finish request fails", async () => {
		const mic = recording();
		mic.grantMic();
		const active = await mic.start();
		const result = active.finish();
		await mic.finishing;
		mic.transcript.reject(new Error("timeout"));
		await expect(result).rejects.toThrow("timeout");
		expect(mic.calls()).toEqual(["audio.start", "audio.finish", "audio.cancel"]);
	});

	it("drops queued audio on disconnect without queuing cancellation for another socket", async () => {
		const mic = recording();
		mic.grantMic();
		const active = await mic.start();
		mic.emitPcm(128);
		mic.socket.connection = { status: "disconnected" };
		mic.target.abort();
		mic.emitPcm();
		await expect(active.finish()).resolves.toBe("");
		expect(mic.calls()).toEqual(["audio.start"]);
		expect(mic.trackStop).toHaveBeenCalledOnce();
	});

	it("drops a delayed transcript if the reservation was revoked after finishing", async () => {
		const mic = recording();
		mic.grantMic();
		const active = await mic.start();
		const result = active.finish();
		await mic.finishing;
		mic.target.abort();
		mic.transcript.resolve({ text: "old draft" });
		await expect(result).resolves.toBe("");
		expect(mic.calls()).toEqual(["audio.start", "audio.finish", "audio.cancel"]);
		expect(mic.trackStop).toHaveBeenCalledOnce();
	});

	it("replaces startup and recording deadlines, cancels stalled recognition and drops late text", async () => {
		vi.useFakeTimers();
		const mic = recording();
		const deadline = dictationDeadline(mic.target.signal, () => mic.target.abort());
		deadline("starting");
		mic.grantMic();
		const active = await mic.start();
		deadline("recording");
		mic.emitPcm();
		vi.advanceTimersByTime(31_000);
		expect(mic.target.signal.aborted).toBe(false);
		deadline("transcribing");
		const result = active.finish();
		await mic.finishing;
		vi.advanceTimersByTime(60_000);
		expect(mic.calls()).toEqual(["audio.start", "audio.append", "audio.finish", "audio.cancel"]);
		mic.transcript.resolve({ text: "late" });
		await expect(result).resolves.toBe("");
		expect(vi.getTimerCount()).toBe(0);
	});

	it("keeps the transcript for a live target and releases the abort listener after finishing", async () => {
		const mic = recording();
		mic.grantMic();
		const active = await mic.start();
		const result = active.finish();
		mic.transcript.resolve({ text: "current draft" });
		await expect(result).resolves.toBe("current draft");
		mic.target.abort();
		expect(mic.calls()).toEqual(["audio.start", "audio.finish"]);
	});
});

it("discards an in-flight microphone grant on resident close even without a component listener", async () => {
	const audio = setupAudioEnv();
	vi.stubGlobal("window", new EventTarget());
	const request = vi.fn(async () => ({ streamId: "mic" }));
	const starting = startDictation({ request } as unknown as AgentClient);
	window.dispatchEvent(new Event("argon-window-hide"));
	audio.grantMic();
	await expect(starting).rejects.toMatchObject({ name: "AbortError" });
	expect(audio.trackStop).toHaveBeenCalledOnce();
	expect(request).toHaveBeenCalledWith("audio.cancel", { streamId: "mic" });
});
