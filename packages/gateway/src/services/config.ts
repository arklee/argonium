import { join } from "node:path";
import type { AiServiceChoice, AiServiceConfig, AiServiceInfo, AiServiceKind, ProviderInfo } from "@argonium/shared";
import * as z from "zod";
import type { GatewayConfig } from "../config.ts";
import type { ModelChoice, ModelSetup } from "../models.ts";
import { readSharedJson, writeSharedJson } from "../runtime/shared-files.ts";
import { RequestError } from "../server.ts";
import { requestJson } from "./http.ts";

const workspacePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const standalone = [
	{
		kind: "voice",
		id: "qwen-voice",
		name: "Qwen",
		env: "DASHSCOPE_API_KEY",
		model: "qwen-audio-3.1-asr-flash-message",
	},
	{
		kind: "voice",
		id: "doubao-voice",
		name: "Doubao",
		env: "DOUBAO_SPEECH_API_KEY",
		model: "volc.seedasr.sauc.duration",
	},
	{ kind: "search", id: "tavily", name: "Tavily", env: "TAVILY_API_KEY" },
	{ kind: "search", id: "brave", name: "Brave Search", env: "BRAVE_API_KEY" },
	{ kind: "search", id: "bocha", name: "Bocha", env: "BOCHA_API_KEY" },
	{ kind: "search", id: "ollama", name: "Ollama Cloud", env: "OLLAMA_API_KEY" },
	{
		kind: "voice",
		id: "groq",
		name: "Groq",
		env: "GROQ_API_KEY",
		url: "https://api.groq.com/openai/v1",
		model: "whisper-large-v3-turbo",
	},
	{
		kind: "voice",
		id: "siliconflow",
		name: "SiliconFlow",
		env: "SILICONFLOW_API_KEY",
		url: "https://api.siliconflow.cn/v1",
		model: "FunAudioLLM/SenseVoiceSmall",
	},
	{
		kind: "voice",
		id: "zhipu",
		name: "Zhipu",
		env: "ZHIPU_API_KEY",
		url: "https://open.bigmodel.cn/api/paas/v4",
		model: "glm-asr-2512",
	},
] as const;
const kinds = ["search", "voice", "image"] as const;
const input = z.strictObject({
	kind: z.enum(kinds),
	enabled: z.boolean(),
	source: z.string().max(2048),
	model: z.string().trim().max(200).optional(),
	baseUrl: z.string().trim().max(2048).optional(),
	credentialsOnly: z.boolean().optional(),
	workspaceId: z.string().trim().toLowerCase().regex(workspacePattern).optional(),
	key: z.string().trim().min(1).max(8192).nullish(),
});
const fail = (message: string): never => {
	throw new RequestError("bad_request", message);
};
type Data = {
	qwenWorkspace?: string;
	routes: Partial<Record<AiServiceKind, AiServiceConfig>>;
	keys: Record<string, string>;
	imageModels?: Record<string, string>;
	custom?: { baseUrl: string; model: string };
};
export type Route = AiServiceChoice & {
	provider?: ProviderInfo;
	choice?: ModelChoice;
	api?: string;
	url?: string;
	model?: string;
};
export type Target = Route & { headers: Record<string, string>; key: string };
export function chatgpt(p: ProviderInfo) {
	return p.type === "openai-codex" || (p.type === "openai" && p.stored === "oauth");
}
const native = [
	"openai-responses",
	"openai-codex-responses",
	"azure-openai-responses",
	"google-generative-ai",
	"anthropic-messages",
];
function canonicalChatGPT(p: ProviderInfo) {
	const url = p.config?.baseUrl;
	return !url || /^https:\/\/chatgpt\.com\/backend-api(\/codex)?\/?$/.test(url);
}
const providerId = (id: string) => `provider:${id}`;
const modelId = (c: ModelChoice) => `model:${JSON.stringify([c.provider, c.modelId])}`;

