/**
 * The end-to-end encrypted tunnel a client and a gateway run through a relay, so the relay carries bytes it cannot
 * read or change. Used when neither side has a public address.
 *
 * Handshake (two plaintext JSON frames), then every frame is XChaCha20-Poly1305:
 *
 *   client  -> { v, kind: "device" | "pair", id, e }     e: ephemeral X25519 public key
 *   gateway -> { v, e }
 *   keys = HKDF-SHA256(ecdh(e, e) || psk, salt = SHA256(both frames), 64 bytes)   -> one key per direction
 *   gateway -> sealed "ready"                                                     -> proves it knows the psk
 *
 * The pre-shared key is what makes the two ends sure of each other (the relay could otherwise sit in the middle):
 *   kind "device": derived from the device's secret, which the gateway learned at pairing;
 *   kind "pair":   derived from a pairing link's code, which is long and random because it must resist guessing
 *                  offline (the short typed codes are only for direct connections).
 * The ephemeral exchange adds forward secrecy: a secret that leaks later does not open recorded traffic.
 *
 * Frames in one direction are numbered; the number is the nonce, so a dropped, repeated or reordered frame fails
 * to open. This is a small Noise-NNpsk-style construction written for the prototype. It has not been reviewed;
 * replace it with a vetted Noise implementation before trusting it with anything that matters.
 */

import { xchacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex, concatBytes, hexToBytes, utf8ToBytes } from "@noble/hashes/utils.js";

export const TUNNEL_VERSION = 1;

export interface TunnelHello {
	v: number;
	kind: "device" | "pair";
	/** Device id, or `pairingIdOf(code)`: tells the gateway which key to use, and nothing else. */
	id: string;
	e: string;
}

/** The key a device's secret stands for. The gateway stores this, never the secret. */
export const deviceKeyOf = (secret: string): string => bytesToHex(sha256(utf8ToBytes(`argonium-device:${secret}`)));
export const pairingKeyOf = (code: string): string => bytesToHex(sha256(utf8ToBytes(`argonium-pairing:${code}`)));
export const pairingIdOf = (code: string): string =>
	bytesToHex(sha256(utf8ToBytes(`argonium-pairing-id:${code}`))).slice(0, 16);

/** `dev_<id>.<secret>` -> its parts. */
export function parseDeviceToken(token: string): { id: string; secret: string } | undefined {
	const match = /^dev_([a-z0-9]+)\.([A-Za-z0-9_-]+)$/.exec(token);
	return match ? { id: match[1]!, secret: match[2]! } : undefined;
}

function toBase64(bytes: Uint8Array): string {
	let binary = "";
	for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
	return btoa(binary);
}

function fromBase64(text: string): Uint8Array {
	const binary = atob(text);
	const bytes = new Uint8Array(binary.length);
	for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
	return bytes;
}

