import type { ExtensionPort, GlobalScope, Scope, SessionRef, SessionScope } from "@argonium/gui-sdk";
import { type AgentClient, AgentClientError, type ExtensionClientInfo } from "@argonium/shared";
import { useEffect, useMemo, useRef } from "react";
import { useGlobalExtensionUi } from "@/slots/global-ui";
import { isOwnerAvailable, type SlotOwner, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { type Activation, GuiError } from "../runtime/lifecycle";

/** One fixed target for reads, events and writes. Only a global binding may omit sessionId. */
export type Target = { kind: "global" } | { kind: "session"; owner: SessionRef; display: SessionRef };

function assertJson(value: unknown, parents = new Set<object>()) {
	if (value === null || typeof value === "string" || typeof value === "boolean" || Number.isFinite(value)) return;
	if (typeof value !== "object" || parents.has(value)) throw new GuiError("invalid");
	const proto = Object.getPrototypeOf(value);
	if (!Array.isArray(value) && proto !== null && proto !== Object.prototype) throw new GuiError("invalid");
	parents.add(value);
	for (const child of Array.isArray(value) ? value : Object.values(value)) assertJson(child, parents);
	parents.delete(value);
}

export function asGuiError(error: unknown) {
	if (error instanceof GuiError) return error;
	if (error instanceof AgentClientError) {
		if (error.code === "timeout" || error.code === "disconnected") return new GuiError("unknown_outcome");
		if (error.code === "unauthorized") return new GuiError("forbidden");
		if (error.code === "not_found") return new GuiError("unavailable");
	}
	return new GuiError("failed", error instanceof Error ? error.message : String(error));
}

function extensionPort(
	client: AgentClient,
	namespace: string,
	sessionId: string | undefined,
	signal: AbortSignal,
	check: () => void,
): ExtensionPort {
	// Do not hand the module references into the reducer or global store.
	const useSnapshot =
		sessionId === undefined
			? () => useGlobalExtensionUi((s) => (Object.hasOwn(s.states, namespace) ? s.states[namespace] : undefined))
			: () =>
					useApp((s) => {
						const states = s.sessionStates[sessionId]?.extensionStates;
						return states && Object.hasOwn(states, namespace) ? states[namespace] : undefined;
					});
	const port: ExtensionPort = {
		useState() {
			const value = useSnapshot();
			return useMemo(() => structuredClone(value), [value]);
		},
		useEvent(name, listener) {
			const latest = useRef(listener);
			latest.current = listener;
			useEffect(() => {
				if (signal.aborted) return;
				const receive = (event: { namespace: string; name: string; data?: unknown }) => {
					if (signal.aborted || event.namespace !== namespace || (name !== undefined && name !== event.name)) return;
					try {
						latest.current(structuredClone(event.data), event.name);
					} catch {
						console.warn("[GUI] event listener failed", namespace);
					}
				};
				const stop =
					sessionId === undefined
						? client.onGlobalEvent((event) => {
								if (event.type === "global_extension_event") receive(event);
							})
						: client.onSessionEvent((envelope) => {
								if (envelope.sessionId === sessionId && envelope.event.type === "extension_event")
									receive(envelope.event);
							});
				signal.addEventListener("abort", stop, { once: true });
				return () => {
					signal.removeEventListener("abort", stop);
					if (!signal.aborted) stop();
				};
			}, [name, client, sessionId, signal, namespace]);
		},
		async call(method, params) {
			if (typeof method !== "string" || !method) throw new GuiError("invalid");
			if (params !== undefined) assertJson(params);
			check();
			if (!client.hasCapability("ui.extensions")) throw new GuiError("unavailable");
			try {
				const response = await client.request("extensions.call", {
					...(sessionId === undefined ? {} : { sessionId }),
					namespace,
					method,
					...(params === undefined ? {} : { params }),
				});
				check();
				return response.result;
			} catch (error) {
				throw asGuiError(error);
			}
		},
	};
	return Object.freeze(port);
}

/** A plugin instance only recognises its own live handles, never a caller-supplied session id. */
export class Bindings {
	private readonly checks = new WeakMap<Scope, (access?: "read" | "write") => void>();
	private static sequence = 0;
	private readonly instanceId?: string;
	constructor(
		readonly instance: Activation,
		readonly client: AgentClient,
		readonly namespace?: string,
	) {
		if (client.connection.status === "connected") this.instanceId = client.connection.instanceId;
	}

	ownerId(scope: SessionScope) {
		if (scope.kind !== "session" || !this.checks.has(scope)) throw new GuiError("forbidden");
		return scope.owner.id;
	}

	requireWritable(scope: SessionScope) {
		const id = this.ownerId(scope);
		this.checks.get(scope)!();
		return id;
	}

	requireGlobal(scope: GlobalScope) {
		const check = this.checks.get(scope);
		if (scope.kind !== "global" || !check) throw new GuiError("forbidden");
		check();
	}

	/** Validate that a session or global scope is still live (allows read-only sessions). */
	requireAlive(scope: Scope) {
		const check = this.checks.get(scope);
		if (!check) throw new GuiError("forbidden");
		check("read");
	}

	bind(target: Target, policy: SlotOwner, declaration?: ExtensionClientInfo) {
		const { client, namespace, instance } = this;
		const controller = new AbortController();
		const signal = AbortSignal.any([instance.signal, controller.signal]);
		const sessionId = target.kind === "session" ? target.owner.id : undefined;
		const check = (access: "read" | "write" = "write") => {
			if (signal.aborted) throw new GuiError("stale");
			const connection = client.connection;
			if (connection.status !== "connected") throw new GuiError("offline");
			if (connection.instanceId !== this.instanceId) throw new GuiError("stale");
			const app = useApp.getState();
			if (app.connection !== connection) throw new GuiError("stale");
			const session = sessionId === undefined ? undefined : app.sessionStates[sessionId];
			if (sessionId !== undefined) {
				if (!session || app.unloadedSessions[sessionId]) throw new GuiError("stale");
				if (access === "write" && session.readOnly) throw new GuiError("forbidden");
				if (app.syncingSessions[sessionId]) throw new GuiError("syncing");
			}
			const globalClients = useGlobalExtensionUi.getState().clients;
			if (
				policy.client &&
				(session ? session.extensionClients : globalClients)?.[policy.client.namespace] !== declaration
			)
				throw new GuiError("stale");
			if (
				!isOwnerAvailable(policy, {
					session,
					capabilities: connection.capabilities,
					globalExtensions: useSlots.getState().globalExtensions,
					globalClients,
				})
			)
				throw new GuiError("unavailable");
		};
		const shared = {
			key: `${instance.id}:${++Bindings.sequence}`,
			signal,
			extension: namespace ? extensionPort(client, namespace, sessionId, signal, check) : undefined,
		};
		const scope: Scope =
			target.kind === "global"
				? Object.freeze<GlobalScope>({ ...shared, kind: "global" })
				: Object.freeze<SessionScope>({
						...shared,
						kind: "session",
						owner: Object.freeze(target.owner),
						display: Object.freeze(target.display),
						useOwnerStatus: () => useApp((s) => s.sessionStates[target.owner.id]?.status ?? "idle"),
					});
		this.checks.set(scope, check);
		return { scope, dispose: () => controller.abort() };
	}
}
