import { execFile } from "node:child_process";
import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import type { ProxySetting } from "@argonium/shared";
import { fauxProvider, normalizeContext } from "@earendil-works/pi-ai";
import { afterEach, expect, it, vi } from "vitest";
import { setupModels } from "./models.ts";
import { gatewayFetch, installProxy, proxyProvider, proxyStatus, validateProxy } from "./proxy.ts";
import { requestJson } from "./services/http.ts";

const cleanup: (() => void)[] = [];
afterEach(() => {
	for (const close of cleanup.splice(0)) close();
	vi.restoreAllMocks();
});

async function listen(handle: RequestListener) {
	const server = createServer(handle);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	cleanup.push(() => server.close());
	return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it("validates saved settings and never publishes proxy credentials", () => {
	for (const url of ["", "socks://host", "http://user:pass@host", "https://@host", "http://host?q", "http://host/p"])
		expect(() => validateProxy({ mode: "manual", url })).toThrow();
	expect(() => validateProxy({ mode: "bad" })).toThrow();
	expect(() => validateProxy({ mode: "manual" })).toThrow();
	expect(() => validateProxy({ mode: "manual", noProxy: "http://user:pass@host" })).toThrow();
	expect(validateProxy({ mode: "manual", url: " http://proxy:8080/ " })).toEqual({
		mode: "manual",
		url: "http://proxy:8080",
	});
	const env = { HTTPS_PROXY: "https://user:pass@host:8443", NO_PROXY: "localhost,.internal" };
	expect(proxyStatus(undefined, env)).toEqual({
		source: "environment",
		effectiveUrl: "https://host:8443",
		effectiveNoProxy: env.NO_PROXY,
	});
	expect(proxyStatus({ mode: "direct" }, env)).toEqual({ source: "none" });
});

it("reports routing failures through Codex and Bedrock streams without dispatching requests", async () => {
	cleanup.push(installProxy(() => undefined, { HTTPS_PROXY: "socks://user:secret@host" }));
	const fake = fauxProvider({});
	const provider = proxyProvider(fake.provider);
	const context = normalizeContext({ messages: [] });
	for (const api of ["openai-codex-responses", "bedrock-converse-stream"]) {
		const model = { ...fake.getModel(), api, baseUrl: "https://model.example.invalid" };
		for (const stream of [provider.stream(model, context), provider.streamSimple(model, context)]) {
			const result = await stream.result();
			expect(result.stopReason).toBe("error");
			expect(result.errorMessage).toContain("HTTP(S) proxy");
			expect(result.errorMessage).not.toContain("secret");
		}
	}
	expect(fake.state.callCount).toBe(0);
});

it("uses HTTPS_PROXY for CONNECT and does not retry direct or expose proxy errors", async () => {
	const targets: string[] = [];
	const server = createServer();
	server.on("connect", (request, socket) => {
		targets.push(request.url!);
		socket.end("HTTP/1.1 403 private-message\r\nContent-Length: 0\r\n\r\n");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	cleanup.push(() => server.close());
	const proxy = `http://user:secret@127.0.0.1:${(server.address() as AddressInfo).port}`;
	cleanup.push(installProxy(() => undefined, { HTTPS_PROXY: proxy }));
	await expect(gatewayFetch("https://api.example.invalid", { signal: AbortSignal.timeout(2000) })).rejects.toThrow(
		/^HTTP request through the configured proxy failed\.$/,
	);
	expect(targets).toEqual(["api.example.invalid:443"]);
});

it("routes discovery, pi-ai SSE and services through the selected local proxy without replacing global fetch", async () => {
	const seen: string[] = [];
	const proxy = await listen((req, res) => {
		seen.push(req.url!);
		if (req.url?.endsWith("/chat/completions")) {
			res.writeHead(200, { "content-type": "text/event-stream" });
			res.write('data: {"choices":[{"index":0,"delta":{"role":"assistant","content":"proxied"}}]}\n\n');
			res.end('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
		} else res.end('{"data":[{"id":"test-model"}]}');
	});
	const other = await listen((_req, res) => res.end('{"other":true}'));
	const original = globalThis.fetch;
	let setting: ProxySetting | undefined;
	cleanup.push(installProxy(() => setting, { HTTP_PROXY: proxy }));
	const base = "http://api.example.invalid/v1";
	const setup = await setupModels({ OPENAI_BASE_URL: base, OPENAI_MODEL: "test-model", OPENAI_API_KEY: "test" });
	expect(await setup.discover(base)).toEqual([{ id: "test-model" }]);
	const model = setup.models.getModel(setup.model.provider, setup.model.modelId)!;
	const reply = await setup.models.completeSimple(model, {
		messages: [{ role: "user", content: "hello", timestamp: 0 }],
	});
	expect(reply.content).toMatchObject([{ type: "text", text: "proxied" }]);
	setting = { mode: "manual", url: other };
	expect(await requestJson(base, {}, {}, AbortSignal.timeout(2000))).toEqual({ other: true });
	expect(seen).toEqual([`${base}/models`, `${base}/chat/completions`]);
	expect(globalThis.fetch).toBe(original);
});

it("disables Bun's ambient proxy for direct mode and loopback, even after a proxied request", async () => {
	const origin = await listen((_req, res) => res.end("origin"));
	const proxy = await listen((_req, res) => res.end("proxy"));
	// Bun reads proxy environment at startup. Isolate that state from vitest and the developer's shell.
	const script = `
		import { installProxy, gatewayFetch } from "./src/proxy.ts";
		let setting;
		installProxy(() => setting, process.env);
		console.log(await (await fetch("${origin}")).text());
		console.log(await (await gatewayFetch("${origin}")).text());
		setting = {mode:"direct"};
		console.log(await (await gatewayFetch("${origin}")).text());
	`;
	const { stdout } = await promisify(execFile)(process.execPath, ["--no-env-file", "-e", script], {
		cwd: new URL("../", import.meta.url),
		env: { HTTP_PROXY: proxy },
	});
	expect(stdout.trim().split(/\s+/)).toEqual(["proxy", "origin", "origin"]);
});

it("matches bypass domains on label and port boundaries, and rejects invalid environment proxies", async () => {
	const mock = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response());
	let setting: ProxySetting | undefined;
	const env = { https_proxy: "https://proxy:8080", no_proxy: ".internal:443" };
	cleanup.push(installProxy(() => setting, env));
	await gatewayFetch("https://a.internal");
	await gatewayFetch("https://notinternal");
	await gatewayFetch("https://a.internal:8443");
	setting = { mode: "manual", url: "http://proxy:9000", noProxy: "*" };
	await gatewayFetch("https://other.invalid");
	setting = { mode: "direct" };
	await gatewayFetch("https://other.invalid");
	expect(mock.mock.calls.map(([, init]) => init)).toEqual([
		{ proxy: false },
		{ proxy: "https://proxy:8080/" },
		{ proxy: "https://proxy:8080/" },
		{ proxy: false },
		{ proxy: false },
	]);
	setting = undefined;
	env.https_proxy = "socks://user:secret@host";
	await expect(gatewayFetch("https://other.invalid")).rejects.toThrow("HTTP(S) proxy");
	expect(mock).toHaveBeenCalledTimes(5);
});
