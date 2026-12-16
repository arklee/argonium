/**
 * Which models the gateway can run.
 *
 * Providers come from three places:
 *   - pi-ai's built-in providers (Anthropic, OpenAI, Google, OpenRouter, ...). One is usable once it can authenticate:
 *     with a key or an OAuth sign-in made from a client (auth.ts; stored in `$ARGONIUM_HOME/auth.json`), or with the
 *     provider's usual variable (ANTHROPIC_API_KEY, ...) in the gateway's environment;
 *   - `$ARGONIUM_HOME/providers.json`, edited from a client's settings (providers.save / providers.remove);
 *   - the environment (the process's own, plus the gateway's env file, see config.ts), read-only from clients:
 *       OPENAI_API_KEY, OPENAI_BASE_URL?, OPENAI_MODEL?   an OpenAI or OpenAI-compatible endpoint
 *       ARGONIUM_OPENAI_API?                              "completions" (default for other hosts) or "responses"
 *       ARGONIUM_MODELS?                                  comma-separated model ids to offer
 *       ARGONIUM_FAUX=1                                   also offer the scripted test model
 * None of this enters `process.env`, so tool calls do not inherit API keys; keys are never sent back to clients.
 *
 * With no provider configured the scripted model is the only one, so the gateway still starts.
 */

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CustomModelConfig, CustomProviderConfig, ModelInfo, ProviderInfo } from "@argonium/shared";
import {
	type Credential,
	type CredentialStore,
	createModels,
	createProvider,
	getSupportedThinkingLevels,
	type Model,
	type MutableModels,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { log } from "./config.ts";

export interface ModelChoice {
	provider: string;
	modelId: string;
}

export interface ModelSetup {
	models: MutableModels;
	/** The model new sessions start with: the preferred one while it is offered, else the first offered. */
	readonly model: ModelChoice;
	/** Where the preferred model comes from (the settings); read at every use. */
	preferred: () => ModelChoice | undefined;
	/** Everything a session may be switched to: the models of providers that can authenticate. */
	list(): ModelInfo[];
	/** What is known about a model, offered or not (a session may still be set to one whose provider signed out). */
	info(choice: ModelChoice): ModelInfo | undefined;
	has(choice: ModelChoice): boolean;
	providers(): Promise<ProviderInfo[]>;
	/** Add or change a saved provider. Leaving `apiKey` out of a change keeps the saved key. */
	save(id: string, config: CustomProviderConfig, create: boolean): Promise<void>;
	remove(id: string): Promise<void>;
	/** What an OpenAI-compatible endpoint lists; with no key given, the saved provider's is used. */
	discover(baseUrl: string, apiKey?: string, providerId?: string): Promise<{ id: string }[]>;
	/** Work out again which models are offered; call after a sign-in or sign-out. */
	refresh(): Promise<void>;
	/** Offered models or provider sign-in state changed. */
	onChanged(listener: () => void): void;
}

type AnyModel = Model<"openai-completions">;
const APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
const OPENAI_HOST = "api.openai.com";
const FAUX = "faux";

/** Stored sign-ins (API keys entered in a client, OAuth tokens): one JSON file only the gateway's user can read. */
function fileCredentials(file: string | undefined): CredentialStore {
	let all: Record<string, Credential> = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	let chain: Promise<unknown> = Promise.resolve();
	// One writer at a time: a token refresh and a sign-in for the same provider must not interleave.
	const serial = <T>(task: () => Promise<T>): Promise<T> => {
		const run = chain.then(task, task);
		chain = run.catch(() => undefined);
		return run;
	};
	const persist = () => {
		if (file) writeFileSync(file, JSON.stringify(all, null, "\t"), { mode: 0o600 });
	};
	return {
		read: async (providerId) => all[providerId],
		list: async () => Object.entries(all).map(([providerId, credential]) => ({ providerId, type: credential.type })),
		modify: (providerId, change) =>
			serial(async () => {
				const next = await change(all[providerId]);
				if (next !== undefined) {
					all = { ...all, [providerId]: next };
					persist();
				}
				return all[providerId];
			}),
		delete: (providerId) =>
			serial(async () => {
				const { [providerId]: _removed, ...rest } = all;
				all = rest;
				persist();
			}),
	};
}

export async function setupModels(env: Record<string, string | undefined>, home?: string): Promise<ModelSetup> {
	const credentials = fileCredentials(home ? join(home, "auth.json") : undefined);
	const models = createModels({
		credentials,
		// Provider keys are looked up in the gateway's provider environment, never in `process.env` alone.
		authContext: {
			env: async (name) => env[name],
			fileExists: async (path) => existsSync(path.replace(/^~(?=$|\/)/, homedir())),
		},
	});
	const file = home ? join(home, "providers.json") : undefined;
	let saved: Record<string, CustomProviderConfig> =
		file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
	// A built-in provider pointed at another endpoint (a reverse proxy, a company gateway): its sign-in and model
	// list stay, only where requests go changes.
	const overridesFile = home ? join(home, "endpoints.json") : undefined;
	let overrides: Record<string, EndpointOverride> =
		overridesFile && existsSync(overridesFile) ? JSON.parse(readFileSync(overridesFile, "utf8")) : {};
	const fromEnv = await environmentProvider(env);
	// pi-ai's catalog knows context windows, reasoning support and prices for well-known models; borrow what matches.
	const catalog = new Map(
		openaiProvider()
			.getModels()
			.map((model) => [model.id, model]),
	);
	const builtin = builtinProviders();
	const builtinIds = new Set(builtin.map((provider) => provider.id));
	let offered: Model<string>[] = [];
	const changeListeners = new Set<() => void>();

	const faux = scriptedModel(Number(env.ARGONIUM_FAUX_TPS ?? 40));

	const resolveKey = (value: string | undefined) => (value?.startsWith("$") ? env[value.slice(1)] : value);
	const configs = (): Record<string, CustomProviderConfig> => ({ ...(fromEnv ? { openai: fromEnv } : {}), ...saved });

	function build(id: string, config: CustomProviderConfig) {
		const baseUrl = (config.baseUrl ?? "").replace(/\/+$/, "");
		const providerApi = config.api && APIS.includes(config.api) ? config.api : "openai-completions";
		const list = (config.models ?? []).map((model: CustomModelConfig) => {
			const known = catalog.get(model.id);
			return {
				id: model.id,
				name: model.name ?? known?.name ?? model.id,
				api: model.api && APIS.includes(model.api) ? model.api : providerApi,
				provider: id,
				baseUrl,
				reasoning: model.reasoning ?? known?.reasoning ?? false,
				...(known?.thinkingLevelMap ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
				input: model.input ?? known?.input ?? ["text", "image"],
				cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: model.contextWindow ?? known?.contextWindow ?? 200_000,
				maxTokens: model.maxTokens ?? known?.maxTokens ?? 32_000,
			} as unknown as AnyModel;
		});
		const apiKey = resolveKey(config.apiKey) ?? "";
		return createProvider({
			id,
			name: config.name ?? id,
			baseUrl,
			...(config.headers ? { headers: config.headers } : {}),
			auth: { apiKey: { name: "API key", resolve: async () => ({ auth: { apiKey } }) } },
			models: list,
			api: {
				"openai-completions": openAICompletionsApi(),
				"openai-responses": openAIResponsesApi(),
				"anthropic-messages": anthropicMessagesApi(),
				"google-generative-ai": googleGenerativeAIApi(),
			},
		} as never);
	}

	/**
	 * Bring the runtime in line with the configured providers, then work out which models can be used right now.
	 * Running requests keep the provider they started with.
	 */
	async function refresh() {
		const wanted = configs();
		for (const provider of builtin) {
			if (provider.id in wanted) continue;
			const override = overrides[provider.id];
			models.setProvider(override ? atEndpoint(provider, override) : provider);
		}
		for (const provider of models.getProviders()) {
			if (provider.id !== FAUX && !builtinIds.has(provider.id) && !(provider.id in wanted))
				models.deleteProvider(provider.id);
		}
		for (const [id, config] of Object.entries(wanted)) {
			try {
				models.setProvider(build(id, config));
			} catch (error) {
				log(`provider ${id} is not usable:`, error instanceof Error ? error.message : error);
			}
		}
		const available = (await models.getAvailable()) as readonly Model<string>[];
		const real = available.filter((model) => model.provider !== FAUX);
		// The scripted model stays registered (old test sessions keep working) but is only offered when asked for,
		// or when there is nothing else.
		offered =
			env.ARGONIUM_FAUX === "1" || real.length === 0 ? [...real, ...(faux.models as unknown as Model<string>[])] : real;
		for (const listener of changeListeners) listener();
	}
	models.setProvider(faux.provider);
	await refresh();
	// Some providers publish their model list at run time; fetch those once the gateway is up, without holding it up.
	void models
		.refresh()
		.then(refresh)
		.catch((error) => log("could not refresh provider model lists:", error instanceof Error ? error.message : error));

	const persist = () => {
		if (file) writeFileSync(file, JSON.stringify(saved, null, "\t"), { mode: 0o600 });
	};
	const persistOverrides = () => {
		if (overridesFile) writeFileSync(overridesFile, JSON.stringify(overrides, null, "\t"), { mode: 0o600 });
	};
	const describe = (model: Model<string>): ModelInfo => ({
		provider: model.provider,
		id: model.id,
		name: model.name,
		reasoning: model.reasoning,
		thinkingLevels: getSupportedThinkingLevels(model as never),
		contextWindow: model.contextWindow,
	});

	const setup: ModelSetup = {
		models,
		preferred: () => undefined,
		get model() {
			const wanted = setup.preferred();
			if (wanted && setup.has(wanted)) return wanted;
			const first = offered[0]!;
			return { provider: first.provider, modelId: first.id };
		},
		list: () => offered.map(describe),
		info(choice) {
			const model = models.getModel(choice.provider, choice.modelId);
			return model ? describe(model as Model<string>) : undefined;
		},
		has: (choice) => offered.some((model) => model.provider === choice.provider && model.id === choice.modelId),
		async providers() {
			const custom = configs();
			const stored = new Map((await credentials.list()).map((info) => [info.providerId, info.type]));
			const listed = await Promise.all(
				models
					.getProviders()
					.filter((provider) => provider.id !== FAUX)
					.map(async (provider): Promise<ProviderInfo> => {
						const config = custom[provider.id];
						const override = config ? undefined : overrides[provider.id];
						const environment = config !== undefined && !(provider.id in saved);
						const methods: ProviderInfo["methods"] = [];
						if (config === undefined) {
							const { oauth, apiKey } = provider.auth;
							if (oauth) {
								methods.push({
									type: "oauth",
									name: oauth.name,
									...(oauth.loginLabel ? { label: oauth.loginLabel } : {}),
									...(oauth.isSubscription ? { subscription: true } : {}),
								});
							}
							if (apiKey?.login) methods.push({ type: "api_key", name: apiKey.name });
						}
						const check = config ? undefined : await models.checkAuth(provider.id).catch(() => undefined);
						const storedType = stored.get(provider.id);
						// Keys stay on the gateway: a client gets everything else, and whether a key is set.
						const { apiKey: key, ...visible } = config ?? {};
						return {
							id: provider.id,
							name: provider.name,
							origin: config && !environment ? "custom" : "builtin",
							...(config && environment ? { fixed: true } : {}),
							...(config ? { config: visible } : override ? { config: override } : {}),
							auth: config
								? {
										configured: Boolean(resolveKey(key)),
										source: environment ? "environment" : "stored",
										...(environment ? { label: "Set in the gateway's environment" } : {}),
									}
								: {
										configured: check !== undefined,
										...(check ? { source: storedType ? "stored" : "environment" } : {}),
										...(check?.source ? { label: check.source } : {}),
									},
							...(config
								? environment
									? {}
									: { stored: "api_key" as const }
								: storedType
									? { stored: storedType }
									: {}),
							methods,
							modelCount: offered.filter((model) => model.provider === provider.id).length,
						};
					}),
			);
			return listed.sort(
				(a, b) => Number(b.auth.configured) - Number(a.auth.configured) || a.name.localeCompare(b.name),
			);
		},
		async save(id, config, create) {
			if (!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(id) || id === FAUX) throw new Error(`Not a usable provider id: ${id}`);
			if (create && (id in configs() || builtinIds.has(id))) throw new Error(`A provider named ${id} already exists.`);
			if (builtinIds.has(id) && !(id in configs())) {
				const baseUrl = config.baseUrl?.trim().replace(/\/+$/, "");
				if (baseUrl && !/^https?:\/\//.test(baseUrl))
					throw new Error("The base URL must start with http:// or https://.");
				const headers = config.headers && Object.keys(config.headers).length > 0 ? config.headers : undefined;
				const { [id]: _previous, ...rest } = overrides;
				overrides =
					baseUrl || headers
						? { ...rest, [id]: { ...(baseUrl ? { baseUrl } : {}), ...(headers ? { headers } : {}) } }
						: rest;
				persistOverrides();
				await refresh();
				return;
			}
			if (!config.baseUrl || !/^https?:\/\//.test(config.baseUrl))
				throw new Error("A provider needs a base URL (http:// or https://).");
			const previous = saved[id] ?? (id === "openai" ? fromEnv : undefined);
			saved = { ...saved, [id]: { ...config, apiKey: config.apiKey || previous?.apiKey } };
			persist();
			await refresh();
		},
		async remove(id) {
			if (id in overrides && !(id in saved)) {
				const { [id]: _removed, ...rest } = overrides;
				overrides = rest;
				persistOverrides();
				await refresh();
				return;
			}
			if (!(id in saved))
				throw new Error(
					id in configs()
						? `${id} is set in the gateway's environment (OPENAI_API_KEY / OPENAI_BASE_URL in gateway.env): change it there and restart the gateway.`
						: `No such provider: ${id}`,
				);
			const { [id]: _removed, ...rest } = saved;
			saved = rest;
			persist();
			await refresh();
		},
		async discover(baseUrl, apiKey, providerId) {
			const key = apiKey || resolveKey(providerId ? configs()[providerId]?.apiKey : undefined) || "";
			const ids = await listEndpointModels(baseUrl.replace(/\/+$/, ""), key, true);
			return ids.map((id) => ({ id }));
		},
		refresh,
		onChanged: (listener) => void changeListeners.add(listener),
	};
	return setup;
}

interface EndpointOverride {
	baseUrl?: string;
	headers?: Record<string, string>;
}

/** The same provider (sign-in, model list, request format) sending its requests somewhere else. */
function atEndpoint<P extends object>(provider: P, { baseUrl, headers }: EndpointOverride): P {
	const moved = <M extends { baseUrl?: string; headers?: Record<string, string> }>(model: M): M => ({
		...model,
		...(baseUrl ? { baseUrl } : {}),
		...(headers ? { headers: { ...model.headers, ...headers } } : {}),
	});
	return new Proxy(provider, {
		get(target, key) {
			const value = Reflect.get(target, key, target);
			if (key === "baseUrl") return baseUrl ?? value;
			if (key === "headers" && headers) return { ...(value as Record<string, string> | undefined), ...headers };
			if ((key === "getModels" || key === "getAllModels") && typeof value === "function")
				return () => (value.call(target) as { baseUrl?: string }[]).map(moved);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

/** The provider described by OPENAI_* variables, in the same shape as a saved one. */
async function environmentProvider(env: Record<string, string | undefined>): Promise<CustomProviderConfig | undefined> {
	if (!env.OPENAI_API_KEY) return undefined;
	const baseUrl = (env.OPENAI_BASE_URL ?? `https://${OPENAI_HOST}/v1`).replace(/\/+$/, "");
	const official = new URL(baseUrl).host === OPENAI_HOST;
	// Proxies and local servers reliably speak Chat Completions; the Responses API is OpenAI's own.
	const api =
		(env.ARGONIUM_OPENAI_API ?? (official ? "responses" : "completions")) === "responses"
			? "openai-responses"
			: "openai-completions";
	const wanted = new Set<string>();
	if (env.OPENAI_MODEL) wanted.add(env.OPENAI_MODEL);
	for (const id of (env.ARGONIUM_MODELS ?? "")
		.split(",")
		.map((item) => item.trim())
		.filter(Boolean))
		wanted.add(id);
	if (wanted.size === 0) {
		// Nothing named: offer what the endpoint lists and pi-ai's catalog can describe.
		const known = new Set(
			openaiProvider()
				.getModels()
				.map((model) => model.id),
		);
		for (const id of await listEndpointModels(baseUrl, env.OPENAI_API_KEY)) if (known.has(id)) wanted.add(id);
	}
	if (wanted.size === 0) throw new Error("OPENAI_API_KEY is set, but no model: set OPENAI_MODEL or ARGONIUM_MODELS.");
	return {
		name: official ? "OpenAI" : `OpenAI-compatible (${new URL(baseUrl).host})`,
		baseUrl,
		api,
		apiKey: env.OPENAI_API_KEY,
		models: [...wanted].map((id) => ({ id })),
	};
}

async function listEndpointModels(baseUrl: string, apiKey: string, strict = false): Promise<string[]> {
	try {
		const response = await fetch(`${baseUrl}/models`, {
			headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) throw new Error(`The endpoint answered HTTP ${response.status}.`);
		const body = (await response.json()) as { data?: { id?: string }[] };
		return (body.data ?? []).map((model) => model.id).filter((id): id is string => typeof id === "string");
	} catch (error) {
		if (strict) throw error;
		log(`could not list models at ${new URL(baseUrl).host}:`, error instanceof Error ? error.message : error);
		return [];
	}
}

/**
 * A scripted model for tests and for running without credentials:
 *   "!<command>"  -> calls bash with <command>, then reports the tool result
 *   "??loop" -> runs commands without end, whatever it is told about limits
 *   "??prompt" -> reports whether the system prompt has the subagent rules, and the tools offered
 *   "!!<tool> {…}" -> calls <tool> with the JSON arguments, then reports the tool result
 *   anything else -> streams an echo
 */
function scriptedModel(tokensPerSecond: number) {
	const faux = fauxProvider({
		provider: FAUX,
		models: [{ id: "faux-1", name: "Scripted test model" }],
		tokensPerSecond,
	});
	const step = (context: { messages: readonly { role: string; content: unknown }[] }) => {
		// The system prompt can change after the user wrote (a mode was switched); that is not what to answer.
		const last = context.messages.findLast((message) => message.role !== "system");
		// A subagent that inherited a conversation gets its task at the end of a longer brief.
		const text = textOf(last?.content).split("\n\nYour task:\n").at(-1)!;
		// "??loop" never finishes by itself: one command after another, for checks on limits.
		if (context.messages.some((message) => message.role === "user" && textOf(message.content).trim() === "??loop")) {
			// Told to stop, it does.
			if (last?.role === "user" && text.trim() !== "??loop" && !/^\[You have used/.test(text))
				return fauxAssistantMessage(`stopped looping: ${text.slice(0, 80)}`);
			return fauxAssistantMessage([fauxToolCall("bash", { command: "sleep 0.4; echo again" })], {
				stopReason: "toolUse",
			});
		}
		if (last?.role === "toolResult") return fauxAssistantMessage(`工具执行完毕，输出：\n${text.slice(0, 400)}`);
		// "??prompt" reports what this conversation's model is given: for checks on prompts and tool lists.
		if (text.trim() === "??prompt") {
			const leading = context.messages.filter((message) => message.role === "system") as {
				content: unknown;
				sections?: Record<string, string | null>;
				toolsAdded?: readonly { name: string }[];
			}[];
			// Later system messages replace sections by name: what counts is each section's latest text.
			const sections: Record<string, string | null> = {};
			for (const message of leading) Object.assign(sections, message.sections ?? {});
			const system = [textOf(leading[0]?.content), ...Object.values(sections).filter((text) => text !== null)].join(
				"\n",
			);
			const tools = leading.flatMap((message) => message.toolsAdded ?? []).map((tool) => tool.name);
			return fauxAssistantMessage(
				`subagent-rules:${system.includes("You are a subagent")} read-only:${system.includes("Only read:")} tools:${tools.join(",")} types:${[...system.matchAll(/^- ([a-z][a-z0-9-]*): /gm)].map((match) => match[1]).join(",")} marker:${/MARKER-\w+/.exec(system)?.[0] ?? "none"} users:${context.messages.filter((message) => message.role === "user").length}`,
			);
		}
		// "!!<tool> <json arguments>" calls any tool.
		const call = /^!!(\w+)\s+(\{.*\})$/s.exec(text);
		if (call) return fauxAssistantMessage([fauxToolCall(call[1]!, JSON.parse(call[2]!))], { stopReason: "toolUse" });
		if (text.startsWith("!")) {
			return fauxAssistantMessage([fauxToolCall("bash", { command: text.slice(1).trim() })], { stopReason: "toolUse" });
		}
		return fauxAssistantMessage(`（faux 模型）你说的是：${text}。${"这是一段用来观察流式输出的填充文字。".repeat(6)}`);
	};
	// The faux provider consumes one scripted step per request; keep it supplied.
	const refill = () => faux.appendResponses(Array.from({ length: 200 }, () => step as never));
	refill();
	setInterval(() => {
		if (faux.getPendingResponseCount() < 50) refill();
	}, 1000).unref();
	return faux;
}

function textOf(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((block) =>
			block && typeof block === "object" && "text" in block ? String((block as { text: unknown }).text) : "",
		)
		.join("");
}
