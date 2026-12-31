/**
 * Which models the gateway can run.
 *
 * A provider is something the user ADDED: an instance, with its own id, name, address, credential and model list.
 * What it was made from is its type: one of pi-ai's providers (OpenAI, Anthropic, GitHub Copilot, ...), which brings
 * a sign-in, a model catalog and a request format, or a generic one ("OpenAI-compatible") that brings only the
 * request format. Any number of providers can be of one type, and they have nothing to do with each other
 * (provider-instance.ts; docs/providers-design.md). Nothing is listed that was not added.
 *
 *   `$ARGONIUM_HOME/providers.json`   the providers (keys of generic ones included)
 *   `$ARGONIUM_HOME/auth.json`        sign-ins and keys of providers of pi's types, by provider id (auth.ts)
 *
 * The environment (the process's own, plus the gateway's env file, see config.ts) is where a first provider may
 * come from: what it configures is added ONCE, as a provider like any other that keeps reading its key from there.
 * Removing it is final; it does not come back at the next start.
 *       OPENAI_API_KEY, OPENAI_BASE_URL?, OPENAI_MODEL?   an OpenAI or OpenAI-compatible endpoint
 *       ARGONIUM_OPENAI_API?                              "completions" (default for other hosts) or "responses"
 *       ARGONIUM_MODELS?                                  comma-separated model ids to offer
 *       ANTHROPIC_API_KEY, ...                            the usual variable of any of pi's types
 *       ARGONIUM_FAUX=1                                   also offer the scripted test model
 * None of this enters `process.env`, so tool calls do not inherit API keys; keys are never sent back to clients.
 *
 * With no provider the scripted model is the only one, so the gateway still starts.
 */

import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type {
	CustomModelConfig,
	CustomProviderConfig,
	ModelInfo,
	ProviderChange,
	ProviderInfo,
	ProviderTypeInfo,
} from "@argonium/shared";
import { BACKGROUND_CONTEXT, withAbortSignal } from "@earendil-works/chord/context";
import { processLock } from "@earendil-works/chord/workers";
import {
	type Credential,
	type CredentialStore,
	createModels,
	createProvider,
	getSupportedThinkingLevels,
	type Model,
	type MutableModels,
	type Provider,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { googleGenerativeAIApi } from "@earendil-works/pi-ai/api/google-generative-ai.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from "@earendil-works/pi-ai/providers/faux";
import { openaiProvider } from "@earendil-works/pi-ai/providers/openai";
import { log, nativeRoot } from "./config.ts";
import { Magpie } from "./magpie/host.ts";
import { asInstance } from "./provider-instance.ts";
import { gatewayFetch, proxyProvider } from "./proxy.ts";
import { readSharedJson, writeSharedJson } from "./runtime/shared-files.ts";

export interface ModelChoice {
	provider: string;
	modelId: string;
}

export interface ModelSetup {
	models: MutableModels;
	readonly magpie?: Magpie;
	readonly revision: number;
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
	/** What a provider can be made from. */
	types(): ProviderTypeInfo[];
	/** Add a provider of a type; its id is made here and never changes. */
	add(type: string, config: ProviderChange): Promise<string>;
	/** Change a provider in place. What the change leaves out stays; an empty key keeps the one there is. */
	update(id: string, change: ProviderChange): Promise<void>;
	/** Off: kept with its sign-in, its models withdrawn. */
	setEnabled(id: string, enabled: boolean): Promise<void>;
	/** Remove a provider and its sign-in. Its id is not given out again. */
	remove(id: string): Promise<void>;
	/** The type a provider is of. */
	typeOf(id: string): string | undefined;
	/** The models of a provider's type; none for a generic one. */
	catalog(id: string): Pick<ModelInfo, "id" | "name" | "contextWindow" | "reasoning">[];
	catalogForType(type: string): ReturnType<ModelSetup["catalog"]>;
	/** What an OpenAI-compatible endpoint lists; with no key given, the saved provider's is used. */
	discover(
		baseUrl: string,
		apiKey?: string,
		providerId?: string,
		api?: string,
		headers?: Record<string, string>,
	): Promise<{ id: string }[]>;
	/** Work out again which models are offered; call after a sign-in or sign-out. */
	refresh(): Promise<void>;
	/** Rebuild this worker's providers from the configuration written by worker zero. */
	reload?(): Promise<void>;
	/** Offered models or provider sign-in state changed. */
	onChanged(listener: () => void): void;
}

type AnyModel = Model<"openai-completions">;
const APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];
const OPENAI_HOST = "api.openai.com";

