import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvironmentInfo, PROTOCOL_VERSION } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { loadConfig } from "../config.ts";
import { DeviceStore } from "../devices.ts";
import { type ClientConnection, createGatewayServer } from "../server.ts";
import { AiServices } from "./config.ts";
import type { requestJson } from "./http.ts";
import { skydiveHandlers } from "./skydive.ts";

const client = { via: "direct", loopback: true, localDesktop: true } as ClientConnection;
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

it("only advertises signaling to the embedded Desktop on its own gateway", async () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-skydive-"));
	const config = loadConfig({ ARGONIUM_HOME: home });
	const devices = new DeviceStore(home);
	const handle = vi.fn(async () => ({}));
	const server = createGatewayServer({
		config,
		devices,
		environment: {} as EnvironmentInfo,
		capabilities: ["aiServices"],
		desktopMethods: ["skydive.offer"],
		handle,
	});
	try {
		function advertises({
			remote = "127.0.0.1",
			via = "direct" as "direct" | "relay",
			desktopOrigin = true,
			token = config.token,
		} = {}) {
			const send = vi.fn();
			let receive!: (value: string) => void;
			server.accept({
				via,
				remote,
				desktopOrigin,
				send,
				close: vi.fn(),
				onClose: vi.fn(),
				onMessage: (fn) => {
					receive = fn;
				},
			});
			receive(JSON.stringify({ kind: "hello", protocolVersion: PROTOCOL_VERSION, token, clientName: "desktop" }));
			const welcome = JSON.parse(send.mock.calls[0]![0]);
			expect(welcome.kind).toBe("welcome");
			expect(welcome.capabilities).toContain("aiServices");
			handle.mockClear();
			receive(JSON.stringify({ kind: "request", id: "1", method: "skydive.offer", params: {} }));
			if (!welcome.capabilities.includes("skydive.offer")) {
				expect(handle).not.toHaveBeenCalled();
				expect(JSON.parse(send.mock.calls[1]![0])).toMatchObject({ ok: false, error: { code: "forbidden" } });
			} else expect(handle).toHaveBeenCalledOnce();
			return welcome.capabilities.includes("skydive.offer");
		}
		expect(advertises()).toBe(false);
		config.desktopPipe = true;
		expect(advertises()).toBe(true);
		expect(advertises({ desktopOrigin: false })).toBe(false);
		expect(advertises({ via: "relay" })).toBe(false);
		expect(advertises({ remote: "192.168.1.10" })).toBe(false);
		expect(advertises({ token: devices.redeem(devices.createPairing().code)!.token })).toBe(false);
	} finally {
		await server.close();
		rmSync(home, { recursive: true, force: true });
	}
});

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

