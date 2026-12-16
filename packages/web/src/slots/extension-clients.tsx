import type { AgentClient, ExtensionClientContribution, ExtensionClientInfo } from "@argonium/shared";
import { Puzzle } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { toast } from "sonner";
import { builtinDefinitions, externalDefinition } from "@/gui/definitions";
import { GuiError, GuiRuntime } from "@/gui/runtime/lifecycle";
import { t } from "@/i18n";
import { getClient, useApp } from "@/stores/app";
import { ExtensionFrame } from "./ExtensionFrame";
import { useGlobalExtensionUi, watchGlobalUi } from "./global-ui";
import { registerSlot, type SidePanelTabProps } from "./registry";
import { useExtensionUiTrusted } from "./trust";

/**
 * Slot entries declared by extension clients (decisions D28 S5). The session in view lists its clients in
 * `extensionClients`; each contribution becomes a slot entry rendering the client in an ExtensionFrame. They come
 * and go with the session's extensions, so they need no owner. Text is the extension's own (not translated).
 */

/** Keys are prefixed so an extension cannot replace a built-in entry. */
const entryId = (namespace: string, id: string) => `ext:${namespace}:${id}`;

function register(
	sessionId: string | undefined,
	namespace: string,
	client: ExtensionClientInfo,
	item: ExtensionClientContribution,
	index: number,
): () => void {
	if (!client.hash) return () => {};
	const common = { sessionId, namespace, hash: client.hash, slot: item.slot, id: item.id };
	if (item.slot === "sidePanel.tab") {
		// biome-ignore lint/correctness/noComponentHookFactories: Built once per registration, not per render.
		const Tab = ({ cwd }: SidePanelTabProps) => <ExtensionFrame {...common} cwd={cwd} />;
		return registerSlot("sidePanel.tab", {
			id: entryId(namespace, item.id),
			order: 100 + index,
			icon: Puzzle,
			title: () => item.title,
			component: Tab,
		});
	}
	// biome-ignore lint/correctness/noComponentHookFactories: Built once per registration, not per render.
	const Section = () => (
		<ExtensionFrame
			{...common}
			cwd={sessionId ? useApp.getState().sessionStates[sessionId]?.cwd : undefined}
			autoHeight
		/>
	);
	return registerSlot("settings.section", {
		id: entryId(namespace, item.id),
		order: 1000 + index,
		icon: Puzzle,
		title: () => item.title,
		description: () => item.description ?? "",
		component: Section,
	});
}

interface Host {
	sessionId?: string;
	namespace: string;
	client: ExtensionClientInfo;
}

/**
 * Which session hosts each extension client. Side panel tabs belong to the session in view. Settings pages are
 * global, so any loaded session that has the client can host them (the one in view first); only with no loaded
 * session at all do they disappear. Returned as JSON so the selector is stable across unrelated state changes.
 */
function selectHosts(s: ReturnType<typeof useApp.getState>): string {
	const active = s.activeSessionId;
	const sessions = Object.values(s.sessionStates).sort(
		(a, b) => Number(b.sessionId === active) - Number(a.sessionId === active),
	);
	const tabs: Host[] = [];
	const settings = new Map<string, Host>();
	const conflicts = new Set<string>();
	for (const session of sessions) {
		if (s.unloadedSessions[session.sessionId]) continue;
		for (const [namespace, client] of Object.entries(session.extensionClients ?? {})) {
			const host = { sessionId: session.sessionId, namespace, client };
			if (session.sessionId === active) tabs.push(host);
			if (!settings.has(namespace)) settings.set(namespace, host);
			else if (settings.get(namespace)?.client.moduleHash !== client.moduleHash) conflicts.add(namespace);
		}
	}
	return JSON.stringify({ tabs, settings: [...settings.values()], conflicts: [...conflicts] });
}

