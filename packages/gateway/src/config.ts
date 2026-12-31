import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";

import type { TemporaryTrust } from "./settings.ts";

export const WORKER_FLAG = "--argonium-execution-child";

export interface GatewayConfig {
	/** Opt-in process count. The gateway assigns shard details, never a public request. */
	workers?: number;
	shard?: {
		slot: number;
		count: number;
		storage: string;
		databaseId?: string;
		existing?: boolean;
		trust?: TemporaryTrust;
	};
	/** Set only by the entrypoint when Desktop owns the gateway lifetime. */
	desktopPipe?: boolean;
	home: string;
	/** How this gateway shows up in clients; the hostname when unset. */
	name?: string;
	host: string;
	port: number;
	token: string;
	/** Directory new sessions start in when the client names none. */
	defaultCwd: string;
	/** "ask": every mutating tool call waits for an approval. "auto": none does. */
	permission: "ask" | "auto";
	/** "off" runs commands unconfined and asks instead, as on a machine with no sandbox. */
	sandbox: "auto" | "off";
	allowedOrigins: string[];
	/** Built web client to serve from the gateway's own origin, when present. */
	webRoot?: string;
	/**
	 * Provider settings: the process environment, over `$ARGONIUM_HOME/gateway.env`, over the file
	 * `ARGONIUM_ENV_FILE` names. Kept out of `process.env` so the agent's shell never inherits API keys.
	 */
	providerEnv: Record<string, string | undefined>;
	/** A public relay this gateway dials out to, so devices reach it without a public address (relay.ts). */
	relay?: { url: string; gatewayId: string };
}

// AOT modules have virtual URLs. Resolve external resources relative to the installed executable.
declare const ARGONIUM_AOT: boolean;
export const nativeRoot =
	typeof ARGONIUM_AOT !== "undefined" && ARGONIUM_AOT ? dirname(dirname(process.execPath)) : undefined;

/** The web client built by `bun run build`, served from the gateway's own origin when it exists. */
// Next to the source tree (packages/web/dist), or next to a packaged gateway's folder (scripts/package-gateway.mjs).
const BUNDLED_WEB = nativeRoot
	? join(nativeRoot, "web/dist")
	: (["../../web/dist", "../web/dist"]
			.map((path) => join(dirname(fileURLToPath(import.meta.url)), path))
			.find((path) => existsSync(join(path, "index.html"))) ?? "");

export function loadConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig {
	if (env.ARGONIUM_WORKERS !== undefined && !/^[1-8]$/.test(env.ARGONIUM_WORKERS))
		throw new Error("ARGONIUM_WORKERS must be an integer from 1 to 8");
	const home = env.ARGONIUM_HOME ?? join(homedir(), ".argonium");
	mkdirSync(home, { recursive: true, mode: 0o700 });
	// One static token for now, kept across restarts so open clients reconnect. Device pairing replaces it.
	const tokenFile = join(home, "token");
	if (!env.ARGONIUM_TOKEN && !existsSync(tokenFile)) {
		writeFileSync(tokenFile, randomBytes(24).toString("hex"), { mode: 0o600 });
	}
	const readEnv = (file: string | undefined) => (file && existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {});
	// gateway.env may point at another env file (one a different project already keeps), so keys live in one place.
	const own = readEnv(join(home, "gateway.env"));
	const fromFile = { ...readEnv(env.ARGONIUM_ENV_FILE ?? own.ARGONIUM_ENV_FILE), ...own };
	const setting = (name: string) => env[name] ?? fromFile[name];
	// The relay addresses this gateway by a random id, made once; it is an address, not a secret.
	const idFile = join(home, "gateway-id");
	if (!existsSync(idFile)) writeFileSync(idFile, randomBytes(9).toString("base64url"), { mode: 0o600 });
	const relayUrl = setting("ARGONIUM_RELAY_URL")?.replace(/\/+$/, "");
	return {
		home,
		...(env.ARGONIUM_WORKERS ? { workers: Number(env.ARGONIUM_WORKERS) } : {}),
		...(relayUrl ? { relay: { url: relayUrl, gatewayId: readFileSync(idFile, "utf8").trim() } } : {}),
		name: setting("ARGONIUM_NAME"),
		providerEnv: { ...fromFile, ...env },
		host: env.ARGONIUM_HOST ?? "127.0.0.1",
		port: Number(env.ARGONIUM_PORT ?? 7979),
		token: env.ARGONIUM_TOKEN ?? readFileSync(tokenFile, "utf8").trim(),
		defaultCwd: env.ARGONIUM_CWD ?? homedir(),
		permission: env.ARGONIUM_PERMISSION === "auto" ? "auto" : "ask",
		sandbox: env.ARGONIUM_SANDBOX === "off" ? "off" : "auto",
		allowedOrigins: (env.ARGONIUM_ALLOWED_ORIGINS ?? "http://localhost:5173,http://127.0.0.1:5173")
			.split(",")
			.map((origin) => origin.trim())
			.filter(Boolean),
		webRoot: env.ARGONIUM_WEB_ROOT ?? (BUNDLED_WEB || undefined),
	};
}

export const log = (...args: unknown[]) => console.error(new Date().toISOString(), ...args);
