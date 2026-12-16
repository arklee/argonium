/**
 * Provider errors in words a person can act on (docs/transcript-redesign.md, P4). Requests fail with text
 * like `OpenAI API error (429): {"code":"rate_limit_reached","message":"…"}`; the transcript shows a kind
 * ("Rate limited") with the provider's own message, and keeps the raw text for "Details".
 */

export type ErrorKind = "rateLimit" | "quota" | "contextLength" | "auth" | "network" | "overloaded" | "timeout";

export interface HumanError {
	/** What went wrong, when it is a known case; the UI words it. */
	kind?: ErrorKind;
	/** The provider's own message, without JSON or prefixes ("Error:", "OpenAI API error (429):"). */
	message: string;
	/** HTTP status, when the text carries one. */
	status?: number;
	/** The text as received. */
	raw: string;
}

function record(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parse(text: string): unknown {
	try {
		const value = JSON.parse(text) as unknown;
		// Some providers wrap the JSON body in a JSON string.
		if (typeof value === "string") return parse(value.trim()) ?? value;
		return value;
	} catch {
		return undefined;
	}
}

/** The JSON object inside a message, if there is one. */
function embeddedJson(text: string): Record<string, unknown> | undefined {
	const whole = parse(text);
	if (record(whole)) return whole;
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return undefined;
	const inner = parse(text.slice(start, end + 1));
	return record(inner) ? inner : undefined;
}

function str(value: unknown): string | undefined {
	return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** message / type / code from `{error: {...}}` or a flat body. */
function fields(json: Record<string, unknown>): { message?: string; type?: string; code?: string } {
	const inner = record(json.error) ? json.error : json;
	return {
		message: str(inner.message) ?? str(json.message) ?? (typeof json.error === "string" ? str(json.error) : undefined),
		type: str(inner.type),
		code: str(inner.code) ?? (typeof inner.code === "number" ? String(inner.code) : undefined),
	};
}

const KINDS: [ErrorKind, RegExp][] = [
	["quota", /insufficient_quota|quota|billing|credit balance|余额|欠费/i],
	["rateLimit", /rate.?limit|too many requests|用量窗口|频率|限流/i],
	[
		"contextLength",
		/context.?length|context window|maximum context|too many tokens|prompt is too long|input.*too long/i,
	],
	[
		"auth",
		/invalid.?api.?key|unauthori[sz]ed|authentication|permission.?denied|forbidden|invalid.?token|not logged in|登录/i,
	],
	["overloaded", /overloaded|server.?error|internal error|service unavailable|bad gateway|capacity/i],
	["timeout", /timed? ?out|timeout|deadline/i],
	[
		"network",
		/fetch failed|network|econnreset|econnrefused|enotfound|eai_again|socket hang up|connection (error|closed|reset)|terminated/i,
	],
];

function kindOf(status: number | undefined, text: string): ErrorKind | undefined {
	for (const [kind, pattern] of KINDS) if (pattern.test(text)) return kind;
	if (status === 429) return "rateLimit";
	if (status === 401 || status === 403) return "auth";
	if (status === 408 || status === 504) return "timeout";
	if (status !== undefined && status >= 500) return "overloaded";
	return undefined;
}

export function humanizeError(raw: string): HumanError {
	const text = raw.trim();
	const status = Number(/\((\d{3})\)|\bstatus(?: code)?:? (\d{3})\b|^(\d{3})\b/i.exec(text)?.slice(1).find(Boolean));
	const json = embeddedJson(text);
	const { message, type, code } = json ? fields(json) : {};
	const plain = text
		.replace(/^error:\s*/i, "")
		.replace(/^[\w .-]*api error\s*(\(\d{3}\))?:\s*/i, "")
		.trim();
	const words = message ?? (json ? (type ?? code ?? plain) : plain);
	const kind = kindOf(Number.isFinite(status) ? status : undefined, [type, code, words].filter(Boolean).join(" "));
	return {
		...(kind ? { kind } : {}),
		message: words.split("\n")[0]!.trim(),
		...(Number.isFinite(status) ? { status } : {}),
		raw,
	};
}
