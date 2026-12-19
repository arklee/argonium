import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	type CallToolResult,
	Client,
	ProtocolError,
	SdkHttpError,
	StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import * as z from "zod";

export type McpDefinition = import("@argonium/shared").McpServerForm;
export interface McpTool {
	name: string;
	description?: string;
	inputSchema: Record<string, unknown>;
}

const toolsSchema = z
	.array(
		z.object({
			name: z.string().min(1),
			description: z.string().optional(),
			inputSchema: z.record(z.string(), z.unknown()),
		}),
	)
	.refine((tools) => new Set(tools.map((t) => t.name)).size === tools.length);
const idleMs = 10 * 60_000;
export const catalogTtlMs = 24 * 60 * 60_000;
const connectMs = 15_000;
const callMs = 120_000;
const outputLimit = 32_000;

function transportFor(cwd: string, definition: McpDefinition) {
	if (definition.transport === "http") {
		const url = URL.parse(definition.url);
		if (!url || !["http:", "https:"].includes(url.protocol) || url.username || url.password) {
			throw new Error("Invalid MCP URL");
		}
		return new StreamableHTTPClientTransport(url, { requestInit: { headers: definition.headers } });
	}
	// The SDK spawns without a shell and adds only its safe environment allowlist.
	return new StdioClientTransport({
		command: definition.command,
		args: definition.args,
		env: definition.env,
		cwd: resolve(cwd, definition.cwd ?? "."),
		stderr: "ignore",
	});
}

function plainText(result: CallToolResult): string {
	const parts: string[] = [];
	for (const block of result.content) {
		if (block.type === "text") parts.push(block.text);
		else if (block.type === "resource" && "text" in block.resource) parts.push(block.resource.text);
		else if (block.type === "resource_link") parts.push(block.uri);
	}
	const text = parts.join("\n") || JSON.stringify(result.structuredContent) || "[No text returned]";
	const marker = "\n[truncated]";
	return text.length > outputLimit ? text.slice(0, outputLimit - marker.length) + marker : text;
}

interface Connection {
	id: string;
	sessionId: string;
	key: string;
	client: Client;
	transport: ReturnType<typeof transportFor>;
	ready: Promise<void>;
	connected: boolean;
	active: number;
	idle?: NodeJS.Timeout;
	discovery?: Promise<McpTool[]>;
}

// Bound the entire handshake, including the HTTP acknowledgement of notifications/initialized.
// An aborted waiter can leave a shared handshake running for another caller.
async function waitForConnection(ready: Promise<void>, signal?: AbortSignal) {
	let timeout: NodeJS.Timeout | undefined;
	let abort: (() => void) | undefined;
	try {
		await new Promise<void>((resolve, reject) => {
			abort = () => reject(signal?.reason);
			signal?.addEventListener("abort", abort, { once: true });
			timeout = setTimeout(() => reject(new Error("MCP connection timed out")), connectMs).unref();
			ready.then(resolve, reject);
		});
	} finally {
		if (abort) signal?.removeEventListener("abort", abort);
		clearTimeout(timeout);
	}
}

export class McpClientPool {
	private readonly connections = new Map<string, Connection>();
	private readonly cacheDir: string;

	constructor(
		home: string,
		private readonly onChange?: (sessionId: string) => void,
		private readonly onToolsChanged?: (sessionId: string, key: string) => void,
	) {
		this.cacheDir = join(home, "cache", "mcp");
	}

	private cachePath(key: string) {
		return join(this.cacheDir, `${createHash("sha256").update(key).digest("hex")}.json`);
	}

	cached(key: string): { tools: McpTool[]; checked: number } | undefined {
		try {
			const path = this.cachePath(key);
			const checked = statSync(path).mtimeMs;
			if (Date.now() - checked > catalogTtlMs) return;
			return { tools: toolsSchema.parse(JSON.parse(readFileSync(path, "utf8"))), checked };
		} catch {
			return undefined;
		}
	}

	connected(sessionId: string, key: string): boolean {
		return this.connections.get(JSON.stringify([sessionId, key]))?.connected ?? false;
	}