/** Types that are only a request format: the address, key and models are all the provider's own. */
const GENERIC: Record<string, { name: string; api: string }> = {
	"openai-compatible": { name: "OpenAI-compatible", api: "openai-completions" },
	"anthropic-compatible": { name: "Anthropic-compatible", api: "anthropic-messages" },
};

/** A provider as it is kept. */
interface StoredProvider {
	type: string;
	name: string;
	enabled: boolean;
	/** Where requests go; for a provider of one of pi's types, instead of the type's own address. */
	baseUrl?: string;
	headers?: Record<string, string>;
	/** Generic types: the request format, when not the type's usual one. */
	api?: string;
	/** Generic types: the key, or `$NAME` for a variable of the gateway's environment. */
	apiKey?: string;
	/** pi's types: with nothing stored for it, it uses what the environment holds for its type. */
	ambient?: boolean;
	/** Generic types: its models. pi's types: models added to the type's catalog. */
	models?: CustomModelConfig[];
	/** pi's types: models of the catalog it does not offer. */
	hidden?: string[];
	createdAt: number;
}
interface ProvidersFile {
	version: 2;
	providers: Record<string, StoredProvider>;
	/** Ids of removed providers: not given out again, so nothing that still names one gets another provider. */
	retired: string[];
	/** What the environment configured and was added once already ("env:openai", "env:anthropic", ...). */
	seen: string[];
}
const FAUX = "faux";

function writeQueue() {
	let chain: Promise<unknown> = Promise.resolve();
	return <T>(task: () => Promise<T>): Promise<T> => {
		const run = chain.then(task);
		chain = run.catch(() => undefined);
		return run;
	};
}

/** Stored sign-ins (API keys entered in a client, OAuth tokens): one JSON file only the gateway's user can read. */
function fileCredentials(home: string | undefined, shared: boolean): CredentialStore {
	const file = home && join(home, "auth.json");
	const lockName = shared && home ? `argonium:auth:${realpathSync(home)}` : undefined;
	type Credentials = Record<string, Credential>;
	let cached: Credentials = file ? readSharedJson(file, {}) : {};
	const read = (): Credentials => (file && shared ? readSharedJson(file, {}) : cached);
	// Independent from provider writes, which may await a credential change.
	const serial = writeQueue();
	const persist = (value: Credentials) => {
		if (file) writeSharedJson(file, value);
		cached = value;
	};
	// pi-ai checks expiration again inside modify(). Hold the lock through token rotation and
	// persistence, even if the caller cancels after the refresh started. All ids share one file.
	function write<T>(signal: AbortSignal | undefined, change: (current: Credentials) => Promise<T>) {
		return serial(async () => {
			signal?.throwIfAborted();
			const ctx = signal ? withAbortSignal(signal, BACKGROUND_CONTEXT) : BACKGROUND_CONTEXT;
			const lock = lockName ? await processLock(lockName, ctx) : undefined;
			try {
				signal?.throwIfAborted();
				return await change(read());
			} finally {
				await lock?.release();
			}
		});
	}
	return {
		read: async (providerId) => read()[providerId],
		list: async () => Object.entries(read()).map(([providerId, credential]) => ({ providerId, type: credential.type })),
		modify: (providerId, change, options) =>
			write(options?.signal, async (all) => {
				const next = await change(all[providerId]);
				if (next !== undefined) persist({ ...all, [providerId]: next });
				return next ?? all[providerId];
			}),
		delete: (providerId, options) =>
			write(options?.signal, async (all) => {
				const { [providerId]: _removed, ...rest } = all;
				persist(rest);
			}),
	};
}

