/**
 * Where the gateway is and how to authenticate.
 *
 * A link can carry the connection in its fragment, which never reaches a server:
 *   #token=...            the gateway's own token (the machine it runs on) or a device token
 *   #pair=CODE            a one-time pairing code; it is traded for this device's own token
 *   &backend=ws://host    when the gateway is not where this page came from
 *   &gateway=ID&relay=..  when the gateway is reached through a relay (the relay defaults to this page's origin);
 *                         the connection is then stored as `relay:wss://host/c/ID`
 * The values move into localStorage and leave the address bar. A device token can be revoked from the gateway, so
 * keeping it across browser restarts is fine, and a phone should not have to pair again every time.
 */

import { isRelayUrl, pairThroughRelay, relayUrlOf } from "@argonium/shared";

// Older dev servers used the installed gateway. Never reconnect with those credentials on a bare Vite URL.
const namespace = import.meta.env.DEV ? "argon.dev" : "argon";
const TOKEN_KEY = `${namespace}.token`;
const URL_KEY = `${namespace}.backendUrl`;

function sameOriginBackend(): string | undefined {
	if (import.meta.env.DEV || !/^https?:$/.test(window.location.protocol)) return undefined;
	return `${window.location.protocol === "https:" ? "wss" : "ws"}://${window.location.host}`;
}

/** The dev server and the desktop app talk to a gateway on this machine; a page the gateway serves talks to it. */
export const DEFAULT_BACKEND_URL =
	(import.meta.env.VITE_ARGON_BACKEND_URL as string | undefined) ??
	sameOriginBackend() ??
	(import.meta.env.DEV ? "ws://127.0.0.1:7980" : "ws://127.0.0.1:7979");

export interface ConnectionConfig {
	url: string;
	token: string;
}

export interface PendingPairing {
	url: string;
	code: string;
}

function takeFragment(): URLSearchParams {
	const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
	if (hash.has("token") || hash.has("pair"))
		history.replaceState(null, "", window.location.pathname + window.location.search);
	return hash;
}

let fragment: URLSearchParams | undefined;

export function readConnectionConfig(): ConnectionConfig | undefined {
	fragment ??= takeFragment();
	const hashToken = fragment.get("token");
	if (hashToken) {
		saveConnectionConfig({ token: hashToken, url: fragment.get("backend") ?? DEFAULT_BACKEND_URL });
		fragment.delete("token");
	}
	const token = localStorage.getItem(TOKEN_KEY);
	if (!token) return undefined;
	return { token, url: localStorage.getItem(URL_KEY) ?? DEFAULT_BACKEND_URL };
}

/** A pairing code that arrived in the link, once. */
export function takePendingPairing(): PendingPairing | undefined {
	fragment ??= takeFragment();
	const code = fragment.get("pair");
	if (!code) return undefined;
	fragment.delete("pair");
	const gateway = fragment.get("gateway");
	if (gateway) return { code, url: relayUrlOf(fragment.get("relay") ?? window.location.origin, gateway) };
	return { code, url: fragment.get("backend") ?? DEFAULT_BACKEND_URL };
}

/**
 * Every gateway this device has connected to, so switching between them needs no new pairing. A gateway is something
 * the user started on a machine; this client installs nothing there and only remembers how to reach it.
 */
const GATEWAYS_KEY = `${namespace}.gateways`;

export interface SavedGateway extends ConnectionConfig {
	/** What the gateway called itself the last time it was connected. */
	name?: string;
}

export function savedGateways(): SavedGateway[] {
	try {
		const list = JSON.parse(localStorage.getItem(GATEWAYS_KEY) ?? "[]");
		return Array.isArray(list)
			? list.filter((item) => typeof item?.url === "string" && typeof item?.token === "string")
			: [];
	} catch {
		return [];
	}
}

function writeGateways(list: SavedGateway[]): void {
	localStorage.setItem(GATEWAYS_KEY, JSON.stringify(list));
}

/** Remember a gateway without switching to it. */
export function rememberGateway(config: ConnectionConfig, name?: string): void {
	const list = savedGateways();
	const known = list.find((item) => item.url === config.url);
	const next = {
		url: config.url,
		token: config.token,
		...((name ?? known?.name) ? { name: name ?? known?.name } : {}),
	};
	writeGateways(known ? list.map((item) => (item === known ? next : item)) : [...list, next]);
}

export function activeGatewayUrl(): string | undefined {
	return localStorage.getItem(TOKEN_KEY) ? (localStorage.getItem(URL_KEY) ?? DEFAULT_BACKEND_URL) : undefined;
}

