/**
 * Paired devices. Every client other than the gateway's own machine gets a token of its own, so one lost phone can
 * be revoked without touching the others.
 *
 * A device token is `dev_<id>.<secret>`. The gateway keeps only `sha256(secret)`: that is what a direct connection's
 * token is checked against, and it doubles as the pre-shared key of the device's end-to-end encrypted relay tunnel
 * (relay.ts), where the secret itself still has to be presented inside the tunnel.
 */

import { randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deviceKeyOf, pairingIdOf, pairingKeyOf } from "@argonium/shared";

export interface Device {
	id: string;
	name: string;
	/** hex sha256 of the device secret */
	key: string;
	createdAt: number;
	lastSeenAt?: number;
}

const PAIRING_TTL_MS = 10 * 60 * 1000;
/** No 0/O/1/I/L: the code is read off one screen and typed on another. */
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export class DeviceStore {
	private devices: Device[];
	private readonly file: string;
	/**
	 * One pairing has two codes: a short one to type, good only for a direct connection, and a long random one for
	 * links, which is also strong enough to key a relay tunnel. Redeeming either spends both.
	 */
	private readonly pairings = new Map<string, { name?: string; expiresAt: number; code: string; linkCode: string }>();
	private readonly revokedListeners = new Set<(deviceId: string) => void>();

	constructor(home: string) {
		this.file = join(home, "devices.json");
		this.devices = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as Device[]) : [];
	}

	private save() {
		writeFileSync(this.file, JSON.stringify(this.devices, null, "\t"), { mode: 0o600 });
	}

	list(): Device[] {
		return this.devices.map((device) => ({ ...device }));
	}

	get(id: string): Device | undefined {
		return this.devices.find((device) => device.id === id);
	}

	/** The device a `dev_<id>.<secret>` token belongs to, compared in constant time. */
	verify(token: string): Device | undefined {
		const match = /^dev_([a-z0-9]+)\.([A-Za-z0-9_-]+)$/.exec(token);
		if (!match) return undefined;
		const device = this.get(match[1]!);
		if (!device) return undefined;
		const offered = Buffer.from(deviceKeyOf(match[2]!), "hex");
		const stored = Buffer.from(device.key, "hex");
		return offered.length === stored.length && timingSafeEqual(offered, stored) ? device : undefined;
	}

	touch(id: string) {
		const device = this.get(id);
		if (!device) return;
		// Once a minute is enough to show "last seen"; do not rewrite the file on every reconnect.
		if (device.lastSeenAt && Date.now() - device.lastSeenAt < 60_000) return;
		device.lastSeenAt = Date.now();
		this.save();
	}

	createPairing(name?: string): { code: string; linkCode: string; expiresAt: number } {
		for (const [code, pairing] of this.pairings) if (pairing.expiresAt < Date.now()) this.pairings.delete(code);
		const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
		const linkCode = randomBytes(24).toString("base64url");
		const pairing = { name, expiresAt: Date.now() + PAIRING_TTL_MS, code, linkCode };
		this.pairings.set(code, pairing);
		this.pairings.set(linkCode, pairing);
		return { code, linkCode, expiresAt: pairing.expiresAt };
	}

	/** The tunnel key of a live pairing link, looked up by the id a device derived from its code. */
	pairingKey(pairingId: string): string | undefined {
		for (const pairing of this.pairings.values()) {
			if (pairing.expiresAt >= Date.now() && pairingIdOf(pairing.linkCode) === pairingId)
				return pairingKeyOf(pairing.linkCode);
		}
		return undefined;
	}

	/** Trade a pairing code for a new device. A code works once. */
	redeem(code: string, name?: string): { device: Device; token: string } | undefined {
		const pairing =
			this.pairings.get(code.trim()) ??
			this.pairings.get(
				code
					.trim()
					.toUpperCase()
					.replace(/[^A-Z0-9]/g, ""),
			);
		if (!pairing || pairing.expiresAt < Date.now()) return undefined;
		this.pairings.delete(pairing.code);
		this.pairings.delete(pairing.linkCode);
		const id = randomBytes(6).toString("hex");
		const secret = randomBytes(32).toString("base64url");
		const device: Device = {
			id,
			name: (name || pairing.name || "Device").slice(0, 80),
			key: deviceKeyOf(secret),
			createdAt: Date.now(),
		};
		this.devices.push(device);
		this.save();
		return { device, token: `dev_${id}.${secret}` };
	}

	revoke(id: string): boolean {
		const before = this.devices.length;
		this.devices = this.devices.filter((device) => device.id !== id);
		if (this.devices.length === before) return false;
		this.save();
		for (const listener of this.revokedListeners) listener(id);
		return true;
	}

	onRevoked(listener: (deviceId: string) => void) {
		this.revokedListeners.add(listener);
	}
}

/** Failed attempts per remote address; too many and the address is refused for the rest of the window. */
export class AttemptLimiter {
	private readonly failures = new Map<string, { count: number; resetAt: number }>();
	constructor(
		private readonly max = 10,
		private readonly windowMs = 10 * 60 * 1000,
	) {}
	blocked(address: string): boolean {
		const entry = this.failures.get(address);
		if (!entry) return false;
		if (entry.resetAt < Date.now()) {
			this.failures.delete(address);
			return false;
		}
		return entry.count >= this.max;
	}
	fail(address: string) {
		const entry = this.failures.get(address);
		if (!entry || entry.resetAt < Date.now())
			this.failures.set(address, { count: 1, resetAt: Date.now() + this.windowMs });
		else entry.count += 1;
	}
}