export async function setupModels(
	env: Record<string, string | undefined>,
	home?: string,
	slot?: number,
): Promise<ModelSetup> {
	const replica = slot !== undefined && slot !== 0;
	const credentials = fileCredentials(home, slot !== undefined);
	const authContext = {
		env: async (name: string) => env[name],
		fileExists: async (path: string) => existsSync(path.replace(/^~(?=$|\/)/, homedir())),
	};
	// Provider keys are looked up in the gateway's provider environment, never in `process.env` alone.
	const models = createModels({ credentials, authContext });
	const readOnly = async (): Promise<never> => {
		throw new Error("Only worker zero can change providers or sign-ins.");
	};
	if (replica) {
		models.login = readOnly;
		models.logout = readOnly;
	}
	// pi-ai's catalog knows context windows, reasoning support and prices for well-known models; borrow what matches.
	const catalog = new Map(
		openaiProvider()
			.getModels()
			.map((model) => [model.id, model]),
	);
	const builtin = new Map(builtinProviders().map((provider) => [provider.id, provider as unknown as Provider]));
	let offered: Model<string>[] = [];
	let revision = 0;
	const changeListeners = new Set<() => void>();
	const faux = scriptedModel(Number(env.ARGONIUM_FAUX_TPS ?? 40));
	const resolveKey = (value: string | undefined) => (value?.startsWith("$") ? env[value.slice(1)] : value);

	const file = home ? join(home, "providers.json") : undefined;
	let state: ProvidersFile = await load();
	const persist = () => {
		if (file) writeSharedJson(file, state);
	};

	/** What is kept, or what the files of before this format amount to. */
	async function load(): Promise<ProvidersFile> {
		const read = file && existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : undefined;
		if (read?.version === 2) return read as ProvidersFile;
		const next: ProvidersFile = { version: 2, providers: {}, retired: [], seen: [] };
		if (replica) {
			if (read) throw new Error("Provider migration requires worker zero.");
			return next;
		}
		const now = Date.now();
		// Before: a file of custom providers by id, one of addresses for pi's providers, and pi's providers all listed
		// whether used or not. Each that was in use becomes a provider under the id it had, so sessions and settings
		// that name it go on naming it.
		for (const [id, config] of Object.entries((read ?? {}) as Record<string, CustomProviderConfig>)) {
			next.providers[id] = {
				type: config.api === "anthropic-messages" ? "anthropic-compatible" : "openai-compatible",
				name: config.name ?? id,
				enabled: true,
				...(config.baseUrl ? { baseUrl: config.baseUrl } : {}),
				...(config.headers ? { headers: config.headers } : {}),
				...(config.api ? { api: config.api } : {}),
				...(config.apiKey ? { apiKey: config.apiKey } : {}),
				models: config.models ?? [],
				createdAt: now,
			};
		}
		const endpointsFile = home ? join(home, "endpoints.json") : undefined;
		const endpoints: Record<string, { baseUrl?: string; headers?: Record<string, string> }> =
			endpointsFile && existsSync(endpointsFile) ? JSON.parse(readFileSync(endpointsFile, "utf8")) : {};
		const signedIn = new Set((await credentials.list()).map((info) => info.providerId));
		for (const [id, provider] of builtin) {
			if (id in next.providers || (!signedIn.has(id) && !(id in endpoints))) continue;
			next.providers[id] = {
				type: id,
				name: provider.name,
				enabled: true,
				...endpoints[id],
				// It may have had the environment's key rather than a stored one.
				...(signedIn.has(id) ? {} : { ambient: true }),
				createdAt: now,
			};
		}
		if (file && read) copyFileSync(file, join(home!, "providers.v1.json"));
		if (endpointsFile && existsSync(endpointsFile)) renameSync(endpointsFile, join(home!, "endpoints.v1.json"));
		if (file && (read || Object.keys(next.providers).length > 0)) writeSharedJson(file, next);
		return next;
	}

	const taken = (id: string) => id === FAUX || id in state.providers || state.retired.includes(id);
	/** An id for a new provider: its type and a few letters. Never one that was used before. */
	const newId = (type: string, preferred?: string) => {
		if (preferred && !taken(preferred)) return preferred;
		for (;;) {
			const id = `${type}-${randomBytes(3).toString("hex").slice(0, 4)}`;
			if (!taken(id)) return id;
		}
	};
	/** A name no other provider has: the wanted one, or it with a number. */
	const freeName = (wanted: string, except?: string) => {
		const used = new Set(
			Object.entries(state.providers)
				.filter(([id]) => id !== except)
				.map(([, provider]) => provider.name),
		);
		if (!used.has(wanted)) return wanted;
		for (let n = 2; ; n += 1) if (!used.has(`${wanted} ${n}`)) return `${wanted} ${n}`;
	};

	/**
	 * What the environment configures, added once each. A key in the gateway's environment is how a first provider
	 * usually gets there; after that it is a provider like the others, and removing it is not undone here.
	 */
	async function addFromEnvironment() {
		let changed = false;
		const once = (mark: string) => {
			if (state.seen.includes(mark)) return false;
			state.seen.push(mark);
			changed = true;
			return true;
		};
		if (env.OPENAI_API_KEY && !state.seen.includes("env:openai")) {
			try {
				const config = await environmentProvider(env);
				if (config && once("env:openai")) {
					state.providers[newId("openai-compatible", "openai")] = {
						type: "openai-compatible",
						name: freeName(config.name ?? "OpenAI"),
						enabled: true,
						baseUrl: config.baseUrl!,
						api: config.api!,
						// Not the key: where it is, so a new key in the environment is the provider's new key.
						apiKey: "$OPENAI_API_KEY",
						models: config.models ?? [],
						createdAt: Date.now(),
					};
				}
			} catch (error) {
				log("the OpenAI endpoint of the environment was not added:", error instanceof Error ? error.message : error);
			}
		}
		for (const [id, provider] of builtin) {
			// OPENAI_API_KEY is the endpoint above, whatever address it is for.
			if (state.seen.includes(`env:${id}`) || id in state.providers || (id === "openai" && env.OPENAI_API_KEY))
				continue;
			const apiKey = provider.auth.apiKey;
			if (!apiKey) continue;
			const input = { ctx: authContext, signal: AbortSignal.timeout(5_000) };
			const found = await (apiKey.check ? apiKey.check(input) : apiKey.resolve(input)).catch(() => undefined);
			if (!found || !once(`env:${id}`)) continue;
			state.providers[newId(id, id)] = {
				type: id,
				name: freeName(provider.name),
				enabled: true,
				ambient: true,
				createdAt: Date.now(),
			};
		}
		if (changed) persist();
	}
	if (!replica) await addFromEnvironment();

	/** A model of a provider's own list, with what pi-ai's catalog knows about one of that id. */
	const modelOf =
		(provider: string, baseUrl: string, api: string, headers: Record<string, string> | undefined) =>
		(model: CustomModelConfig) => {
			const known = catalog.get(model.id);
			return {
				id: model.id,
				name: model.name ?? known?.name ?? model.id,
				api: model.api && APIS.includes(model.api) ? model.api : api,
				provider,
				baseUrl,
				// pi sends a model's headers, not a provider's.
				...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
				reasoning: model.reasoning ?? known?.reasoning ?? false,
				...(known?.thinkingLevelMap ? { thinkingLevelMap: known.thinkingLevelMap } : {}),
				input: model.input ?? known?.input ?? ["text", "image"],
				cost: known?.cost ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
				contextWindow: model.contextWindow ?? known?.contextWindow ?? 200_000,
				maxTokens: model.maxTokens ?? known?.maxTokens ?? 32_000,
			} as unknown as AnyModel;
		};

	function build(id: string, stored: StoredProvider): Provider {
		const baseUrl = (stored.baseUrl ?? "").replace(/\/+$/, "");
		const type = builtin.get(stored.type);
		const hidden = new Set(stored.hidden ?? []);
		const visible = (stored.models ?? []).filter((model) => !hidden.has(model.id));
		if (type) {
			const instance = asInstance(type, {
				id,
				name: stored.name,
				...(baseUrl ? { baseUrl } : {}),
				...(stored.headers ? { headers: stored.headers } : {}),
				...(stored.ambient ? { ambient: true } : {}),
			});
			if (hidden.size === 0 && !stored.models?.length) return instance;
			// Its own choice from the type's catalog, and models the catalog does not have.
			const api = type.getModels()[0]?.api ?? "openai-completions";
			const added = visible.map(modelOf(id, baseUrl || type.baseUrl || "", api, stored.headers));
			const own = (list: readonly { id: string }[]) => [
				...list.filter((model) => !hidden.has(model.id) && !added.some((extra) => extra.id === model.id)),
				...added,
			];
			return new Proxy(instance, {
				get(target, key) {
					if (key === "getModels") return () => own(target.getModels());
					if (key === "getAllModels" && target.getAllModels) return () => own(target.getAllModels!());
					return Reflect.get(target, key, target);
				},
			});
		}
		const api =
			stored.api && APIS.includes(stored.api) ? stored.api : (GENERIC[stored.type]?.api ?? "openai-completions");
		const apiKey = resolveKey(stored.apiKey) ?? "";
		return createProvider({
			id,
			name: stored.name,
			baseUrl,
			// A local server needs no key: a generic provider can always be asked.
			auth: { apiKey: { name: "API key", resolve: async () => ({ auth: { apiKey } }) } },
			models: visible.map(modelOf(id, baseUrl, api, stored.headers)),
			api: {
				"openai-completions": openAICompletionsApi(),
				"openai-responses": openAIResponsesApi(),
				"anthropic-messages": anthropicMessagesApi(),
				"google-generative-ai": googleGenerativeAIApi(),
			},
		} as never) as unknown as Provider;
	}

	/**
	 * Bring the runtime in line with the providers there are, then work out which models can be used right now.
	 * Running requests keep the provider they started with.
	 */
	async function refresh() {
		const current = ++revision;
		const wanted = Object.entries(state.providers).filter(
			([, stored]) => stored.enabled && (!stored.apiKey || Boolean(resolveKey(stored.apiKey))),
		);
		const keep = new Set([FAUX, ...wanted.map(([id]) => id), ...(magpie?.accounts.keys() ?? [])]);
		for (const provider of models.getProviders()) if (!keep.has(provider.id)) models.deleteProvider(provider.id);
		for (const [id, stored] of wanted) {
			try {
				models.setProvider(proxyProvider(build(id, stored)) as never);
			} catch (error) {
				models.deleteProvider(id);
				log(`provider ${id} is not usable:`, error instanceof Error ? error.message : error);
			}
		}
		// Restoring plugins on restart must not move them ahead of the user's regular providers.
		for (const { provider } of magpie?.accounts.values() ?? []) models.setProvider(provider);
		const available = (await models.getAvailable()) as readonly Model<string>[];
		if (current !== revision) return;
		const real = available.filter((model) => model.provider !== FAUX);
		// The scripted model stays registered (old test sessions keep working) but is only offered when asked for,
		// or when there is nothing else.
		offered =
			env.ARGONIUM_FAUX === "1" || real.length === 0 ? [...real, ...(faux.models as unknown as Model<string>[])] : real;
		for (const listener of changeListeners) listener();
	}
	models.setProvider(faux.provider);
	// AOT's process.execPath is the compiled application, not the Bun CLI. Never re-launch the gateway as a host.
	const magpie = home && !nativeRoot && !replica ? new Magpie(home, taken, refresh) : undefined;
	await magpie?.restart();
	await refresh();
	// Some providers publish their model list at run time; fetch those once the gateway is up, without holding it up.
	void models
		.refresh()
		.then(refresh)
		.catch((error) => log("could not refresh provider model lists:", error instanceof Error ? error.message : error));

	const describe = (model: Model<string>): ModelInfo => ({
		provider: model.provider,
		providerName: state.providers[model.provider]?.name ?? magpie?.accounts.get(model.provider)?.provider.name,
		id: model.id,
		name: model.name,
		reasoning: model.reasoning,
		thinkingLevels: getSupportedThinkingLevels(model as never),
		contextWindow: model.contextWindow,
	});
	const methodsOf = (type: Provider | undefined): ProviderInfo["methods"] => {
		if (!type) return [];
		const { oauth, apiKey } = type.auth;
		return [
			...(oauth
				? [
						{
							type: "oauth" as const,
							name: oauth.name,
							...(oauth.loginLabel ? { label: oauth.loginLabel } : {}),
							...(oauth.isSubscription ? { subscription: true } : {}),
						},
					]
				: []),
			...(apiKey?.login ? [{ type: "api_key" as const, name: apiKey.name }] : []),
		];
	};
	const address = (value: string | undefined, required: boolean) => {
		const baseUrl = value?.trim().replace(/\/+$/, "") ?? "";
		if (!baseUrl && required) throw new Error("A provider of this type needs a base URL (http:// or https://).");
		if (baseUrl && !/^https?:\/\//.test(baseUrl)) throw new Error("The base URL must start with http:// or https://.");
		return baseUrl;
	};
	/** Apply a change to a provider as kept; `previous` is what there was. */
	const changed = async (id: string, previous: StoredProvider, change: ProviderChange): Promise<StoredProvider> => {
		const generic = !builtin.has(previous.type);
		const next: StoredProvider = { ...previous };
		if (change.name !== undefined) {
			const name = change.name.trim();
			if (!name) throw new Error("A provider needs a name.");
			next.name = freeName(name, id);
		}
		if (change.baseUrl !== undefined || (generic && !previous.baseUrl)) {
			const baseUrl = address(change.baseUrl, generic);
			if (baseUrl) next.baseUrl = baseUrl;
			else delete next.baseUrl;
		}
		if (change.headers !== undefined) {
			if (Object.keys(change.headers).length > 0) next.headers = change.headers;
			else delete next.headers;
		}
		if (change.api !== undefined && generic) {
			if (!APIS.includes(change.api)) throw new Error(`Not a request format: ${change.api}`);
			next.api = change.api;
		}
		if (change.models !== undefined) {
			const seen = new Set<string>();
			next.models = change.models.map((model) => {
				const id = model.id.trim();
				if (!id || seen.has(id)) throw new Error("Model IDs must be nonempty and unique within a provider.");
				seen.add(id);
				for (const n of [model.contextWindow, model.maxTokens])
					if (n !== undefined && (!Number.isSafeInteger(n) || n <= 0))
						throw new Error("Token limits must be positive integers.");
				return { ...model, id };
			});
		}
		if (change.hidden !== undefined) next.hidden = [...new Set(change.hidden)];
		if (change.apiKey) {
			if (generic) next.apiKey = change.apiKey;
			else {
				// A key of one of pi's types is a sign-in like any other, kept where those are.
				if (!builtin.get(previous.type)!.auth.apiKey) throw new Error(`${previous.name} does not sign in with a key.`);
				await credentials.modify(id, async () => ({ type: "api_key", key: change.apiKey! }));
				delete next.ambient;
			}
		}
		return next;
	};
	const known = (id: string) => {
		const stored = state.providers[id];
		if (!stored) throw new Error(`No such provider: ${id}`);
		return stored;
	};

	const catalogForType: ModelSetup["catalogForType"] = (type) =>
		(builtin.get(type)?.getModels() ?? []).map(({ id, name, contextWindow, reasoning }) => ({
			id,
			name,
			contextWindow,
			reasoning,
		}));
	// Resolve names and previous settings only after earlier credential and configuration writes finish.
	const serial = writeQueue();
	const write = replica ? readOnly : serial;
	const setup: ModelSetup = {
		magpie,
		get revision() {
			return revision;
		},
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
		typeOf: (id) => state.providers[id]?.type,
		catalog: (id) => catalogForType(known(id).type),
		catalogForType,
		types() {
			const generic = Object.entries(GENERIC).map(
				([id, type]): ProviderTypeInfo => ({
					id,
					name: type.name,
					generic: true,
					api: type.api,
					methods: [],
					modelCount: 0,
				}),
			);
			const own = [...builtin.values()]
				.map(
					(type): ProviderTypeInfo => ({
						id: type.id,
						name: type.name,
						generic: false,
						...(type.baseUrl ? { baseUrl: type.baseUrl } : {}),
						methods: methodsOf(type),
						modelCount: type.getModels().length,
					}),
				)
				.sort((a, b) => a.name.localeCompare(b.name));
			return [...own, ...generic];
		},
		async providers() {
			const stored = new Map((await credentials.list()).map((info) => [info.providerId, info.type]));
			const listed = await Promise.all(
				Object.entries(state.providers).map(async ([id, provider]): Promise<ProviderInfo> => {
					const type = builtin.get(provider.type);
					const check = type && provider.enabled ? await models.checkAuth(id).catch(() => undefined) : undefined;
					const storedType = stored.get(id);
					const fromEnvironment = type
						? provider.ambient === true && !storedType
						: provider.apiKey?.startsWith("$") === true;
					return {
						id,
						name: provider.name,
						origin: "custom",
						type: provider.type,
						typeName: type?.name ?? GENERIC[provider.type]?.name ?? provider.type,
						enabled: provider.enabled,
						// Keys stay on the gateway: a client gets everything else, and whether a key is set.
						config: {
							...(provider.baseUrl ? { baseUrl: provider.baseUrl } : type?.baseUrl ? {} : {}),
							...(provider.headers ? { headers: provider.headers } : {}),
							...(type ? {} : { api: provider.api ?? GENERIC[provider.type]?.api ?? "openai-completions" }),
							...(provider.models ? { models: provider.models } : {}),
						},
						...(provider.hidden?.length ? { hidden: provider.hidden } : {}),
						auth: type
							? {
									configured: provider.enabled ? check !== undefined : Boolean(storedType),
									...(check || storedType ? { source: fromEnvironment ? "environment" : "stored" } : {}),
									...(check?.source ? { label: check.source } : {}),
								}
							: {
									// A server that wants no key can always be asked; a key that is named and not there cannot be sent.
									configured: !provider.apiKey || Boolean(resolveKey(provider.apiKey)),
									source: fromEnvironment ? "environment" : "stored",
									...(fromEnvironment ? { label: provider.apiKey!.slice(1) } : {}),
								},
						...(type
							? storedType
								? { stored: storedType }
								: {}
							: provider.apiKey && !fromEnvironment
								? { stored: "api_key" as const }
								: {}),
						methods: methodsOf(type),
						modelCount: offered.filter((model) => model.provider === id).length,
					};
				}),
			);
			const order = Object.keys(state.providers);
			listed.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
			for (const { info } of magpie?.accounts.values() ?? []) listed.push({ ...info });
			return listed;
		},
		add(type, change) {
			return write(async () => {
				const from = builtin.get(type);
				if (!from && !GENERIC[type]) throw new Error(`No such provider type: ${type}`);
				const id = newId(type);
				const blank: StoredProvider = { type, name: "", enabled: true, createdAt: Date.now() };
				const name = change.name?.trim() || from?.name || GENERIC[type]!.name;
				try {
					state.providers[id] = await changed(id, blank, { ...change, name });
				} catch (error) {
					await credentials.delete(id);
					throw error;
				}
				persist();
				await refresh();
				return id;
			});
		},
		update(id, change) {
			return write(async () => {
				state.providers[id] = await changed(id, known(id), change);
				persist();
				await refresh();
			});
		},
		setEnabled(id, enabled) {
			return write(async () => {
				state.providers[id] = { ...known(id), enabled };
				persist();
				await refresh();
			});
		},
		remove(id) {
			return write(async () => {
				known(id);
				delete state.providers[id];
				state.retired.push(id);
				persist();
				await credentials.delete(id);
				await refresh();
			});
		},
		async discover(baseUrl, apiKey, providerId, api, headers) {
			const url = address(baseUrl, true);
			const saved = providerId ? known(providerId) : undefined;
			if (
				saved?.headers &&
				url !== saved.baseUrl &&
				Object.entries(headers ?? {}).some(([key, value]) => saved.headers?.[key] === value)
			)
				throw new Error("Review and replace saved headers before fetching models at a different address.");
			if (saved?.apiKey && !apiKey && url !== saved.baseUrl)
				throw new Error("Enter a key for the new address before fetching models.");
			const ref = apiKey || saved?.apiKey;
			const key = resolveKey(ref);
			if (ref && !key) throw new Error("The configured API key is unavailable.");
			const ids = await listEndpointModels(
				url,
				key ?? "",
				true,
				api ?? saved?.api,
				headers ?? (url === saved?.baseUrl ? saved?.headers : undefined),
			);
			return ids.map((id) => ({ id }));
		},
		refresh,
		reload: () =>
			serial(async () => {
				state = await load();
				await refresh();
			}),
		onChanged: (listener) => void changeListeners.add(listener),
	};
	return setup;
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

async function listEndpointModels(
	baseUrl: string,
	apiKey: string,
	strict = false,
	api?: string,
	extra?: Record<string, string>,
): Promise<string[]> {
	try {
		const headers = new Headers(extra);
		if (api === "anthropic-messages") {
			if (apiKey) headers.set("x-api-key", apiKey);
			if (!headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01");
		} else if (api === "google-generative-ai") {
			if (apiKey) headers.set("x-goog-api-key", apiKey);
		} else if (apiKey) headers.set("authorization", `Bearer ${apiKey}`);
		const response = await gatewayFetch(`${baseUrl}/models`, {
			redirect: "error",
			headers,
			signal: AbortSignal.timeout(10_000),
		});
		if (!response.ok) throw new Error(`The endpoint answered HTTP ${response.status}.`);
		const body = (await response.json()) as { data?: { id?: string }[]; models?: { name?: string }[] };
		const ids = body.data?.map((m) => m.id) ?? body.models?.map((m) => m.name?.replace(/^models\//, ""));
		if (!ids) throw new Error("The endpoint did not return a model list.");
		return [...new Set(ids.flatMap((id) => (typeof id === "string" && id.trim() ? [id.trim()] : [])))];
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
		// Refill on consumption: a fast local benchmark can drain the queue between timer ticks.
		if (faux.getPendingResponseCount() < 50) refill();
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