it("rejects unrelated providers before credential access and discards an account changed during lookup", async () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-skydive-"));
	try {
		const getAuth = vi.fn();
		const models = {
			revision: 1,
			providers: async () => [
				{ id: "api", type: "openai", name: "API", stored: "api_key", auth: { configured: true } },
				{ id: "codex", type: "openai-codex", name: "ChatGPT", stored: "oauth", auth: { configured: true } },
			],
			models: { getAuth },
		};
		const services = new AiServices(
			{ home, providerEnv: {} },
			models as unknown as ConstructorParameters<typeof AiServices>[1],
		);
		const { request } = setup();
		const offer = skydiveHandlers(services, request, "macos")["skydive.offer"]!;
		await expect(offer({ ...params, source: "provider:api" }, client)).rejects.toMatchObject({ code: "unauthorized" });
		expect(getAuth).not.toHaveBeenCalled();
		getAuth.mockImplementationOnce(async () => {
			models.revision++;
			const claim = { "https://api.openai.com/auth": { chatgpt_account_id: "previous" } };
			return {
				auth: {
					apiKey: `a.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.b`,
					baseUrl: "https://chatgpt.com/backend-api",
				},
			};
		});
		await expect(offer(params, client)).rejects.toMatchObject({ code: "unauthorized" });
		expect(getAuth).toHaveBeenCalledExactlyOnceWith("codex");
		expect(request).not.toHaveBeenCalled();
		getAuth.mockResolvedValueOnce({ auth: { apiKey: "test", baseUrl: "https://api.openai.com/v1" } });
		await expect(services.liveTarget("provider:api")).resolves.toMatchObject({ key: "test" });
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

it("uses the active OAuth token's account claim rather than configured headers", async () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-skydive-"));
	try {
		const claim = { "https://api.openai.com/auth": { chatgpt_account_id: "active" } };
		const auth = {
			apiKey: `a.${Buffer.from(JSON.stringify(claim)).toString("base64url")}.b`,
			baseUrl: "https://chatgpt.com/backend-api",
			headers: { "ChatGPT-Account-Id": "stale" },
		};
		const models = {
			revision: 1,
			providers: async () => [
				{ id: "codex", type: "openai-codex", name: "ChatGPT", stored: "oauth", auth: { configured: true } },
			],
			models: { getAuth: async () => ({ auth }) },
		} as unknown as ConstructorParameters<typeof AiServices>[1];
		const services = new AiServices({ home, providerEnv: {} }, models);
		const { request } = setup();
		const offer = skydiveHandlers(services, request, "windows")["skydive.offer"]!;
		await offer(params, client);
		expect(request.mock.calls[0]?.[1]).toMatchObject({
			authorization: `Bearer ${auth.apiKey}`,
			"chatgpt-account-id": "active",
		});
		auth.apiKey = "missing-claim";
		await expect(offer(params, client)).rejects.toThrow();
		expect(request).toHaveBeenCalledTimes(1);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});

it("uses fixed read-only instructions", async () => {
	const { offer, request } = setup();
	await offer({ ...params, readOnly: true }, client);
	expect(request.mock.calls[0]?.[2]).toMatchObject({
		session: {
			context: expect.stringContaining("typed or spoken questions"),
			computer: { inspect: false },
			tools: [],
		},
	});
	expect(request.mock.calls[0]?.[2]).toMatchObject({
		session: { context: expect.stringContaining("computer.label text only") },
	});
});

it.each(["guide", "control"] as const)("limits %s sessions to fixed capabilities", async (mode) => {
	const { offer, request } = setup();
	const input = { ...params, mode };
	await offer(input, client);
	expect(request.mock.calls[0]?.[2]).toMatchObject({
		session: {
			context: expect.stringContaining(
				mode === "guide" ? "Wait for typed or spoken requests." : "Wait for typed requests.",
			),
		},
	});
	expect(request.mock.calls[0]?.[2]).toMatchObject({
		session: {
			context: expect.stringContaining("draw annotations"),
			computer: { inspect: false },
			tools: [],
		},
	});
	expect(request.mock.calls[0]?.[2]).toMatchObject({
		session: {
			context: expect.stringContaining(
				mode === "guide" ? "Do not perform any desktop actions" : "move the pointer or perform a single left click",
			),
		},
	});
});

it("rejects unknown fields, invalid modes and malformed signaling before credential resolution", async () => {
	const { offer, liveTarget } = setup();
	for (const input of [
		null,
		{ ...params, context: "custom", tools: ["custom"] },
		{ ...params, mode: "control", readOnly: true },
		{ ...params, mode: "guide", readOnly: false },
		{ ...params, mode: "probe" },
		{ ...params, readOnly: false },
		{ ...params, source: " " },
		{ ...params, source: "provider:../codex" },
		{ ...params, source: "provider:provider:codex" },
		{ ...params, source: "provider:codex\0" },
		{ ...params, sdp: sdp.replace("v=0", "v=01") },
		{ ...params, sdp: sdp.replace("rtpmap:96", "rtpmap:97") },
		{ ...params, sdp: sdp.replaceAll("96", "128") },
		{ ...params, sdp: sdp.replace("video 9", "video 0") },
		{ ...params, sdp: sdp.replace("datachannel", "datachannelX") },
		{ ...params, sdp: `${sdp}m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n` },
	]) {
		await expect(offer(input as typeof params, client)).rejects.toMatchObject({ code: "bad_request" });
	}
	expect(liveTarget).not.toHaveBeenCalled();
});

it("does not expose provider lookup errors or send control characters from token claims", async () => {
	const { offer, liveTarget, target, request } = setup();
	liveTarget.mockRejectedValueOnce(new Error("secret"));
	await expect(offer(params, client)).rejects.toMatchObject({
		code: "unauthorized",
		message: expect.not.stringContaining("secret"),
	});
	target.headers["chatgpt-account-id"] = "account\0";
	await expect(offer(params, client)).rejects.toThrow("Select a signed-in");
	expect(request).not.toHaveBeenCalled();
});

it("blocks redirects, bounds signaling time and keeps HTTP errors private", async () => {
	const { liveTarget } = setup();
	const offer = skydiveHandlers({ liveTarget } as unknown as AiServices, undefined, "macos")["skydive.offer"]!;
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response("secret", { status: 403 }))
		.mockRejectedValue(new Error("secret"));
	const timeout = vi.spyOn(AbortSignal, "timeout");
	vi.stubGlobal("fetch", fetch);
	try {
		await expect(offer(params, client)).rejects.toThrow(/^Service returned HTTP 403\.(?!.*secret)/);
		expect(timeout).toHaveBeenCalledWith(15000);
		expect(fetch.mock.calls[0]?.[1]).toMatchObject({ redirect: "error", signal: timeout.mock.results[0]?.value });
		await expect(offer(params, client)).rejects.toMatchObject({
			code: "bad_request",
			message: expect.not.stringContaining("secret"),
		});
		timeout.mockReturnValueOnce(AbortSignal.abort());
		await expect(offer(params, client)).rejects.toThrow("Service request cancelled or timed out.");
	} finally {
		timeout.mockRestore();
		vi.unstubAllGlobals();
	}
});

it("rejects relay and non-local connections and missing media before resolving credentials", async () => {
	const { offer, liveTarget } = setup();
	await expect(offer(params, { ...client, via: "relay" })).rejects.toThrow();
	await expect(offer(params, { ...client, localDesktop: false })).rejects.toThrow();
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