export class AiServices {
	private data: Data;
	private file: string;
	constructor(
		private config: Pick<GatewayConfig, "home" | "providerEnv" | "shard">,
		readonly models: ModelSetup,
	) {
		this.file = join(config.home, "ai-services.json");
		this.data = this.read();
	}
	private read(): Data {
		return readSharedJson(this.file, { routes: {}, keys: {} });
	}
	reload(): void {
		this.data = this.read();
	}
	configFor(kind: AiServiceKind): AiServiceConfig {
		return this.data.routes[kind] ?? { enabled: false, source: kind === "search" ? "current" : "" };
	}
	private store(data: Data) {
		if (this.config.shard?.slot) throw new Error("Only worker zero can change AI services.");
		writeSharedJson(this.file, data);
		this.data = data;
	}
	references(id: string) {
		return kinds.filter((kind) => {
			const source = this.configFor(kind).source;
			return source === providerId(id) || source.startsWith(`model:[${JSON.stringify(id)},`);
		});
	}
	forget(kind: AiServiceKind, id: string) {
		if (!this.references(id).includes(kind)) return;
		const imageModels = { ...this.data.imageModels };
		if (kind === "image") delete imageModels[providerId(id)];
		this.store({ ...this.data, imageModels, routes: { ...this.data.routes, [kind]: { enabled: false, source: "" } } });
	}
	private routes(kind: AiServiceKind, providers: ProviderInfo[]): Route[] {
		const routes: Route[] = [];
		if (kind === "search") {
			routes.push({ id: "current", name: "", type: "current", ready: true });
			for (const p of providers.filter(chatgpt)) {
				routes.push({
					id: providerId(p.id),
					name: p.name === "ChatGPT" ? p.name : `${p.name} · ChatGPT`,
					type: "provider",
					provider: p,
					ready: !!p.enabled && p.auth.configured && canonicalChatGPT(p),
					fetch: true,
				});
			}
			for (const m of this.models.list()) {
				const choice = { provider: m.provider, modelId: m.id };
				const api = this.models.models.getModel(m.provider, m.id)?.api;
				const provider = providers.find((p) => p.id === m.provider);
				if (!api || !provider || (!native.includes(api) && provider.type !== "deepseek")) continue;
				routes.push({
					id: modelId(choice),
					type: "model",
					modelRef: { provider: m.provider, id: m.id },
					name: `${m.id} · ${provider.name}`,
					choice,
					api,
					provider,
					ready: !chatgpt(provider) || canonicalChatGPT(provider),
					fetch: api === "google-generative-ai" || chatgpt(provider),
				});
			}
		} else {
			for (const p of providers) {
				const codex = chatgpt(p);
				const openai = p.type === "openai" || (p.type === "openai-compatible" && p.config?.api?.startsWith("openai"));
				if (!codex && !openai && !(kind === "voice" && ["xai", "google", "groq"].includes(p.type ?? ""))) continue;
				const base = p.config?.baseUrl;
				const official = codex ? canonicalChatGPT(p) : !base || openai;
				const label = codex ? "ChatGPT" : p.typeName;
				routes.push({
					id: providerId(p.id),
					name: !label || p.name === label ? p.name : `${p.name} · ${label}`,
					provider: p,
					type: "provider",
					ready: p.enabled !== false && p.auth.configured && !!official,
					...(kind === "voice" && codex && p.stored === "oauth" && { codexOAuth: true }),
					...(kind === "image" && {
						image: {
							route: codex
								? "codex"
								: p.type === "openai" && (!base || /^https:\/\/api\.openai\.com\/v1\/?$/.test(base))
									? "openai"
									: "compatible",
							savedModel: this.data.imageModels?.[providerId(p.id)],
						},
					}),
				});
			}
		}
		for (const s of standalone) {
			if (s.kind !== kind) continue;
			const keySource = this.data.keys[s.id] ? "stored" : this.config.providerEnv[s.env] ? "env" : undefined;
			const workspaceId =
				s.id === "qwen-voice"
					? (this.data.qwenWorkspace ?? this.config.providerEnv.DASHSCOPE_WORKSPACE_ID?.trim().toLowerCase())
					: undefined;
			// Imported ambient Groq credentials already have a provider row. Keep explicit selections addressable.
			if (
				s.id === "groq" &&
				keySource === "env" &&
				this.configFor(kind).source !== s.id &&
				providers.some(
					(p) =>
						p.type === "groq" &&
						p.auth.source === "environment" &&
						p.enabled &&
						p.auth.configured &&
						!p.config?.baseUrl,
				)
			)
				continue;
			routes.push({
				id: s.id,
				name: s.name,
				type: "service",
				keySource,
				ready: !!keySource && (s.id !== "qwen-voice" || workspacePattern.test(workspaceId ?? "")),
				workspaceId,
				...(s.kind === "voice"
					? { url: "url" in s ? s.url : undefined, fixedModel: s.model }
					: { fetch: s.id === "tavily" || s.id === "ollama" }),
			});
		}
		const cfg = this.configFor(kind);
		if (kind === "voice")
			routes.push({
				id: "custom",
				type: "custom",
				custom: this.data.custom,
				name: "",
				ready: !!this.data.custom || (cfg.source === "custom" && !!cfg.baseUrl && !!cfg.model),
				keySource: this.data.keys.custom ? "stored" : undefined,
			});
		return routes;
	}
	async list(): Promise<AiServiceInfo[]> {
		const providers = await this.models.providers();
		return kinds.map((kind) => ({
			kind,
			...this.configFor(kind),
			choices: this.routes(kind, providers).map(
				({ provider, choice, api, url, model, ...publicFields }) => publicFields,
			),
		}));
	}
	async save(change: unknown) {
		const result = input.safeParse(change);
		if (!result.success) return fail("Invalid AI service settings.");
		const { kind, source, enabled, key, baseUrl, model } = result.data;
		const route = this.routes(kind, await this.models.providers()).find((r) => r.id === source);
		if (!route && (source !== this.configFor(kind).source || enabled)) return fail("Choose a service source.");
		const { credentialsOnly } = result.data;
		if (credentialsOnly && (kind !== "voice" || (source !== "qwen-voice" && source !== "doubao-voice")))
			return fail("Choose a shared voice service.");
		const cfg: AiServiceConfig = { source, enabled };
		const keys = { ...this.data.keys };
		let qwenWorkspace = this.data.qwenWorkspace;
		if (result.data.workspaceId !== undefined) {
			if (kind !== "voice" || source !== "qwen-voice") return fail("Unexpected workspace ID.");
			qwenWorkspace = result.data.workspaceId;
		}
		if (
			source === "qwen-voice" &&
			(enabled || credentialsOnly) &&
			key !== null &&
			!workspacePattern.test(qwenWorkspace ?? route?.workspaceId ?? "")
		)
			return fail("Enter the Beijing workspace ID.");
		let custom = this.data.custom;
		if (source === "custom") {
			let url: URL;
			try {
				url = new URL(baseUrl ?? "");
			} catch {
				return fail("Enter an HTTP(S) base URL.");
			}
			if (
				!["http:", "https:"].includes(url.protocol) ||
				url.username ||
				url.password ||
				url.search ||
				url.hash ||
				!model
			)
				return fail("A base URL and transcription model are required.");
			cfg.baseUrl = url.href.replace(/\/+$/, "");
			cfg.model = model;
			if (cfg.baseUrl !== (custom?.baseUrl ?? this.configFor(kind).baseUrl)) delete keys.custom;
			custom = { baseUrl: cfg.baseUrl, model };
		}
		const imageModels = { ...this.data.imageModels };
		if (kind === "image") {
			const previous = this.configFor(kind);
			if (previous.source) imageModels[previous.source] = previous.model ?? "";
			if (model) {
				if (Array.from(model).some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127))
					return fail("Invalid image model ID.");
				cfg.model = model;
				imageModels[source] = model;
			} else delete imageModels[source];
		}
		if (key !== undefined) {
			if (route?.type !== "service" && route?.type !== "custom") return fail("Edit credentials in Providers.");
			if (key === null) delete keys[source];
			else keys[source] = key;
		}
		this.store({
			keys,
			qwenWorkspace,
			custom,
			imageModels,
			routes: credentialsOnly ? this.data.routes : { ...this.data.routes, [kind]: cfg },
		});
	}
	async route(kind: AiServiceKind, current?: ModelChoice, check = false): Promise<Route | undefined> {
		const cfg = this.configFor(kind);
		if (!cfg.enabled && !check) return;
		const id = cfg.source === "current" && current ? modelId(current) : cfg.source;
		const r = this.routes(kind, await this.models.providers()).find((r) => r.id === id);
		if (!r?.ready || r.type === "current") return;
		return { ...r, url: r.url ?? cfg.baseUrl, model: r.fixedModel ?? cfg.model };
	}
	/** Only explicit refreshes on the official API route may query the model list. */
	async imageModels(source: string) {
		const revision = this.models.revision;
		const route = this.routes("image", await this.models.providers()).find((r) => r.id === source);
		if (!route?.ready || route.image?.route !== "openai" || revision !== this.models.revision)
			return fail("Select a connected OpenAI API account.");
		const target = await this.resolveTarget("image", route, revision);
		if (target.url !== "https://api.openai.com/v1") return fail("Unsupported model list endpoint.");
		const data = await requestJson(`${target.url}/models`, target.headers, undefined, AbortSignal.timeout(12000));
		const parsed = z.object({ data: z.array(z.object({ id: z.string() })) }).safeParse(data);
		if (!parsed.success) return fail("Invalid model list.");
		return [...new Set(parsed.data.data.map((m) => m.id).filter((id) => /^gpt-image-[a-z0-9._-]{1,128}$/i.test(id)))]
			.sort()
			.reverse();
	}
	async liveRoutes() {
		return this.routes("voice", await this.models.providers()).filter(
			({ provider: p, ready, id }) =>
				ready &&
				(id === "qwen-voice" ||
					id === "doubao-voice" ||
					(p &&
						(chatgpt(p) ||
							(p.type === "xai" && !p.config?.baseUrl) ||
							(p.type === "google" && !p.config?.baseUrl && p.stored !== "oauth") ||
							(p.type === "openai" &&
								(!p.config?.baseUrl || /^https:\/\/api\.openai\.com\/v1\/?$/.test(p.config.baseUrl)))))),
		);
	}
	async liveTarget(source: string, options?: { requireCodex: boolean }) {
		const revision = this.models.revision;
		const route = (await this.liveRoutes()).find((r) => r.id === source);
		if (!route || revision !== this.models.revision) return fail("Choose a connected live voice provider.");
		// getAuth may refresh credentials. Never do that for an unrelated Skydive source.
		if (options?.requireCodex && !route.codexOAuth) return fail("Select a signed-in ChatGPT / Codex account.");
		return this.resolveTarget("voice", route, revision);
	}
	async target(kind: AiServiceKind, current?: ModelChoice, check = false): Promise<Target> {
		const snapshot = this.data;
		const revision = this.models.revision;
		const r = await this.route(kind, current, check);
		if (this.data !== snapshot) return fail("Service settings changed. Try again.");
		if (!r) return fail("Service unavailable. Check the source and credentials in AI Services.");
		return this.resolveTarget(kind, r, revision);
	}
	private async resolveTarget(kind: AiServiceKind, r: Route, revision: number): Promise<Target> {
		const snapshot = this.data;
		const headers: Record<string, string> = {};
		const p = r.provider;
		if (!p) {
			const service = standalone.find((s) => s.id === r.id);
			const key = this.data.keys[r.id] ?? (service ? this.config.providerEnv[service.env] : "") ?? "";
			if (key) headers.authorization = `Bearer ${key}`;
			return { ...r, headers, key };
		}
		const resolved = await this.models.models.getAuth(p.id).catch(() => undefined);
		if (this.data !== snapshot || revision !== this.models.revision)
			return fail("Service settings changed. Try again.");
		if (!resolved) return fail("Sign in again or check the provider key.");
		const { auth } = resolved;
		const key = auth.apiKey ?? "";
		if (!key && kind !== "search" && p.type !== "openai-compatible") return fail("No provider credential.");
		for (const [name, value] of Object.entries({ ...p.config?.headers, ...auth.headers }))
			if (value != null) headers[name.toLowerCase()] = value;
		if (key) headers.authorization = `Bearer ${key}`;
		if (chatgpt(p)) {
			try {
				const claim = JSON.parse(Buffer.from(key.split(".")[1]!, "base64url").toString())[
					"https://api.openai.com/auth"
				];
				if (typeof claim.chatgpt_account_id !== "string" || !claim.chatgpt_account_id) throw new Error();
				headers["chatgpt-account-id"] = claim.chatgpt_account_id;
				headers.originator = kind === "search" ? "codex_cli_rs" : kind === "image" ? "pi-codex-imagegen" : "pi";
				headers["user-agent"] = kind === "voice" ? "pi-voice" : headers.originator;
				if (kind === "search") headers.version = "0.0.0";
			} catch {
				return fail("Sign in to ChatGPT again.");
			}
		}
		const endpoint = p.config?.baseUrl ?? auth.baseUrl ?? this.models.models.getProvider(p.id)?.baseUrl;
		if (!endpoint && !chatgpt(p) && (kind !== "search" || p.type === "deepseek")) return fail("No service endpoint.");
		return {
			...r,
			headers,
			key,
			url: endpoint?.replace(/\/+$/, ""),
		};
	}
}
