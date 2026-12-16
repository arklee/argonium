import { describe, expect, it } from "vitest";
import { humanizeError } from "./errors";

describe("humanizeError", () => {
	it.each([
		[
			'OpenAI API error (429): {"code":"rate_limit_reached","message":"Codex 账号用量窗口已达上限","type":"rate_limit_error"}',
			{ kind: "rateLimit", message: "Codex 账号用量窗口已达上限", status: 429 },
		],
		[
			'400 {"type":"error","error":{"type":"invalid_request_error","message":"prompt is too long: 210000 tokens > 200000 maximum"}}',
			{ kind: "contextLength", message: "prompt is too long: 210000 tokens > 200000 maximum", status: 400 },
		],
		[
			'Error: {"error":{"message":"You exceeded your current quota","type":"insufficient_quota"}}',
			{ kind: "quota", message: "You exceeded your current quota" },
		],
		["Anthropic API error (401): invalid x-api-key", { kind: "auth", message: "invalid x-api-key", status: 401 }],
		[
			'529 {"type":"error","error":{"type":"overloaded_error","message":"Overloaded"}}',
			{ kind: "overloaded", message: "Overloaded" },
		],
		["TypeError: fetch failed", { kind: "network", message: "TypeError: fetch failed" }],
		["Request timed out.", { kind: "timeout", message: "Request timed out." }],
		["Something odd happened\nwith a second line", { message: "Something odd happened" }],
	])("%s", (raw, expected) => {
		const result = humanizeError(raw);
		expect(result).toMatchObject({ ...expected, raw });
		if (!("kind" in expected)) expect(result.kind).toBeUndefined();
	});
});
