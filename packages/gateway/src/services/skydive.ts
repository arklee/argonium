import * as z from "zod";
import type { Handlers } from "../methods.ts";
import { RequestError } from "../server.ts";
import type { AiServices } from "./config.ts";
import { requestJson } from "./http.ts";

function validMedia(sdp: string) {
	const media = sdp.split(/^m=/m).slice(1);
	return (
		media.length === 3 &&
		media.some((m) => /^audio [1-9]\d* /.test(m) && /^a=rtpmap:\d+ opus\/48000\/2\s*$/im.test(m)) &&
		media.some((m) => /^video [1-9]\d* /.test(m) && /^a=rtpmap:\d+ H264\/90000\s*$/im.test(m)) &&
		media.some((m) => /^application [1-9]\d* UDP\/DTLS\/SCTP webrtc-datachannel/.test(m))
	);
}
const description = z
	.string()
	.max(128 * 1024)
	.startsWith("v=0")
	.refine(validMedia);
const answer = z.object({
	session: z.object({ id: z.string().min(1).max(256) }),
	transport: z.object({ type: z.literal("webrtc"), sdp: description }),
});

// Undocumented protocol. Only the gateway handles OAuth; the local peer
// must independently verify session.created on negotiated SCTP stream 0.
export const skydivePlatform =
	process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : null;
export function skydiveHandlers(services: AiServices, request = requestJson, platform = skydivePlatform): Handlers {
	return {
		"skydive.offer": async ({ source, sdp, readOnly }, client) => {
			if (!client.loopback || client.via !== "direct" || !platform)
				throw new RequestError("forbidden", "Skydive requires a local Mac or Windows gateway.");
			if (typeof source !== "string" || !description.safeParse(sdp).success)
				throw new RequestError("bad_request", "Expected a Skydive WebRTC offer with Opus and H.264.");
			const t = await services.liveTarget(source);
			const account = t.headers["chatgpt-account-id"];
			if (
				!t.codexOAuth ||
				!account ||
				!t.key ||
				(t.url && !/^https:\/\/chatgpt\.com\/backend-api(\/codex)?$/.test(t.url))
			)
				throw new RequestError("bad_request", "Select a signed-in ChatGPT / Codex account.");
			const result = await request(
				"https://chatgpt.com/realtime/sd",
				{ authorization: `Bearer ${t.key}`, "chatgpt-account-id": account, "user-agent": "Argonium SkydiveEvents/1" },
				{
					session: {
						type: "skydive",
						...(readOnly === true && {
							context:
								"Read-only screen sharing. Wait for typed questions. Answer in the user's language using computer.label text only. Do not attempt desktop actions.",
							tools: [],
						}),
						computer: {
							platform,
							...(readOnly === true && { inspect: false }),
							reasoning_effort: "high",
							timing: { sleep_mode: "relative", client_monotonic: true, client_action_freshness: true },
						},
					},
					transport: { type: "webrtc", dcid: 0, sdp },
				},
				AbortSignal.timeout(15000),
				256 * 1024,
			);
			const response = answer.safeParse(result);
			if (!response.success) throw new RequestError("bad_request", "Invalid Skydive WebRTC answer.");
			return { sessionId: response.data.session.id, sdp: response.data.transport.sdp };
		},
	};
}
