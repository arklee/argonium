/**
 * Responses compaction for Pi Durable's selected prefix. Pi AI owns authentication,
 * endpoint selection, message conversion and usage accounting.
 */
import { isDeepStrictEqual } from "node:util";
import {
	type Api,
	clampThinkingLevel,
	type Message,
	type Model,
	type Models,
	type ModelThinkingLevel,
	renderSystemMessageUpdate,
} from "@earendil-works/pi-ai";
import type { JsonObject } from "@earendil-works/pi-durable";
import { gatewayFetch } from "./proxy.ts";

const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_ITEM = 2 * 1024 * 1024;
const MAX_TEXT = 64_000 * 4;

export function protocol(model: Model<Api>) {
	// Plugin providers own their fetch implementation; never bypass it or dispatch
	// a normal generation where the unary /compact operation was intended.
	if (model.provider.startsWith("magpie-")) return;
	if (model.api === "openai-codex-responses") return "remote-v2";
	if (model.api === "openai-responses" || model.api === "azure-openai-responses") return "responses-compact";
}

function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

// Neither a generic 403 nor the wording of a provider error establishes that
// the account lacks this particular operation.
function denied(value: unknown) {
	if (!object(value)) return false;
	const error = value.error ?? (object(value.response) ? value.response.error : value);
	return (
		object(error) &&
		error.code === "hardened_oauth_rule_missing" &&
		error.type === "rejected_by_hardened_oauth_boundary"
	);
}

export function compressedImages(event: unknown) {
	if (!object(event) || (event.type !== "response.completed" && event.type !== "response.done")) return;
	const image = object(event.response) && event.response.image;
	return object(image) && image.context_compression === "enabled";
}

// A later system update may already have been folded into the leading prompt.
// Don't replay that combined prompt followed by the updates a second time.
export function leadingPrompt(payload: unknown, messages?: readonly Message[]) {
	if (!object(payload) || !Array.isArray(payload.input)) return;
	const input: unknown[] = payload.input;
	const index = input.findIndex((item) => !object(item) || item.type !== "additional_tools");
	const head = input[index];
	if (!object(head) || head.role !== "developer" || typeof head.content !== "string") return;
	// Tool-change notices also have role developer. Match the actual section
	// updates in order rather than relying on the presence of a second item.
	let next = index + 1;
	for (const message of messages?.slice(1) ?? []) {
		if (message.role !== "system") continue;
		const update = renderSystemMessageUpdate(message);
		if (!update) continue;
		while (true) {
			const item = input[next++];
			if (!item) return;
			if (
				object(item) &&
				item.role === "developer" &&
				typeof item.content === "string" &&
				item.content.startsWith(update)
			)
				break;
		}
	}
	return { index, text: head.content };
}

function check(condition: unknown): asserts condition {
	if (!condition) throw new Error("Invalid Responses compaction");
}

function userText(item: unknown) {
	if (!object(item) || item.role !== "user" || !Array.isArray(item.content) || item.content.length !== 1) return;
	const part: unknown = item.content[0];
	if (object(part) && part.type === "input_text" && typeof part.text === "string") return part.text;
}

export type Replay = { marker: string; history: JsonObject[] };

/** Replace only the head user message, never a quoted marker in a later turn or a tool result. */
export function expand(payload: unknown, prior?: Replay) {
	check(object(payload) && Array.isArray(payload.input));
	const input: unknown[] = [...payload.input];
	if (prior) {
		const at = input.findIndex((item) => object(item) && item.role === "user");
		check(at >= 0 && userText(input[at]) === prior.marker);
		input.splice(at, 1, ...prior.history);
	}
	return { ...payload, input };
}

/** Keep recent user inputs, not obsolete instructions, assistant messages, calls or tool results. */
function replacement(users: unknown[], item: unknown): JsonObject[] {
	check(object(item) && item.type === "compaction" && typeof item.encrypted_content === "string");
	const itemBytes = Buffer.byteLength(JSON.stringify(item));
	check(item.encrypted_content.trim() && itemBytes <= MAX_ITEM);
	const history = [item as JsonObject];
	let bytes = MAX_RESPONSE - itemBytes - 2;
	let chars = MAX_TEXT;
	for (const user of users.slice().reverse()) {
		if (!object(user) || user.role !== "user") continue;
		check(!user.type || user.type === "message");
		let length = 0;
		if (typeof user.content === "string") {
			check(user.content.length > 0);
			length = user.content.length;
		} else {
			check(Array.isArray(user.content) && user.content.length);
			for (const part of user.content) {
				check(object(part));
				if (part.type === "input_text" && typeof part.text === "string") length += part.text.length;
				else
					check(
						part.type === "input_image" && (typeof part.image_url === "string" || typeof part.file_id === "string"),
					);
			}
		}
		const size = Buffer.byteLength(JSON.stringify(user)) + 1;
		if (size > MAX_ITEM || size > bytes || length > chars) continue;
		history.push(user as JsonObject);
		bytes -= size;
		chars -= length;
	}
	return history.reverse();
}

async function boundedJson(response: Response, limit: number): Promise<unknown> {
	if (Number(response.headers.get("content-length")) > limit) {
		await response.body?.cancel();
		throw new Error("Responses Compact request failed");
	}
	check(response.body);
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.byteLength;
		check(size <= limit);
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks).toString());
}

