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
import { userInfo } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { deviceKeyOf, pairingIdOf, pairingKeyOf } from "@argonium/shared";

/** The person every device paired before people existed belongs to, and the gateway's own token signs in as. */
export const OWNER_ID = "owner";

export interface User {
	id: string;
	name: string;
	createdAt: number;
	/** Project administrator. Only OWNER_ID may manage people and gateway-wide policy. */
	admin?: boolean;
	/** Exact roots for shared transcripts. Legacy project grants migrate to view-only. */
	askProjects?: string[];
	projects?: string[];
	/** The owner's name is still the guess made at first start: nobody has set the administrator up yet. */
	unnamed?: boolean;
}

export interface NewUser {
	askProjects?: string[];
	name: string;
	admin?: boolean;
	projects?: string[];
}

export type AccessChange = Omit<NewUser, "name">;
export function validAccess(change: AccessChange) {
	return (
		(change.admin === undefined || typeof change.admin === "boolean") &&
		[change.projects, change.askProjects].every(
			(paths) =>
				paths === undefined ||
				(Array.isArray(paths) &&
					paths.every((path) => typeof path === "string" && isAbsolute(path) && !path.includes("\0"))),
		)
	);
}

export function projectKey(path: string) {
	const key = resolve(path);
	return process.platform === "win32" ? key.toLowerCase() : key;
}

function assignAccess(user: User, change: AccessChange) {
	if (!validAccess(change)) throw new Error("Invalid project access");
	if (change.admin !== undefined && change.admin !== !!user.admin) {
		user.admin = change.admin;
		user.projects = [];
		user.askProjects = [];
	}
	const projects = [...new Set(change.projects ?? user.projects ?? [])];
	const allowed = new Set(projects.map(projectKey));
	user.projects = projects;
	// Older clients cannot express a question grant. Replacing their project list can only narrow access.
	const ask = change.askProjects ?? (change.projects ? [] : (user.askProjects ?? []));
	user.askProjects = [...new Set(ask.filter((p) => allowed.has(projectKey(p))))];
}

export class UserStore {
	private users: User[];
	private readonly file: string;
	private readonly listeners = new Set<() => void>();

	constructor(home: string) {
		this.file = join(home, "users.json");
		this.users = existsSync(this.file) ? (JSON.parse(readFileSync(this.file, "utf8")) as User[]) : [];
		if (!this.get(OWNER_ID))
			this.users.unshift({ id: OWNER_ID, name: ownerName(), createdAt: Date.now(), unnamed: true });
		this.get(OWNER_ID)!.admin = true;
	}

	private save() {
		writeFileSync(this.file, JSON.stringify(this.users, null, "\t"), { mode: 0o600 });
		for (const listener of this.listeners) listener();
	}

	list(): User[] {
		return this.users.map((user) => ({ ...user }));
	}

	get(id: string): User | undefined {
		return this.users.find((user) => user.id === id);
	}

	add({ name, ...access }: NewUser): User {
		const user: User = {
			id: randomBytes(5).toString("hex"),
			name: cleanName(name),
			createdAt: Date.now(),
		};
		assignAccess(user, access);
		this.users.push(user);
		this.save();
		return user;
	}

	rename(id: string, name: string): boolean {
		const user = this.get(id);
		if (!user) return false;
		user.name = cleanName(name);
		delete user.unnamed;
		this.save();
		return true;
	}

	/** Change what a person may do. The owner stays an administrator. */
	update(id: string, change: AccessChange): boolean {
		const user = this.get(id);
		if (!user || id === OWNER_ID) return false;
		assignAccess(user, change);
		this.save();
		return true;
	}

	remove(id: string): boolean {
		if (id === OWNER_ID || !this.get(id)) return false;
		this.users = this.users.filter((user) => user.id !== id);
		this.save();
		return true;
	}

	onChanged(listener: () => void) {
		this.listeners.add(listener);
	}
}

const cleanName = (name: string) => name.replace(/\s+/g, " ").trim().slice(0, 40) || "Someone";

function ownerName(): string {
	try {
		return cleanName(userInfo().username);
	} catch {
		return "Owner";
	}
}

export interface Device {
	id: string;
	name: string;
	/** Whose device this is. Absent on devices paired before people existed: the owner's. */
	userId?: string;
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
	private readonly pairings = new Map<
		string,
		{ name?: string; expiresAt: number; code: string; linkCode: string; userId?: string; newUser?: NewUser }
	>();
	private readonly revokedListeners = new Set<(deviceId: string) => void>();

	constructor(
		home: string,
		readonly users: UserStore = new UserStore(home),
	) {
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
		if (!device || !this.users.get(this.userOf(device))) return undefined;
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

	/** Whose a device is. */
	userOf(device: Device): string {
		return device.userId === undefined ? OWNER_ID : device.userId;
	}

	/**
	 * A pairing is for a person: `userId` adds a device to someone already here, `newUser` makes a new person when
	 * the code is redeemed (so a code nobody used leaves nobody behind). Neither: the owner.
	 */
	createPairing(
		name?: string,
		who: { userId?: string; newUser?: NewUser } = {},
	): { code: string; linkCode: string; expiresAt: number } {
		for (const [code, pairing] of this.pairings) if (pairing.expiresAt < Date.now()) this.pairings.delete(code);
		const code = Array.from({ length: 8 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
		const linkCode = randomBytes(24).toString("base64url");
		const pairing = {
			name,
			expiresAt: Date.now() + PAIRING_TTL_MS,
			code,
			linkCode,
			...(who.newUser ? { newUser: who.newUser } : who.userId ? { userId: who.userId } : {}),
		};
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
		if (pairing.userId !== undefined && !this.users.get(pairing.userId)) return undefined;
		const userId = pairing.newUser ? this.users.add(pairing.newUser).id : (pairing.userId ?? OWNER_ID);
		const id = randomBytes(6).toString("hex");
		const secret = randomBytes(32).toString("base64url");
		const device: Device = {
			id,
			name: (name || pairing.name || "Device").slice(0, 80),
			userId,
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

	/** Remove a person and every device of theirs. The owner stays. */
	removeUser(userId: string): boolean {
		if (userId === OWNER_ID || !this.users.get(userId)) return false;
		for (const device of this.devices.filter((candidate) => candidate.userId === userId)) this.revoke(device.id);
		return this.users.remove(userId);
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
