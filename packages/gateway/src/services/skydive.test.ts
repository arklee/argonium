import { expect, it, vi } from "vitest";
import type { ClientConnection } from "../server.ts";
import type { AiServices } from "./config.ts";
import type { requestJson } from "./http.ts";
import { skydiveHandlers } from "./skydive.ts";

const client = { via: "direct", loopback: true } as ClientConnection;
const sdp = [
	"v=0",
	"m=audio 9 UDP/TLS/RTP/SAVPF 111",
	"a=rtpmap:111 opus/48000/2",
	"m=video 9 UDP/TLS/RTP/SAVPF 96",
	"a=rtpmap:96 H264/90000",
	"m=application 9 UDP/DTLS/SCTP webrtc-datachannel",
	"",
].join("\r\n");
const params = { source: "provider:codex", sdp };
function setup() {
	const target = {
		key: "secret",
		codexOAuth: true,
		headers: { "chatgpt-account-id": "account", other: "private" },
		url: "https://chatgpt.com/backend-api/codex",
	};
	const liveTarget = vi.fn(async () => target);
	const request = vi.fn<typeof requestJson>(async () => ({
		transport: { type: "webrtc", sdp },
		session: { id: "rtc_test", private: "hidden" },
	}));
	const offer = skydiveHandlers({ liveTarget } as unknown as AiServices, request, "macos")["skydive.offer"]!;
	return { offer, request, target, liveTarget };
}

it("only sends the selected account to the fixed Skydive endpoint and returns no credentials", async () => {
	const { offer, request } = setup();
	expect(await offer(params, client)).toEqual({ sessionId: "rtc_test", sdp });
	expect(request.mock.calls[0]?.[2]).not.toHaveProperty("session.context");
	expect(request).toHaveBeenCalledWith(
		"https://chatgpt.com/realtime/sd",
		{ authorization: "Bearer secret", "chatgpt-account-id": "account", "user-agent": "Argonium SkydiveEvents/1" },
		expect.objectContaining({
			session: expect.objectContaining({ type: "skydive" }),
			transport: { type: "webrtc", dcid: 0, sdp },
		}),
		expect.any(AbortSignal),
		256 * 1024,
	);
});

it("uses fixed read-only instructions, never caller-supplied session fields", async () => {
	const { offer, request } = setup();
	const input = { ...params, readOnly: true as const, context: "custom", tools: ["custom"] };
	await offer(input, client);
	expect(request.mock.calls[0]?.[2]).toMatchObject({
		session: {
			context: expect.stringContaining("computer.label"),
			computer: { inspect: false },
			tools: [],
		},
	});
});

it("rejects relay and non-local connections and missing media before resolving credentials", async () => {
	const { offer, liveTarget } = setup();
	await expect(offer(params, { ...client, via: "relay" })).rejects.toThrow();
	await expect(offer(params, { ...client, loopback: false })).rejects.toThrow();
	await expect(offer({ ...params, sdp: sdp.replace("H264", "VP8") }, client)).rejects.toThrow();
	expect(liveTarget).not.toHaveBeenCalled();
});

it("does not reuse API keys or custom endpoints and rejects invalid answers", async () => {
	const { offer, target, request } = setup();
	target.codexOAuth = false;
	await expect(offer(params, client)).rejects.toThrow();
	target.codexOAuth = true;
	target.url = "https://other.example";
	await expect(offer(params, client)).rejects.toThrow();
	expect(request).not.toHaveBeenCalled();
	target.url = "";
	request.mockResolvedValueOnce({ transport: { type: "webrtc", sdp: "" }, session: { id: "x", private: "secret" } });
	await expect(offer(params, client)).rejects.toThrow("Invalid Skydive WebRTC answer.");
});