	private acquire(sessionId: string, key: string, cwd: string, definition: McpDefinition): Connection {
		const id = JSON.stringify([sessionId, key]);
		const existing = this.connections.get(id);
		if (existing) return existing;
		const client = new Client(
			{ name: "argonium", version: "0.1.1" },
			{
				listChanged: {
					tools: {
						autoRefresh: false,
						onChanged: () => {
							if (this.connections.get(id)?.client === client) this.onToolsChanged?.(sessionId, key);
						},
					},
				},
			},
		);
		const transport = transportFor(cwd, definition);
		const entry: Connection = {
			id,
			sessionId,
			key,
			client,
			transport,
			active: 0,
			connected: false,
			ready: client.connect(transport, { timeout: connectMs }).then(() => {
				if (this.connections.get(id) !== entry) throw new Error("MCP connection closed");
				entry.connected = true;
				this.onChange?.(sessionId);
			}),
		};
		this.connections.set(id, entry);
		client.onclose = () => this.forget(entry);
		return entry;
	}

	private forget(entry: Connection) {
		if (this.connections.get(entry.id) !== entry) return false;
		this.connections.delete(entry.id);
		clearTimeout(entry.idle);
		if (entry.connected) this.onChange?.(entry.sessionId);
		return true;
	}

	private async dispose(entry: Connection) {
		if (!this.forget(entry)) return;
		if (entry.transport instanceof StreamableHTTPClientTransport && entry.transport.sessionId) {
			await Promise.race([entry.transport.terminateSession().catch(() => {}), delay(1000, undefined, { ref: false })]);
		}
		await entry.client.close().catch(() => {});
	}

	async close(sessionId?: string, key?: string): Promise<void> {
		const entries = [...this.connections.values()].filter(
			(c) => (sessionId === undefined || c.sessionId === sessionId) && (key === undefined || c.key === key),
		);
		await Promise.all(entries.map((entry) => this.dispose(entry)));
	}

	private async run<T>(entry: Connection, action: () => Promise<T>, signal?: AbortSignal): Promise<T> {
		clearTimeout(entry.idle);
		entry.active++;
		try {
			if (!entry.connected) await waitForConnection(entry.ready, signal);
			signal?.throwIfAborted();
			if (this.connections.get(entry.id) !== entry) throw new Error("MCP connection closed");
			return await action();
		} catch (error) {
			if (signal?.aborted) {
				if (entry.active === 1) void this.dispose(entry);
				throw signal.reason;
			}
			if (error instanceof ProtocolError) {
				throw new Error(`MCP error (${error.code}): ${error.message.slice(0, 500)}`);
			}
			void this.dispose(entry);
			// SDK errors can contain endpoint URLs, response bodies, or spawn arguments.
			if (error instanceof SdkHttpError) throw new Error(`MCP HTTP ${error.status}`);
			throw new Error(entry.connected ? "MCP request failed or timed out" : "MCP connection failed or timed out");
		} finally {
			if (--entry.active === 0 && this.connections.get(entry.id) === entry) {
				entry.idle = setTimeout(() => void this.dispose(entry), idleMs).unref();
			}
		}
	}

	async discover(sessionId: string, key: string, cwd: string, definition: McpDefinition): Promise<McpTool[]> {
		const entry = this.acquire(sessionId, key, cwd, definition);
		entry.discovery ??= this.run(entry, async () => {
			// SDK v2 aggregates all pages (64-page cap) when no cursor is supplied.
			const result = await entry.client.listTools(undefined, {
				cacheMode: "refresh",
				signal: AbortSignal.timeout(connectMs),
			});
			const tools = toolsSchema.parse(result.tools);
			if (this.connections.get(entry.id) !== entry) throw new Error("MCP connection closed");
			try {
				mkdirSync(this.cacheDir, { recursive: true, mode: 0o700 });
				const path = this.cachePath(key);
				const tmp = `${path}.${randomUUID()}`;
				writeFileSync(tmp, JSON.stringify(tools), { flag: "wx", mode: 0o600 });
				renameSync(tmp, path);
			} catch {
				// A read-only cache must not prevent live discovery.
			}
			return tools;
		}).finally(() => {
			entry.discovery = undefined;
		});
		return entry.discovery;
	}

	async call(
		sessionId: string,
		key: string,
		cwd: string,
		definition: McpDefinition,
		tool: string,
		args: Record<string, unknown>,
		signal?: AbortSignal,
	): Promise<string> {
		signal?.throwIfAborted();
		const entry = this.acquire(sessionId, key, cwd, definition);
		// Use the typed RPC directly: never refresh and replay a side-effecting tools/call.
		const result = await this.run(
			entry,
			() =>
				entry.client.request(
					{ method: "tools/call", params: { name: tool, arguments: args } },
					{ signal, timeout: callMs },
				),
			signal,
		);
		const text = plainText(result);
		if (result.isError) throw new Error(text);
		return text;
	}
}
