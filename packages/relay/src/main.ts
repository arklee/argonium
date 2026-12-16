/**
 * The relay: a meeting point on a public address for gateways and devices that cannot reach each other directly.
 *
 *   gateway  --(dials out, stays connected)-->  /g            registers under its id
 *   device   --------------------------------->  /c/<id>      gets a channel to that gateway
 *
 * Everything on a channel is an end-to-end encrypted tunnel between the device and the gateway (shared/tunnel.ts).
 * The relay sees who talks to whom and how much; it cannot read or alter a frame, and it holds no tokens.
 * A gateway id belongs to whoever registered it first: the relay keeps a hash of that gateway's relay secret.
 *
 * It can also serve the web client, so a phone needs only a link. A page served from here is code the relay's
 * operator chose, so that is for a relay you run yourself; the desktop app brings its own client and needs no such
 * trust.
 *
 *   RELAY_PORT (7900)   RELAY_HOST (0.0.0.0)   RELAY_HOME (~/.argonium-relay)   RELAY_WEB_ROOT (../web/dist)
 * Put TLS in front of it (a reverse proxy) for anything beyond a test.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { type WebSocket, WebSocketServer } from "ws";

const PORT = Number(process.env.RELAY_PORT ?? 7900);
const HOST = process.env.RELAY_HOST ?? "0.0.0.0";
const HOME = process.env.RELAY_HOME ?? join(homedir(), ".argonium-relay");
const BUNDLED_WEB = join(dirname(fileURLToPath(import.meta.url)), "../../web/dist");
const WEB_ROOT = process.env.RELAY_WEB_ROOT ?? (existsSync(join(BUNDLED_WEB, "index.html")) ? BUNDLED_WEB : undefined);
const MAX_CHANNELS_PER_GATEWAY = 64;
const MAX_FRAME = 48 * 1024 * 1024;

const log = (...parts: unknown[]) => console.log(new Date().toISOString(), ...parts);
mkdirSync(HOME, { recursive: true, mode: 0o700 });

// ---- who owns which gateway id ----------------------------------------------------------------------------------

const ownersFile = join(HOME, "gateways.json");
const owners: Record<string, string> = existsSync(ownersFile) ? JSON.parse(readFileSync(ownersFile, "utf8")) : {};
const hashOf = (secret: string) => createHash("sha256").update(secret).digest("hex");

function claim(id: string, secret: string): boolean {
	const offered = Buffer.from(hashOf(secret), "hex");
	const known = owners[id];
	if (known) return timingSafeEqual(offered, Buffer.from(known, "hex"));
	owners[id] = offered.toString("hex");
	writeFileSync(ownersFile, JSON.stringify(owners, null, "\t"), { mode: 0o600 });
	return true;
}

// ---- forwarding -------------------------------------------------------------------------------------------------

interface GatewayLink {
	socket: WebSocket;
	channels: Map<number, WebSocket>;
	nextChannel: number;
}
const gateways = new Map<string, GatewayLink>();

function serveGateway(socket: WebSocket) {
	let id: string | undefined;
	const registerTimer = setTimeout(() => socket.close(4401, "register timeout"), 10_000);
	socket.on("message", (data) => {
		let frame: { t?: string; id?: string; secret?: string; ch?: number; d?: string };
		try {
			frame = JSON.parse(String(data));
		} catch {
			socket.close(4400, "bad frame");
			return;
		}
		if (!id) {
			clearTimeout(registerTimer);
			const valid =
				frame.t === "register" &&
				typeof frame.id === "string" &&
				/^[A-Za-z0-9_-]{8,64}$/.test(frame.id) &&
				typeof frame.secret === "string" &&
				frame.secret.length >= 16;
			if (!valid || !claim(frame.id!, frame.secret!)) {
				socket.send(JSON.stringify({ t: "error", message: "This gateway id is registered with another secret." }));
				socket.close(4403, "refused");
				return;
			}
			id = frame.id!;
			// A gateway that reconnects replaces its old link.
			gateways.get(id)?.socket.close(4409, "replaced");
			gateways.set(id, { socket, channels: new Map(), nextChannel: 1 });
			socket.send(JSON.stringify({ t: "registered" }));
			log(`gateway ${id} connected`);
			return;
		}
		const link = gateways.get(id);
		if (!link || link.socket !== socket || typeof frame.ch !== "number") return;
		const client = link.channels.get(frame.ch);
		if (!client) return;
		if (frame.t === "data" && typeof frame.d === "string") client.send(frame.d);
		else if (frame.t === "close") client.close(1000, "closed by gateway");
	});
	socket.on("close", () => {
		clearTimeout(registerTimer);
		if (!id) return;
		const link = gateways.get(id);
		if (link?.socket !== socket) return;
		gateways.delete(id);
		for (const client of link.channels.values()) client.close(1013, "gateway disconnected");
		log(`gateway ${id} disconnected`);
	});
}

function serveClient(socket: WebSocket, gatewayId: string) {
	const link = gateways.get(gatewayId);
	if (!link) {
		socket.close(4404, "That gateway is not connected to this relay.");
		return;
	}
	if (link.channels.size >= MAX_CHANNELS_PER_GATEWAY) {
		socket.close(4429, "Too many connections to that gateway.");
		return;
	}
	const channel = link.nextChannel++;
	link.channels.set(channel, socket);
	const toGateway = (frame: object) => {
		if (link.socket.readyState === link.socket.OPEN) link.socket.send(JSON.stringify({ ...frame, ch: channel }));
	};
	toGateway({ t: "open" });
	socket.on("message", (data) => toGateway({ t: "data", d: String(data) }));
	socket.on("close", () => {
		if (link.channels.delete(channel)) toGateway({ t: "close" });
	});
}

// ---- http -------------------------------------------------------------------------------------------------------

const MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json",
	".webmanifest": "application/manifest+json",
	".svg": "image/svg+xml",
	".png": "image/png",
	".woff2": "font/woff2",
	".wasm": "application/wasm",
};

const http = createServer((request, response) => {
	const path = new URL(request.url ?? "/", "http://relay").pathname;
	if (path === "/healthz") {
		response
			.writeHead(200, { "content-type": "application/json" })
			.end(JSON.stringify({ ok: true, relay: true, gateways: gateways.size }));
		return;
	}
	if (!WEB_ROOT) {
		response.writeHead(404).end("This relay does not serve the web client.");
		return;
	}
	const requested = normalize(join(WEB_ROOT, path));
	const file =
		requested.startsWith(WEB_ROOT) && existsSync(requested) && statSync(requested).isFile()
			? requested
			: join(WEB_ROOT, "index.html");
	response.writeHead(200, {
		"content-type": MIME[extname(file)] ?? "application/octet-stream",
		"cache-control": /\/assets\//.test(file) ? "public, max-age=31536000, immutable" : "no-store",
	});
	response.end(readFileSync(file));
});

const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME });
http.on("upgrade", (request, socket, head) => {
	const path = new URL(request.url ?? "/", "http://relay").pathname;
	const client = /^\/c\/([A-Za-z0-9_-]{8,64})$/.exec(path);
	if (path !== "/g" && !client) {
		socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
		socket.destroy();
		return;
	}
	wss.handleUpgrade(request, socket, head, (ws) => (client ? serveClient(ws, client[1]!) : serveGateway(ws)));
});

http.listen(PORT, HOST, () =>
	log(`argonium relay listening on ${HOST}:${PORT}${WEB_ROOT ? "  (serving the web client)" : ""}`),
);
for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => process.exit(0));
