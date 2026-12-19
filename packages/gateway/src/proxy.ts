import type { ProxySetting, ProxyStatus } from "@argonium/shared";
import { type Api, lazyStream, type Model, type Provider } from "@earendil-works/pi-ai";

type Env = Record<string, string | undefined>;
type Policy = { read: () => ProxySetting | undefined; env: Env };
const policies = new Set<Policy>();

// One gateway per process. Don't change global fetch, Bun's environment or child processes.
export function installProxy(read: Policy["read"], env: Env): () => void {
	const policy = { read, env };
	policies.add(policy);
	return () => policies.delete(policy);
}

function address(raw: string, manual: boolean) {
	const url = URL.parse(raw);
	if (
		!url ||
		!/^https?:\/\/[^/\\?#\s\p{Cc}]+\/?$/iu.test(raw) ||
		(manual && raw.includes("@")) ||
		/:\/?$/.test(raw) ||
		url.port === "0"
	)
		throw new Error("Expected an HTTP(S) proxy address, without a path, query or manual credentials.");
	return url;
}

function bypassList(value: unknown) {
	if (value === undefined) return;
	if (typeof value !== "string" || value.length > 4096 || /[^\w.*,: [\]-]/.test(value))
		throw new Error("Expected a comma-separated proxy bypass list of hosts.");
	for (const item of value.split(/[,\s]+/)) {
		if (!item || item === "*" || item === "::1") continue;
		const host = item.replace(/^\*?\./, "");
		if (host.includes("*") || host.endsWith(":") || !URL.canParse(`http://${host}`))
			throw new Error("Invalid proxy bypass host or port.");
	}
	return value.trim() || undefined;
}

export function validateProxy(value: unknown): ProxySetting {
	if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid proxy settings.");
	const { mode, url, noProxy } = value as ProxySetting;
	if (mode !== "manual" && mode !== "auto" && mode !== "direct") throw new Error("Invalid proxy mode.");
	const result: ProxySetting = { mode };
	if (mode === "manual" || url !== undefined) {
		if (typeof url !== "string") throw new Error("Invalid proxy address.");
		result.url = address(url.trim(), true).origin;
	}
	const list = bypassList(noProxy);
	if (list) result.noProxy = list;
	return result;
}

function config(setting: ProxySetting | undefined, env: Env) {
	if (setting?.mode === "direct") return {};
	if (setting?.mode === "manual") return { http: setting.url, https: setting.url, list: setting.noProxy };
	const http = env.http_proxy?.trim() || env.HTTP_PROXY?.trim();
	const https = env.https_proxy?.trim() || env.HTTPS_PROXY?.trim() || http;
	return { http, https, list: env.no_proxy || env.NO_PROXY };
}

export function proxyStatus(setting: ProxySetting | undefined, env: Env): ProxyStatus {
	const { https, list } = config(setting, env);
	if (!https) return { source: "none" };
	const status: ProxyStatus = { source: setting?.mode === "manual" ? "manual" : "environment" };
	try {
		status.effectiveUrl = address(https, status.source === "manual").origin;
		status.effectiveNoProxy = bypassList(list);
	} catch {
		// Never reflect malformed environment values (potentially including credentials).
	}
	return status;
}

function bypass(url: URL, list?: string) {
	const host = url.hostname.replace(/\.$/, "");
	const port = url.port || (url.protocol === "https:" ? "443" : "80");
	return list?.split(/[,\s]+/).some((item) => {
		if (item === "*") return true;
		const rule = item.toLowerCase().replace(/^\*?\./, "");
		if (rule === "::1") return host === "[::1]";
		const name = rule.replace(/:\d+$/, "");
		if (!name || (rule !== name && rule !== `${name}:${port}`)) return false;
		return host === name || host.endsWith(`.${name}`);
	});
}

function route(url: URL): string | false {
	const policy = [...policies].at(-1);
	if (!policy) return false;
	const setting = policy.read();
	const { http, https, list } = config(setting, policy.env);
	const raw = url.protocol === "https:" ? https : http;
	if (!raw) {
		if (setting?.mode === "manual") throw new Error("Missing manual proxy address.");
		return false;
	}
	const host = url.hostname.replace(/\.$/, "");
	if (
		host === "localhost" ||
		host.endsWith(".localhost") ||
		/^127\.\d+\.\d+\.\d+$/.test(host) ||
		/^\[::ffff:7f[\da-f]{2}:/.test(host) ||
		host === "[::]" ||
		host === "[::1]" ||
		host === "0.0.0.0"
	)
		return false;
	if (bypass(url, list)) return false;
	// Bun 1.5 applies the process NO_PROXY even to an explicit proxy URL. Don't silently go direct.
	if (bypass(url, process.env.no_proxy) || bypass(url, process.env.NO_PROXY))
		throw new Error("The gateway process NO_PROXY conflicts with the selected proxy.");
	return address(raw, setting?.mode === "manual").href;
}

export const gatewayFetch: typeof fetch = async (input, init) => {
	if (!policies.size) return fetch(input, init);
	const url = new URL(typeof input === "object" && "url" in input ? input.url : input);
	// Bun's explicit false disables automatic environment lookup; null and "" do not.
	const options = { ...init, proxy: route(url) };
	if (!options.proxy) return fetch(input, options);
	let response: Response;
	try {
		response = await fetch(input, options);
	} catch (error) {
		if (error instanceof Error && (error.name === "AbortError" || error.name === "TimeoutError")) throw error;
		// CONNECT failures can include arbitrary text supplied by the proxy.
		throw new Error("HTTP request through the configured proxy failed.");
	}
	if (response.status === 407) {
		await response.body?.cancel();
		throw new Error("HTTP proxy authentication required.");
	}
	return response;
};

// Inject at pi-ai's provider boundary, after auth, preserving custom transports such as compaction.
export function proxyProvider(provider: Provider): Provider {
	return new Proxy(provider, {
		get(target, key) {
			const method = Reflect.get(target, key, target);
			if (
				typeof method !== "function" ||
				!["stream", "streamSimple", "fetchDeferred", "cancelDeferred", "generateImages", "classify"].includes(
					String(key),
				)
			)
				return method;
			return (model: Model<Api>, context: unknown, options?: { fetch?: typeof fetch; signal?: AbortSignal }) => {
				if (!policies.size) return method.call(target, model, context, options);
				const codex = model.api === "openai-codex-responses";
				const bedrock = model.api === "bedrock-converse-stream";
				let proxied: string | false;
				try {
					proxied = (codex || bedrock) && route(new URL(model.baseUrl));
				} catch (error) {
					// Transport selection runs before fetch. Keep failures on the provider's normal async path.
					if (key !== "stream" && key !== "streamSimple" && key !== "fetchDeferred") return Promise.reject(error);
					return lazyStream(model, () => Promise.reject(error), undefined, options?.signal);
				}
				// Bedrock rejects custom fetch; let it report that rather than bypass a configured proxy.
				if (bedrock && !proxied) return method.call(target, model, context, options);
				return method.call(target, model, context, {
					...options,
					fetch: options?.fetch ?? gatewayFetch,
					...(codex && proxied ? { transport: "sse" } : {}),
				});
			};
		},
	});
}
