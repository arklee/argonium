/**
 * The gateway's link to a relay (see packages/relay): it dials out and stays connected, and every device that
 * arrives there gets an end-to-end encrypted tunnel (shared/tunnel.ts) with the ordinary protocol inside.
 * The relay is not trusted: an unknown device or a frame that does not open ends the channel.
 */

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { answerTunnel, type TunnelCipher } from "@argonium/shared";
import WebSocket from "ws";
import { type GatewayConfig, log } from "./config.ts";
import type { DeviceStore } from "./devices.ts";
import type { GatewayServer, Transport } from "./server.ts";

interface Channel {
	cipher?: TunnelCipher;
	kind?: "device" | "pair";
	onMessage?: (text: string) => void;
	onClose?: () => void;
}

export function connectRelay(
	config: GatewayConfig,
	devices: DeviceStore,
	server: GatewayServer,
): { close(): void; connected(): boolean } {
	const relay = config.relay!;
	// What proves to the relay that this gateway owns its id. Unrelated to any device key.
	const secretFile = join(config.home, "relay-secret");
	if (!existsSync(secretFile)) writeFileSync(secretFile, randomBytes(32).toString("base64url"), { mode: 0o600 });
	const secret = readFileSync(secretFile, "utf8").trim();

	let socket: WebSocket | undefined;
	let closed = false;
	let registered = false;
	let attempt = 0;
	let retryTimer: ReturnType<typeof setTimeout> | undefined;

	function dial() {
		if (closed) return;
		const ws = new WebSocket(`${relay.url}/g`, { maxPayload: 48 * 1024 * 1024 });
		socket = ws;
		const channels = new Map<number, Channel>();
		const send = (frame: object) => {
			if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame));
		};
		const end = (ch: number) => {
			const channel = channels.get(ch);
			if (!channel) return;
			channels.delete(ch);
			send({ t: "close", ch });
			channel.onClose?.();
		};

		ws.on("open", () => send({ t: "register", id: relay.gatewayId, secret }));
		ws.on("message", (data) => {
			const frame = JSON.parse(String(data)) as { t: string; ch?: number; d?: string; message?: string };
			if (frame.t === "registered") {
				registered = true;
				attempt = 0;
				log(`relay connected: ${relay.url} as ${relay.gatewayId}`);
				return;
			}
			if (frame.t === "error") {
				log(`relay refused this gateway: ${frame.message}`);
				return;
			}
			const ch = frame.ch;
			if (typeof ch !== "number") return;
			if (frame.t === "open") {
				channels.set(ch, {});
				return;
			}
			const channel = channels.get(ch);
			if (!channel) return;
			if (frame.t === "close") {
				channels.delete(ch);
				channel.onClose?.();
				return;
			}
			if (frame.t !== "data" || typeof frame.d !== "string") return;

			if (!channel.cipher) {
				// First frame on a channel: the tunnel handshake.
				const answer = answerTunnel(frame.d, (hello) =>
					hello.kind === "device" ? devices.get(hello.id)?.key : devices.pairingKey(hello.id),
				);
				if ("error" in answer) {
					send({ t: "data", ch, d: JSON.stringify({ error: answer.error }) });
					end(ch);
					return;
				}
				channel.cipher = answer.cipher;
				channel.kind = answer.hello.kind;
				const cipher = answer.cipher;
				send({ t: "data", ch, d: answer.replyText });
				send({ t: "data", ch, d: cipher.seal("ready") });
				if (answer.hello.kind === "device") {
					const transport: Transport = {
						send: (text) => send({ t: "data", ch, d: cipher.seal(text) }),
						close: () => end(ch),
						onMessage: (listener) => {
							channel.onMessage = listener;
						},
						onClose: (listener) => {
							channel.onClose = listener;
						},
						remote: `relay:${answer.hello.id}`,
						via: "relay",
					};
					server.accept(transport);
				}
				return;
			}

			let text: string;
			try {
				text = channel.cipher.open(frame.d);
			} catch {
				// Not sealed with this tunnel's key: wrong secret on the other end, or the relay meddling.
				end(ch);
				return;
			}
			if (channel.kind === "pair") {
				let reply: object = { error: "That pairing link is wrong or has expired." };
				try {
					const { pair } = JSON.parse(text) as { pair?: { code?: string; name?: string } };
					const paired = pair?.code ? devices.redeem(pair.code, pair.name) : undefined;
					if (paired) {
						log(`paired device ${paired.device.id} (${paired.device.name}) through the relay`);
						reply = { token: paired.token, deviceId: paired.device.id };
					}
				} catch {
					// keep the refusal
				}
				send({ t: "data", ch, d: channel.cipher.seal(JSON.stringify(reply)) });
				// The device closes once it has the answer; do not let a silent one linger.
				setTimeout(() => end(ch), 5000).unref();
				return;
			}
			channel.onMessage?.(text);
		});
		ws.on("close", () => {
			registered = false;
			for (const channel of channels.values()) channel.onClose?.();
			channels.clear();
			if (closed) return;
			attempt += 1;
			retryTimer = setTimeout(dial, Math.min(30_000, 500 * 2 ** Math.min(attempt, 6)));
		});
		ws.on("error", (error) => {
			if (attempt === 0 || attempt % 10 === 0) log(`relay ${relay.url}: ${error.message}`);
		});
	}
	dial();

	return {
		connected: () => registered,
		close() {
			closed = true;
			clearTimeout(retryTimer);
			socket?.close();
		},
	};
}