/** One runtime per window. Retain active modules across transient drops, but never across clients or backend restarts. */
export function useExtensionClientSlots(): void {
	const connection = useApp((s) => s.connection);
	const enabled = connection?.status === "connected" && connection.capabilities.includes("ui.extensions.client");
	const globalEnabled = connection?.status === "connected" && connection.capabilities.includes("ui.extensions.global");
	const trusted = useExtensionUiTrusted();
	const sessionHosts = useApp(selectHosts);
	const globalClients = useGlobalExtensionUi((s) => s.clients);
	const ready = useGlobalExtensionUi((s) => !globalEnabled || s.connection === connection);
	useLayoutEffect(() => {
		if (globalEnabled && connection?.status === "connected") return watchGlobalUi(getClient());
	}, [globalEnabled, connection]);

	const hosts = useMemo(() => {
		const parsed = JSON.parse(sessionHosts) as { tabs: Host[]; settings: Host[]; conflicts: string[] };
		const settings = new Map<string, Host>();
		const conflicts = new Set(parsed.conflicts);
		if (globalEnabled && ready)
			for (const [namespace, client] of Object.entries(globalClients)) settings.set(namespace, { namespace, client });
		for (const host of parsed.settings) {
			const other = settings.get(host.namespace);
			if (!other) settings.set(host.namespace, host);
			else if (other.client.moduleHash !== host.client.moduleHash) conflicts.add(host.namespace);
		}
		return JSON.stringify({ tabs: parsed.tabs, settings: [...settings.values()], conflicts: [...conflicts] });
	}, [sessionHosts, globalClients, globalEnabled, ready]);
	const epoch = useRef<{ client: AgentClient; instanceId?: string; runtime: GuiRuntime }>(undefined);
	useLayoutEffect(
		() => () => {
			epoch.current?.runtime.dispose();
			epoch.current = undefined;
		},
		[],
	);
	useLayoutEffect(() => {
		if (!connection || connection.status === "failed") {
			epoch.current?.runtime.dispose();
			epoch.current = undefined;
			return;
		}
		if (connection.status !== "connected") {
			epoch.current?.runtime.suspend(trusted);
			return;
		}
		const client = getClient();
		if (epoch.current?.client !== client || epoch.current.instanceId !== connection.instanceId) {
			epoch.current?.runtime.dispose();
			const runtime = new GuiRuntime((id, error) => {
				const code = error instanceof GuiError ? error.code : "failed";
				console.warn("[GUI] activation failed", id, code);
				const namespace = id.replace(/^(builtin|ext):/, "");
				toast.error(t("extensionFrame.activateFailed", { namespace, error: code }));
			});
			epoch.current = { client, instanceId: connection.instanceId, runtime };
		}
		const { runtime } = epoch.current;
		const wanted = builtinDefinitions(client);
		if (enabled && trusted && ready) {
			const { settings, conflicts } = JSON.parse(hosts) as { settings: Host[]; conflicts: string[] };
			for (const ns of conflicts) console.warn("[GUI] conflicting client revisions", ns);
			for (const host of settings)
				if (host.client.moduleHash) wanted.push(externalDefinition(client, host, host.client.moduleHash));
		}
		runtime.sync(wanted, enabled && trusted && !ready);
	}, [connection, enabled, hosts, trusted, ready]);

	// Declared contributions run in iframes, except for namespaces whose trusted module is active instead.
	useEffect(() => {
		if (!enabled || !ready) return;
		const { tabs, settings } = JSON.parse(hosts) as { tabs: Host[]; settings: Host[] };
		const modules = new Set(settings.filter((host) => trusted && host.client.moduleHash).map((host) => host.namespace));
		const disposers: (() => void)[] = [];
		let index = 0;
		const add = (host: Host, slot: ExtensionClientContribution["slot"]) => {
			if (modules.has(host.namespace) || (trusted && host.client.moduleHash)) return;
			for (const item of host.client.contributes)
				if (item.slot === slot) disposers.push(register(host.sessionId, host.namespace, host.client, item, index++));
		};
		for (const host of tabs) add(host, "sidePanel.tab");
		for (const host of settings) add(host, "settings.section");
		return () => {
			for (const dispose of disposers) dispose();
		};
	}, [enabled, trusted, hosts, ready]);
}
