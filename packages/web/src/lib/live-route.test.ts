import type { AgentClient } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { preferGateway, rememberRoute, tryDirect } from "./live-route";

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

function fixture(fallback = true) {
	vi.useFakeTimers();
	const controller = new AbortController();
	const fail = vi.fn(),
		delegate = vi.fn(),
		close = vi.fn();
	const request = vi.fn(async () => ({ sdp: "answer" }));
	const dc = {
		readyState: "connecting",
		onopen: () => {},
		onerror: () => {},
		onmessage: (_msg: { data: string }) => {},
	};
	vi.stubGlobal(
		"Audio",
		class {
			pause() {}
		},
	);
	vi.stubGlobal(
		"RTCPeerConnection",
		class {
			close = close;
			addTrack() {}
			createDataChannel() {
				return dc;
			}
			createOffer() {
				return {};
			}
			localDescription = { sdp: "offer" };
			setLocalDescription() {}
			setRemoteDescription() {}
		},
	);
	const start = () =>
		tryDirect(
			{ request } as unknown as AgentClient,
			"source",
			{ getAudioTracks: () => [{}] } as MediaStream,
			controller.signal,
			fallback,
			undefined,
			() => delegate,
			fail,
		);
	return { start, fail, delegate, close, request, controller, dc };
}
it("only retries a stalled media connection after closing the peer, ignoring late tasks", async () => {
	const t = fixture();
	const done = t.start();
	await vi.advanceTimersByTimeAsync(3501);
	expect(await done).toBe(false);
	expect(t.close).toHaveBeenCalledOnce();
	t.dc.onopen();
	t.dc.onmessage({
		data: JSON.stringify({
			type: "delegation.created",
			item: { id: "a", target: "client", type: "delegation", content: [] },
		}),
	});
	t.dc.onerror();
	expect(t.delegate).not.toHaveBeenCalled();
	expect(t.fail).not.toHaveBeenCalled();
});
it("does not start another session for provider, authentication or quota errors", async () => {
	const t = fixture();
	t.request.mockRejectedValueOnce(new Error("HTTP 401"));
	await expect(t.start()).rejects.toThrow("401");
	expect(t.close).toHaveBeenCalledOnce();
});
it("does not fall back on hangup", async () => {
	const t = fixture();
	const done = t.start();
	await vi.advanceTimersByTimeAsync(10);
	t.controller.abort();
	await expect(done).rejects.toMatchObject({ name: "AbortError" });
	expect(t.close).toHaveBeenCalledOnce();
});
it("keeps an established call on the same route", async () => {
	const t = fixture();
	const done = t.start();
	await vi.advanceTimersByTimeAsync(10);
	t.dc.readyState = "open";
	t.dc.onopen();
	expect(await done).toBe(true);
	await vi.advanceTimersByTimeAsync(4000);
	expect(t.close).not.toHaveBeenCalled();
	t.dc.onerror();
	expect(t.fail).toHaveBeenCalledOnce();
	t.controller.abort();
});
it("keeps direct-only mode free of fallback timeouts", async () => {
	const t = fixture(false);
	const done = t.start();
	await vi.advanceTimersByTimeAsync(5000);
	expect(t.close).not.toHaveBeenCalled();
	t.dc.onerror();
	await expect(done).rejects.toThrow();
});
it("scopes the temporary route to the live connection and provider", () => {
	vi.useFakeTimers();
	const client = { connection: {} } as AgentClient;
	rememberRoute(client, "a", true);
	expect(preferGateway(client, "a")).toBe(true);
	expect(preferGateway(client, "b")).toBe(false);
	expect(preferGateway({ connection: {} } as AgentClient, "a")).toBe(false);
	vi.advanceTimersByTime(300001);
	expect(preferGateway(client, "a")).toBe(false);
});
