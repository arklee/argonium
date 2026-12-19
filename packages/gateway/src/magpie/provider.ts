/** Map an OpenCode provider/account to a Pi provider. No conversion through a local HTTP server. */
import type { AuthInteraction, Model, Provider, StreamOptions, TranscriptContext } from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { type Bridge, PLACEHOLDER } from "./bridge.ts";

interface PluginModel {
	id: string;
	name: string;
	npm: string;
	apiId: string;
	url: string;
	context: number;
	output: number;
	reasoning: boolean;
	image: boolean;
	decides: boolean;
}

export interface Row {
	id: string;
	spec?: string;
	name: string;
	icon?: string;
	api: string;
	models: PluginModel[];
	single: boolean;
	usage: boolean;
	checkin: boolean;
	accounts: { key: string; accountId: string; models?: string[]; listError?: string }[];
	methods: { type: "api" | "oauth"; label: string; keyAsked?: boolean; keyless?: boolean; placeholder?: string }[];
}

const protocols = {
	"openai-completions": openAICompletionsApi(),
	"openai-responses": openAIResponsesApi(),
	"anthropic-messages": anthropicMessagesApi(),
	"google-generative-ai": googleGenerativeAIApi(),
};

// See magpie internal/provider/plugins.go: @ai-sdk/openai is Responses, not Chat Completions.
const routes = new Map<string, [keyof typeof protocols, string]>([
	["@ai-sdk/openai-compatible", ["openai-completions", ""]],
	["@ai-sdk/openai", ["openai-responses", "https://api.openai.com/v1"]],
	["@ai-sdk/azure", ["openai-responses", ""]],
	["@ai-sdk/anthropic", ["anthropic-messages", "https://api.anthropic.com/v1"]],
	["@ai-sdk/google-vertex/anthropic", ["anthropic-messages", ""]],
	["@ai-sdk/google", ["google-generative-ai", "https://generativelanguage.googleapis.com/v1beta"]],
	["@ai-sdk/xai", ["openai-completions", "https://api.x.ai/v1"]],
	["@ai-sdk/mistral", ["openai-completions", "https://api.mistral.ai/v1"]],
	["@ai-sdk/groq", ["openai-completions", "https://api.groq.com/openai/v1"]],
	["@ai-sdk/deepseek", ["openai-completions", "https://api.deepseek.com/v1"]],
]);

export const providerId = (account: string) => `magpie-${account.replace("#", "@")}`;

export function pluginProvider(bridge: Bridge, row: Row, account: string, name: string): Provider {
	const id = providerId(account);
	const own = row.accounts.find((entry) => entry.key === account);
	const models: Model<string>[] = [];
	const definitions = new Map<string, PluginModel>();
	// row.models is a union. Even the base account may have only a subset of the models.
	for (const m of row.models) {
		const route = routes.get(m.npm);
		if (!route || m.decides || (own?.models && !own.models.includes(m.id))) continue;
		const [api, fallback] = route;
		definitions.set(m.id, m);
		models.push({
			type: "chat",
			id: m.id,
			name: m.name || m.id,
			provider: id,
			api,
			baseUrl: (m.url || row.api || fallback || "https://magpie.invalid").replace(/\/+$/, ""),
			reasoning: m.reasoning,
			input: m.image ? ["text", "image"] : ["text"],
			cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
			contextWindow: m.context || 128_000,
			maxTokens: m.output || 8192,
		});
	}
	const stream =
		(kind: "stream" | "streamSimple") =>
		(model: Model<string>, context: TranscriptContext, options: StreamOptions = {}) => {
			const m = definitions.get(model.id);
			if (!m || !own) throw new Error(`Model unavailable: ${id}/${model.id}`);
			const api = protocols[routes.get(m.npm)![0]];
			const target = { provider: row.id, account, npm: m.npm, model: m.apiId || m.id, session: options.sessionId };
			return api[kind](model, context, {
				...options,
				apiKey: PLACEHOLDER,
				fetch: bridge.fetch(target, model.baseUrl),
				// Change only the wire payload. History and tool calls still refer to the public id.
				async onPayload(payload, selected) {
					const next = (await options.onPayload?.(payload, selected)) ?? payload;
					return m.apiId && m.apiId !== m.id ? { ...(next as object), model: m.apiId } : next;
				},
			});
		};
	return {
		id,
		name,
		auth: {
			apiKey: {
				name: "Magpie",
				resolve: async () => (own ? { auth: { apiKey: PLACEHOLDER } } : undefined),
			},
		},
		getModels: () => models,
		stream: stream("stream"),
		streamSimple: stream("streamSimple"),
	};
}

interface Question {
	type: string;
	key: string;
	message: string;
	placeholder?: string;
	options: { value: string; label: string; hint?: string }[];
}
interface Result {
	ok: boolean;
	error?: string;
	account: string;
	provider: string;
}

/** Drive the host through the same prompt/notify UI as Pi. The host, not Pi's auth.json, owns the sign-in. */
export async function signIn(bridge: Bridge, row: Row, account: string, interaction: AuthInteraction) {
	const { signal } = interaction;
	const provider = row.id;
	const method =
		row.methods.length === 1
			? 0
			: Number(
					await interaction.prompt({
						type: "select",
						message: "Sign-in method",
						options: row.methods.map((m, i) => ({ id: String(i), label: m.label })),
					}),
				);
	const selected = row.methods[method];
	if (!selected) throw new Error("Unknown sign-in method");
	const inputs: Record<string, string> = {};
	const params = { provider, method, inputs };
	for (;;) {
		const { prompt } = await bridge.call<{ prompt: Question | null }>("prompt", params, signal);
		if (!prompt) break;
		const { key, message, placeholder } = prompt;
		const value = await interaction.prompt(
			prompt.type === "select"
				? {
						type: "select",
						message,
						options: prompt.options.map((o) => ({ id: o.value, label: o.label, description: o.hint })),
					}
				: { type: "secret", message, placeholder },
		);
		const { error } = await bridge.call<{ error?: string }>("validate", { provider, method, key, value }, signal);
		if (error) interaction.notify({ type: "info", message: error });
		else inputs[key] = value;
	}
	// A different identity returned during re-auth must not replace the one used by existing sessions.
	const target = row.accounts.some((a) => a.key === account) ? { account: "new", again: account } : { account };
	let result: Result;
	if (selected.type === "api") {
		const key =
			selected.keyless || selected.keyAsked
				? ""
				: await interaction.prompt({ type: "secret", message: "API key", placeholder: selected.placeholder });
		result = await bridge.call<Result>("apiKey", { ...params, ...target, key }, signal);
	} else {
		const start = await bridge.call<{
			ok: boolean;
			error?: string;
			url: string;
			instructions: string;
			method: string;
			session: string;
		}>("authorize", { ...params, ...target }, signal);
		if (!start.ok) throw new Error(start.error || "Sign-in failed");
		if (start.url) interaction.notify({ type: "auth_url", url: start.url, instructions: start.instructions });
		else if (start.instructions) interaction.notify({ type: "info", message: start.instructions });
		const code =
			start.method === "code"
				? await interaction.prompt({ type: "manual_code", message: start.instructions || "Authorization code" })
				: undefined;
		result = await bridge.call<Result>("callback", { session: start.session, code }, signal);
	}
	if (!result.ok) throw new Error(result.error || "Sign-in failed");
	return result;
}