function nonce(counter: number): Uint8Array {
	const bytes = new Uint8Array(24);
	new DataView(bytes.buffer).setBigUint64(16, BigInt(counter));
	return bytes;
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** One end's view of an established tunnel. */
export class TunnelCipher {
	private sent = 0;
	private received = 0;
	constructor(
		private readonly sendKey: Uint8Array,
		private readonly receiveKey: Uint8Array,
	) {}
	seal(text: string): string {
		return toBase64(xchacha20poly1305(this.sendKey, nonce(this.sent++)).encrypt(encoder.encode(text)));
	}
	/** Throws when the frame was not sealed by the other end, or is out of order. */
	open(frame: string): string {
		return decoder.decode(xchacha20poly1305(this.receiveKey, nonce(this.received++)).decrypt(fromBase64(frame)));
	}
}

function derive(
	shared: Uint8Array,
	pskHex: string,
	helloText: string,
	replyText: string,
	side: "client" | "gateway",
): TunnelCipher {
	const salt = sha256(utf8ToBytes(`${helloText}\n${replyText}`));
	const okm = hkdf(sha256, concatBytes(shared, hexToBytes(pskHex)), salt, utf8ToBytes("argonium-tunnel-v1"), 64);
	const clientToGateway = okm.slice(0, 32);
	const gatewayToClient = okm.slice(32);
	return side === "client"
		? new TunnelCipher(clientToGateway, gatewayToClient)
		: new TunnelCipher(gatewayToClient, clientToGateway);
}

/** Client side: make the first frame; `finish` turns the gateway's reply into the cipher. */
export function startTunnel(
	kind: TunnelHello["kind"],
	id: string,
	pskHex: string,
): { helloText: string; finish(replyText: string): TunnelCipher } {
	const secret = x25519.utils.randomSecretKey();
	const hello: TunnelHello = { v: TUNNEL_VERSION, kind, id, e: toBase64(x25519.getPublicKey(secret)) };
	const helloText = JSON.stringify(hello);
	return {
		helloText,
		finish(replyText) {
			const reply = JSON.parse(replyText) as { v?: number; e?: string; error?: string };
			if (reply.error || reply.v !== TUNNEL_VERSION || typeof reply.e !== "string")
				throw new Error(reply.error ?? "The gateway refused the tunnel.");
			return derive(x25519.getSharedSecret(secret, fromBase64(reply.e)), pskHex, helloText, replyText, "client");
		},
	};
}

/** Gateway side: answer a client's first frame. `pskFor` returns nothing for an unknown device or pairing. */
export function answerTunnel(
	helloText: string,
	pskFor: (hello: TunnelHello) => string | undefined,
): { hello: TunnelHello; replyText: string; cipher: TunnelCipher } | { error: string } {
	let hello: TunnelHello;
	try {
		hello = JSON.parse(helloText) as TunnelHello;
	} catch {
		return { error: "bad hello" };
	}
	if (
		hello.v !== TUNNEL_VERSION ||
		(hello.kind !== "device" && hello.kind !== "pair") ||
		typeof hello.id !== "string" ||
		typeof hello.e !== "string"
	) {
		return { error: "unsupported tunnel version" };
	}
	const psk = pskFor(hello);
	if (!psk) return { error: "unknown device" };
	const secret = x25519.utils.randomSecretKey();
	const replyText = JSON.stringify({ v: TUNNEL_VERSION, e: toBase64(x25519.getPublicKey(secret)) });
	try {
		return {
			hello,
			replyText,
			cipher: derive(x25519.getSharedSecret(secret, fromBase64(hello.e)), psk, helloText, replyText, "gateway"),
		};
	} catch {
		return { error: "bad key" };
	}
}

// ---- client side: a WebSocket look-alike over the tunnel -------------------------------------------------------

/** `relay:wss://host/c/<gatewayId>`: a gateway reached through a relay. */
export const isRelayUrl = (url: string) => url.startsWith("relay:");
export const relayUrlOf = (relay: string, gatewayId: string) =>
	`relay:${relay.replace(/^http/, "ws").replace(/\/+$/, "")}/c/${gatewayId}`;

type SocketLike = Pick<WebSocket, "send" | "close" | "readyState"> & {
	onopen: ((event: unknown) => void) | null;
	onmessage: ((event: { data: unknown }) => void) | null;
	onclose: ((event: { code: number; reason: string }) => void) | null;
	onerror: ((event: unknown) => void) | null;
};

/**
 * A WebSocket implementation for `WebSocketAgentClient` that speaks through a relay: it opens only once the tunnel
 * is established, and from then on `send` / `onmessage` carry plaintext while the wire carries sealed frames.
 */
export function relaySocket(
	kind: TunnelHello["kind"],
	id: string,
	pskHex: string,
	Underlying: typeof WebSocket = globalThis.WebSocket,
): typeof WebSocket {
	class RelaySocket {
		static readonly CONNECTING = 0;
		static readonly OPEN = 1;
		static readonly CLOSING = 2;
		static readonly CLOSED = 3;
		readyState = 0;
		onopen: SocketLike["onopen"] = null;
		onmessage: SocketLike["onmessage"] = null;
		onclose: SocketLike["onclose"] = null;
		onerror: SocketLike["onerror"] = null;
		private readonly raw: SocketLike;
		private cipher: TunnelCipher | undefined;

		constructor(url: string) {
			const raw = new Underlying(url.replace(/^relay:/, "")) as unknown as SocketLike;
			this.raw = raw;
			const tunnel = startTunnel(kind, id, pskHex);
			let step: "reply" | "ready" | "open" = "reply";
			const fail = (reason: string) => {
				if (this.readyState === 3) return;
				this.readyState = 3;
				try {
					raw.close();
				} catch {
					// already closed
				}
				this.onclose?.({ code: 4401, reason });
			};
			raw.onopen = () => raw.send(tunnel.helloText);
			raw.onmessage = (event) => {
				const data = typeof event.data === "string" ? event.data : String(event.data);
				try {
					if (step === "reply") {
						this.cipher = tunnel.finish(data);
						step = "ready";
					} else if (step === "ready") {
						// Only a gateway holding the same key can have sealed this.
						if (this.cipher!.open(data) !== "ready") throw new Error("bad confirmation");
						step = "open";
						this.readyState = 1;
						this.onopen?.({});
					} else {
						this.onmessage?.({ data: this.cipher!.open(data) });
					}
				} catch (error) {
					fail(
						step === "open"
							? "The tunnel was tampered with."
							: error instanceof Error
								? error.message
								: "The tunnel could not be established.",
					);
				}
			};
			raw.onclose = (event) => {
				if (this.readyState === 3) return;
				this.readyState = 3;
				this.onclose?.({ code: event.code, reason: event.reason });
			};
			raw.onerror = (event) => this.onerror?.(event);
		}

		send(data: string) {
			if (this.readyState !== 1 || !this.cipher) throw new Error("The tunnel is not open.");
			this.raw.send(this.cipher.seal(data));
		}

		close(code?: number, reason?: string) {
			if (this.readyState === 3) return;
			this.readyState = 2;
			this.raw.close(code, reason);
		}
	}
	return RelaySocket as unknown as typeof WebSocket;
}

/** The socket implementation for a stored connection: plain for a direct URL, tunnelled for a relay URL. */
export function socketFor(
	url: string,
	token: string,
	Underlying: typeof WebSocket = globalThis.WebSocket,
): typeof WebSocket {
	if (!isRelayUrl(url)) return Underlying;
	const device = parseDeviceToken(token);
	if (!device) throw new Error("A relay connection needs a paired device.");
	return relaySocket("device", device.id, deviceKeyOf(device.secret), Underlying);
}

/** Trade a pairing link's code for a device token, through a relay. The relay sees neither. */
export function pairThroughRelay(
	url: string,
	code: string,
	name: string,
	Underlying: typeof WebSocket = globalThis.WebSocket,
): Promise<{ token: string; deviceId: string }> {
	const Socket = relaySocket("pair", pairingIdOf(code), pairingKeyOf(code), Underlying);
	return new Promise((resolve, reject) => {
		const socket = new Socket(url) as unknown as SocketLike;
		let settled = false;
		const timer = setTimeout(() => socket.close(), 20_000);
		socket.onopen = () => socket.send(JSON.stringify({ pair: { code, name } }));
		socket.onmessage = (event) => {
			settled = true;
			clearTimeout(timer);
			const reply = JSON.parse(String(event.data)) as { token?: string; deviceId?: string; error?: string };
			socket.close();
			if (reply.token && reply.deviceId) resolve({ token: reply.token, deviceId: reply.deviceId });
			else reject(new Error(reply.error ?? "Pairing failed."));
		};
		socket.onclose = (event) => {
			clearTimeout(timer);
			if (!settled)
				reject(new Error(event.reason || "Could not reach the gateway through the relay. Is the link still valid?"));
		};
	});
}