export function saveConnectionConfig(config: ConnectionConfig): void {
	localStorage.setItem(TOKEN_KEY, config.token);
	localStorage.setItem(URL_KEY, config.url);
	rememberGateway(config);
}

/** Forget the gateway in use: its token was refused. */
export function clearConnectionConfig(): void {
	const url = activeGatewayUrl();
	if (url) writeGateways(savedGateways().filter((item) => item.url !== url));
	localStorage.removeItem(TOKEN_KEY);
	localStorage.removeItem(URL_KEY);
}

/** Forget a gateway. The device stays paired on the gateway until it is revoked there. */
export function forgetGateway(url: string): void {
	writeGateways(savedGateways().filter((item) => item.url !== url));
	if (activeGatewayUrl() === url) {
		localStorage.removeItem(TOKEN_KEY);
		localStorage.removeItem(URL_KEY);
	}
}

export function isLoopbackGateway(url: string): boolean {
	return /^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:|\/|$)/.test(url);
}

/** Short form of a gateway's address for lists. */
export function gatewayHost(url: string): string {
	if (isRelayUrl(url)) return url.replace(/^relay:wss?:\/\//, "").replace(/\/c\/.*$/, "");
	return url.replace(/^wss?:\/\//, "").replace(/\/+$/, "");
}

/** Whether a gateway answers right now, and its name. Undefined when that cannot be asked (through a relay). */
export async function gatewayHealth(url: string): Promise<{ online: boolean; name?: string } | undefined> {
	if (isRelayUrl(url)) return undefined;
	try {
		const response = await fetch(`${url.replace(/^ws/, "http").replace(/\/+$/, "")}/healthz`, {
			signal: AbortSignal.timeout(3000),
		});
		const body = (await response.json().catch(() => ({}))) as { ok?: boolean; name?: string };
		return { online: response.ok && body.ok === true, ...(body.name ? { name: body.name } : {}) };
	} catch {
		return { online: false };
	}
}

/** Show another saved gateway: the whole page reloads onto it. */
export function switchGateway(gateway: ConnectionConfig): void {
	saveConnectionConfig(gateway);
	const desktop = (window as { argonDesktop?: { setGatewayMode?(mode: "local" | "remote"): void } }).argonDesktop;
	const local = isLoopbackGateway(gateway.url);
	desktop?.setGatewayMode?.(local ? "local" : "remote");
	// The desktop app starts its own gateway and loads the page onto it.
	if (!(local && desktop?.setGatewayMode)) window.location.reload();
}

/** Pairing codes are 8 characters from an alphabet without look-alikes; anything else typed there is a token. */
export function looksLikePairingCode(value: string): boolean {
	return /^[A-HJ-NP-Z2-9]{4}[\s-]?[A-HJ-NP-Z2-9]{4}$/i.test(value.trim());
}

function deviceName(): string {
	const agent = navigator.userAgent;
	const system = /iPhone/.test(agent)
		? "iPhone"
		: /iPad/.test(agent)
			? "iPad"
			: /Android/.test(agent)
				? "Android"
				: /Mac/.test(agent)
					? "Mac"
					: /Windows/.test(agent)
						? "Windows"
						: /Linux/.test(agent)
							? "Linux"
							: "Device";
	const shell = /Electron/.test(agent)
		? "desktop app"
		: /Edg\//.test(agent)
			? "Edge"
			: /Chrome\//.test(agent)
				? "Chrome"
				: /Firefox\//.test(agent)
					? "Firefox"
					: /Safari\//.test(agent)
						? "Safari"
						: "browser";
	return `${system} · ${shell}`;
}

/** Trade a pairing code for this device's token. */
export async function pairDevice(pairing: PendingPairing): Promise<ConnectionConfig> {
	if (isRelayUrl(pairing.url)) {
		// Inside an encrypted tunnel keyed by the link's code: the relay learns neither the code nor the token.
		const { token } = await pairThroughRelay(pairing.url, pairing.code, deviceName());
		return { url: pairing.url, token };
	}
	const endpoint = `${pairing.url.replace(/^ws/, "http").replace(/\/+$/, "")}/pair`;
	let response: Response;
	try {
		response = await fetch(endpoint, {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ code: pairing.code, name: deviceName() }),
		});
	} catch {
		throw new Error(`Could not reach the gateway at ${pairing.url}.`);
	}
	const body = (await response.json().catch(() => ({}))) as { token?: string; error?: string };
	if (!response.ok || !body.token) throw new Error(body.error ?? `Pairing failed (${response.status}).`);
	return { url: pairing.url, token: body.token };
}