async function compactJson(response: Response) {
	const body = await boundedJson(response, MAX_RESPONSE);
	check(object(body) && Array.isArray(body.output) && body.output.length);
	const users = body.output.slice(0, -1);
	check(
		users.every((m) => object(m) && (m.role === "user" || m.role === "developer") && (!m.type || m.type === "message")),
	);
	const usage = body.usage;
	check(object(usage));
	const { input_tokens: input, output_tokens: output, total_tokens: total } = usage;
	check(typeof input === "number" && typeof output === "number" && input + output === total);
	check([input, output, total].every((n) => Number.isSafeInteger(n) && n >= 0));
	const detail = (details: unknown, field: string) => {
		if (details == null) return 0;
		check(object(details));
		const count = details[field] ?? 0;
		check(typeof count === "number" && Number.isSafeInteger(count) && count >= 0);
		return count;
	};
	check(
		detail(usage.input_tokens_details, "cached_tokens") + detail(usage.input_tokens_details, "cache_write_tokens") <=
			input,
	);
	check(detail(usage.output_tokens_details, "reasoning_tokens") <= output);
	return { history: replacement(users, body.output.at(-1)), usage };
}

// Unary Responses Compact uses the provider's actual URL (including Azure's query),
// but accepts fewer fields and returns JSON instead of a stream.
const compactFields = new Set([
	"model",
	"input",
	"instructions",
	"previous_response_id",
	"prompt_cache_key",
	"prompt_cache_retention",
	"service_tier",
]);

async function unary(request: Request, signal: AbortSignal) {
	const endpoint = new URL(request.url);
	check(endpoint.pathname.endsWith("/responses"));
	endpoint.pathname += "/compact";
	const body: unknown = await request.json();
	check(object(body) && typeof body.model === "string" && Array.isArray(body.input));
	const headers = request.headers;
	headers.delete("content-length");
	headers.delete("content-encoding");
	headers.set("accept", "application/json");
	headers.set("content-type", "application/json");
	return gatewayFetch(endpoint, {
		method: "POST",
		headers,
		body: JSON.stringify(Object.fromEntries(Object.entries(body).filter(([key]) => compactFields.has(key)))),
		signal: AbortSignal.any([signal, request.signal]),
		redirect: "error",
	});
}

export async function remoteCompact(
	models: Models,
	model: Model<Api>,
	messages: readonly Message[],
	signal: AbortSignal,
	{
		prior,
		sessionId,
		prompt,
		socket,
		onDenied,
		thinkingLevel = "medium",
	}: {
		prior?: Replay;
		sessionId?: string;
		prompt?: string;
		socket?: boolean;
		onDenied?: () => void;
		thinkingLevel?: ModelThinkingLevel;
	} = {},
) {
	const route = protocol(model);
	check(route);
	let history: JsonObject[] | undefined;
	let sent: unknown[] | undefined;
	let opaque: unknown;
	let completed = false;
	let streamBytes = 0;
	const collect = (item: unknown) => {
		if (!object(item) || item.type !== "compaction") return;
		// The same item can occur in output_item.done and again in response.completed.
		check(!opaque || isDeepStrictEqual(opaque, item));
		opaque = item;
	};
	const compactFetch: typeof fetch = async (url, init) => {
		check(sent && !history);
		const response =
			route === "remote-v2" ? await gatewayFetch(url, init) : await unary(new Request(url, init), signal);
		// Inspect structured HTTP errors before the SDK turns them into display text.
		if (!response.ok) {
			const error = await boundedJson(response, 64 * 1024).catch(() => undefined);
			if ([400, 401, 403].includes(response.status) && denied(error)) onDenied?.();
			throw new Error("Responses compaction failed");
		}
		if (route === "remote-v2") return response;
		const result = await compactJson(response);
		history = result.history;
		// Feed only the usage back through pi-ai's normal pricing and accounting path.
		const event = { type: "response.completed", response: { status: "completed", output: [], usage: result.usage } };
		return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { "content-type": "text/event-stream" } });
	};
	const effort = clampThinkingLevel(model, thinkingLevel);
	const reply = await models.complete(
		model,
		{ messages: [...messages] },
		{
			signal,
			transport: route === "remote-v2" && socket ? "websocket" : "sse",
			fetch: compactFetch,
			maxRetries: 0,
			...(route === "remote-v2"
				? { sessionId, reasoningEffort: effort === "off" ? "none" : effort }
				: { cacheRetention: "none" }),
			onPayload(payload) {
				const body = expand(payload, prior);
				if (route === "remote-v2" && prompt) {
					const head = leadingPrompt(body, messages);
					if (head && head.text !== prompt)
						body.input[head.index] = { ...(body.input[head.index] as object), content: prompt };
				}
				sent = body.input;
				if (route === "remote-v2") return { ...body, input: [...sent, { type: "compaction_trigger" }] };
				return body;
			},
			onProviderStreamEvent(event) {
				if (route !== "remote-v2" || !object(event)) return;
				streamBytes += Buffer.byteLength(JSON.stringify(event));
				check(streamBytes <= MAX_RESPONSE);
				if ((event.type === "error" || event.type === "response.failed") && denied(event)) onDenied?.();
				if (event.type === "response.output_item.done") collect(event.item);
				if ((event.type === "response.completed" || event.type === "response.done") && object(event.response)) {
					completed = true;
					if (Array.isArray(event.response.output)) event.response.output.forEach(collect);
				}
			},
		},
	);
	signal.throwIfAborted();
	check(sent && reply.stopReason === "stop");
	if (route === "remote-v2" && completed) history = replacement(sent, opaque);
	check(history);
	return { history, usage: reply.usage };
}
