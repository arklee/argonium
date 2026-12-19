/** One Bun child per gateway. Only the child imports plugin code or reads plugin-auth.json. */
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { commandEnvironment } from "../exec/windows.ts";

declare const ARGONIUM_AOT: boolean;
const host = fileURLToPath(
	new URL(typeof ARGONIUM_AOT === "undefined" ? "../../vendor/magpie/host.js" : "./magpie/host.js", import.meta.url),
);
// host.js charges its window for the payload AND the overhead of each frame.
const FRAME_OVERHEAD = 2048;
export const PLACEHOLDER = "plugin-owned";

const PROXY_AND_CA_KEYS = [
	"HTTP_PROXY",
	"HTTPS_PROXY",
	"ALL_PROXY",
	"NO_PROXY",
	"http_proxy",
	"https_proxy",
	"all_proxy",
	"no_proxy",
	"SSL_CERT_FILE",
	"SSL_CERT_DIR",
	"NODE_EXTRA_CA_CERTS",
];

export function pluginEnvironment(source = process.env): NodeJS.ProcessEnv {
	const env = commandEnvironment(source);
	for (const key of PROXY_AND_CA_KEYS) {
		if (source[key]) env[key] = source[key];
	}
	return env;
}

type Reply =
	| { result: unknown }
	| { error: { message: string } }
	| { event: "head"; status: number; headers: Record<string, string> }
	| { event: "chunk"; data: string };

export class Bridge {
	private readonly child;
	private readonly closed: Promise<void>;
	private readonly pending = new Map<number, (message: Reply) => void>();
	private readonly lifetime = new AbortController();
	readonly signal = this.lifetime.signal;
	private next = 0;
	private failure?: Error;

	constructor(state: string, onFailure: (error: Error) => void) {
		const child = spawn(process.execPath, ["--no-env-file", "--no-install", host], {
			cwd: state,
			env: pluginEnvironment(),
			stdio: ["pipe", "pipe", "ignore"],
			windowsHide: true,
		});
		this.child = child;
		this.closed = new Promise((resolve) => {
			child.once("close", () => resolve());
			child.once("error", () => resolve());
		});
		const failed = (error: Error) => {
			if (this.failure) return;
			this.fail(error);
			child.kill("SIGKILL");
			onFailure(error);
		};
		child.on("error", failed);
		child.stdin.on("error", failed);
		child.on("exit", (code) => failed(new Error(`Magpie host exited (${code})`)));
		createInterface({ input: child.stdout })
			.on("error", failed)
			.on("line", (line) => {
				try {
					const reply = JSON.parse(line);
					// Unsolicited logs, toasts and auth notices are not replies. Never log raw frames.
					this.pending.get(reply.id)?.(reply);
				} catch {
					failed(new Error("Invalid Magpie host response"));
				}
			});
	}

	private fail(error: Error) {
		this.failure = error;
		this.lifetime.abort(error);
		for (const receive of this.pending.values()) receive({ error });
	}

	private send(method: string, params: object, id?: number) {
		if (!this.failure) this.child.stdin.write(`${JSON.stringify({ id, method, params })}\n`);
	}

	call<T>(method: string, params: object, signal = AbortSignal.timeout(30_000)): Promise<T> {
		return this.request<T>(method, params, signal);
	}

	private request<T>(method: string, params: object, signal: AbortSignal): Promise<T> {
		return new Promise((resolve, reject) => {
			if (this.failure) throw this.failure;
			signal.throwIfAborted();
			const id = ++this.next;
			let body: ReadableStreamDefaultController<Uint8Array> | undefined;
			let owed = 0;
			const finish = () => {
				this.pending.delete(id);
				signal.removeEventListener("abort", abort);
			};
			const cancel = () => {
				finish();
				this.send("abort", { id });
			};
			const abort = () => {
				cancel();
				body?.error(signal.reason);
				reject(signal.reason);
			};
			signal.addEventListener("abort", abort, { once: true });
			this.pending.set(id, (message) => {
				if ("error" in message) {
					finish();
					const error = new Error(message.error.message);
					body?.error(error);
					reject(error);
				} else if ("result" in message) {
					finish();
					body?.close();
					resolve(message.result as T);
				} else if (message.event === "head") {
					const stream = new ReadableStream<Uint8Array>(
						{
							start: (controller) => {
								body = controller;
							},
							pull: () => {
								if (owed) this.send("credit", { id, n: owed });
								owed = 0;
							},
							cancel,
						},
						{ highWaterMark: 0 },
					);
					const { headers, status } = message;
					resolve(new Response([204, 205, 304].includes(status) ? null : stream, { headers, status }) as T);
				} else if (message.event === "chunk" && typeof message.data === "string" && body) {
					const bytes = Buffer.from(message.data, "base64");
					owed += bytes.length + FRAME_OVERHEAD;
					body.enqueue(bytes);
				}
			});
			try {
				this.send(method, params, id);
			} catch (error) {
				finish();
				reject(error);
			}
		});
	}

	/** Pi builds and parses the vendor protocol. The host supplies the real credentials and transport. */
	fetch(
		target: { provider: string; account: string; npm: string; model: string; session?: string },
		base: string,
	): typeof fetch {
		return async (url, init) => {
			const request = new Request(url, init);
			const body = Buffer.from(await request.arrayBuffer()).toString("base64");
			// The loader can select a different endpoint for each account. Never forward its
			// credentials to a URL outside the model's declared API (e.g. an SDK redirect).
			if (!request.url.startsWith(`${base}/`)) throw new Error("Unexpected plugin request URL");
			const { baseURL, fetch: custom } = await this.call<{ baseURL: string; fetch: boolean }>(
				"load",
				target,
				AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
			);
			if (!baseURL && !custom && base === "https://magpie.invalid") throw new Error("Missing plugin API endpoint");
			let endpoint = (baseURL || base).replace(/\/+$/, "");
			let route = request.url.slice(base.length);
			// Anthropic's SDK appends /v1/messages, OpenCode's appends /messages.
			if (route.startsWith("/v1/messages")) {
				if (baseURL && base.endsWith("/v1") && !endpoint.endsWith("/v1")) endpoint += "/v1";
				route = route.slice(3);
			}
			for (const key of ["authorization", "x-api-key", "x-goog-api-key"]) {
				if (request.headers.get(key)?.includes(PLACEHOLDER)) request.headers.delete(key);
			}
			return this.request<Response>(
				"fetch",
				{
					...target,
					url: endpoint + route,
					method: request.method,
					headers: Object.fromEntries(request.headers),
					body,
					window: 64 * 1024,
				},
				request.signal,
			);
		};
	}

	async close() {
		this.fail(new Error("Magpie host closed"));
		this.child.stdin.end();
		// stdin EOF lets the host finish credential writes. Do not wait forever for a stuck hook.
		const timer = setTimeout(() => this.child.kill("SIGKILL"), 2000).unref();
		try {
			await this.closed;
		} finally {
			clearTimeout(timer);
		}
	}
}
