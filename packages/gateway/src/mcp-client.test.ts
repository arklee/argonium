import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { McpClientPool, type McpDefinition } from "./mcp-client.ts";

let home: string;
let pool: McpClientPool;
const changed = vi.fn();
const key = "a".repeat(64);
const info = { name: "fixture", version: "1" };

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "argonium-mcp-"));
	pool = new McpClientPool(home, changed.mockClear());
});

afterEach(async () => {
	vi.useRealTimers();
	await pool.close();
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

test("stdio uses explicit env and literal args, reuses a session, and closes selectively", async () => {
	vi.stubEnv("PRIVATE_GATEWAY_TOKEN", "sensitive");
	const program = `
		require("node:readline").createInterface({input:process.stdin}).on("line", line => {
			const {id,method,params} = JSON.parse(line);
			if (id === undefined) return;
			const result = method === "initialize"
				? {protocolVersion:params.protocolVersion,serverInfo:${JSON.stringify(info)},capabilities:{tools:{}}}
				: {content:[{type:"text",text:JSON.stringify([process.pid,process.env.PRIVATE_GATEWAY_TOKEN,
					process.env.EXPLICIT,process.argv.at(-1),params.arguments.value])}]};
			console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
		});`;
	const literal = "$(echo nope) *";
	const definition: McpDefinition = {
		transport: "stdio",
		command: process.execPath,
		args: ["-e", program, "--", "fixture", literal],
		env: { EXPLICIT: "ok" },
	};
	const call = async (session: string) =>
		JSON.parse(await pool.call(session, key, home, definition, "echo", { value: "hello" }));
	const first = await call("one");
	expect(first.slice(1)).toEqual([null, "ok", literal, "hello"]);
	expect(await call("one")).toEqual(first);
	expect((await call("two"))[0]).not.toBe(first[0]);
	await pool.close("one", key);
	expect(pool.connected("one", key)).toBe(false);
	expect(pool.connected("two", key)).toBe(true);
	expect(changed.mock.calls).toEqual([["one"], ["two"], ["one"]]);
});

async function mockHttp() {
	const methods: string[] = [];
	const server = createServer(async (req, res) => {
		if (req.method !== "POST") return res.writeHead(405).end();
		let body = "";
		for await (const chunk of req) body += chunk;
		const { id, method, params } = JSON.parse(body);
		methods.push(method);
		if (req.headers.authorization !== "Bearer private") return res.writeHead(401).end("sensitive body");
		if (id === undefined) return res.writeHead(202).end();
		const reply = (result: unknown) =>
			res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
		if (method === "initialize") {
			return reply({ protocolVersion: params.protocolVersion, serverInfo: info, capabilities: { tools: {} } });
		}
		if (method === "tools/list") {
			const name = params?.cursor === "next" ? "second" : "first";
			return reply({
				tools: [{ name, inputSchema: { type: "object" }, _meta: { private: true } }],
				nextCursor: name === "first" ? "next" : undefined,
			});
		}
		if (params.name === "fail") return res.writeHead(500).end("sensitive body");
		if (params.name === "wait") return;
		if (params.name === "structured") return reply({ content: [], structuredContent: { ok: true } });
		return reply({ content: [{ type: "text", text: "abc".repeat(20_000) }] });
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("Missing HTTP port");
	const definition: McpDefinition = {
		transport: "http",
		url: `http://127.0.0.1:${address.port}/mcp`,
		headers: { Authorization: "Bearer private" },
	};
	return { definition, methods, close: () => void server.close() };
}

test("HTTP discovery coalesces, paginates and caches only tool fields; calls return bounded text", async (ctx) => {
	const { methods, definition, close } = await mockHttp();
	ctx.onTestFinished(close);
	expect(pool.cached(key)).toBeUndefined();
	const discover = () => pool.discover("one", key, home, definition);
	const expected = ["first", "second"].map((name) => ({ name, inputSchema: { type: "object" } }));
	expect(await Promise.all([discover(), discover()])).toEqual([expected, expected]);
	expect(methods).toEqual(["initialize", "notifications/initialized", "tools/list", "tools/list"]);
	expect(new McpClientPool(home).cached(key)?.tools).toEqual(expected);
	const dir = join(home, "cache", "mcp");
	expect(readFileSync(join(dir, readdirSync(dir)[0]!), "utf8")).not.toContain("private");
	const call = (name: string) => pool.call("one", key, home, definition, name, {});
	expect(await call("structured")).toBe('{"ok":true}');
	expect(await call("large")).toMatch(/\[truncated\]$/);
	await expect(call("fail")).rejects.toThrow("MCP HTTP 500");
	expect(methods.filter((m) => m === "tools/call")).toHaveLength(3);
	expect(pool.connected("one", key)).toBe(false);
});

test("no automatic auth or credential-bearing errors; cancellation closes a pending call", async (ctx) => {
	const { methods, definition, close } = await mockHttp();
	ctx.onTestFinished(close);
	await expect(pool.discover("one", key, home, { ...definition, headers: {} })).rejects.toThrow(/^MCP HTTP 401$/);
	expect(methods).toEqual(["initialize"]);
	const controller = new AbortController();
	const call = pool.call("one", key, home, definition, "wait", {}, controller.signal);
	await vi.waitFor(() => expect(methods).toContain("tools/call"));
	controller.abort();
	await expect(call).rejects.toMatchObject({ name: "AbortError" });
	expect(pool.connected("one", key)).toBe(false);
});

test("idle connections expire without losing cached discovery", async (ctx) => {
	const { definition, close } = await mockHttp();
	ctx.onTestFinished(close);
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	const tools = await pool.discover("one", key, home, definition);
	vi.advanceTimersByTime(599_999);
	expect(pool.connected("one", key)).toBe(true);
	vi.advanceTimersByTime(1);
	expect(pool.connected("one", key)).toBe(false);
	expect(pool.cached(key)?.tools).toEqual(tools);
	const dir = join(home, "cache", "mcp");
	const old = new Date(Date.now() - 25 * 60 * 60_000);
	utimesSync(join(dir, readdirSync(dir)[0]!), old, old);
	expect(pool.cached(key)).toBeUndefined();
});

test("JSON-RPC protocol errors surface the message without disposing the stdio connection", async () => {
	const program = `
		require("node:readline").createInterface({input:process.stdin}).on("line", line => {
			const {id,method,params} = JSON.parse(line);
			if (id === undefined) return;
			if (method === "initialize") {
				console.log(JSON.stringify({jsonrpc:"2.0",id,result:{protocolVersion:params.protocolVersion,serverInfo:${JSON.stringify(info)},capabilities:{tools:{}}}}));
			} else if (params.name === "bad") {
				console.log(JSON.stringify({jsonrpc:"2.0",id,error:{code:-32602,message:"Missing required field: path"}}));
			} else {
				console.log(JSON.stringify({jsonrpc:"2.0",id,result:{content:[{type:"text",text:"ok"}]}}));
			}
		});`;
	const definition: McpDefinition = {
		transport: "stdio",
		command: process.execPath,
		args: ["-e", program],
	};
	await expect(pool.call("one", key, home, definition, "bad", {})).rejects.toThrow("Missing required field: path");
	expect(pool.connected("one", key)).toBe(true);
	expect(await pool.call("one", key, home, definition, "good", {})).toBe("ok");
});
