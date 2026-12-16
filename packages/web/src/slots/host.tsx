import type { BuiltinIconName, Gui, GuiIconProps, GuiUi } from "@argonium/gui-sdk";
import type { SessionState } from "@argonium/shared";
import { Puzzle } from "lucide-react";
import * as React from "react";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { BUILTIN_ICONS } from "@/gui/adapters/icons";
import { createHostUi } from "@/gui/adapters/ui";
import { getLanguage } from "@/i18n";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { registerSlot, type SidePanelTabProps } from "./registry";

/**
 * Host API v1 handed to trusted extension modules (decisions D28 S6): `export default function activate(host)`.
 * Additive changes only; anything breaking bumps `version`. Everything is scoped to the extension's namespace.
 */

function DefaultIcon({ name, className }: GuiIconProps) {
	const Builtin = Object.hasOwn(BUILTIN_ICONS, name) ? BUILTIN_ICONS[name as BuiltinIconName] : Puzzle;
	return <Builtin className={cn("size-4 shrink-0", className)} />;
}

const ui = createHostUi(DefaultIcon);

type AppState = ReturnType<typeof useApp.getState>;

/** The session serving `namespace`: the one in view when it has the extension, else any loaded one. */
export function hostSessionId(
	s: Pick<AppState, "activeSessionId" | "sessionStates">,
	namespace: string,
): string | undefined {
	const active = s.activeSessionId;
	if (active && s.sessionStates[active]?.extensionClients?.[namespace]) return active;
	return Object.values(s.sessionStates).find((x) => x.extensionClients?.[namespace])?.sessionId;
}

interface TabEntry {
	id: string;
	title: string;
	component: React.ComponentType<SidePanelTabProps>;
	order?: number;
}
interface SectionEntry {
	id: string;
	title: string;
	description?: string;
	component: React.ComponentType;
	order?: number;
}

/** Props of composer entries: the session the composer belongs to. */
export interface ComposerSlotProps {
	sessionId: string;
}
interface ComposerEntry {
	id: string;
	component: React.ComponentType<ComposerSlotProps>;
	order?: number;
}

export interface ExtensionHost {
	version: 1;
	readonly gui?: Gui;
	namespace: string;
	React: typeof React;
	ui: typeof ui;
	registerSlot(slot: "sidePanel.tab", entry: TabEntry): () => void;
	registerSlot(slot: "settings.section", entry: SectionEntry): () => void;
	/** A button in the composer's left toolbar; shown only in sessions that loaded this extension. */
	registerSlot(slot: "composer.action", entry: ComposerEntry): () => void;
	/** A bar or card right above the composer; shown only in sessions that loaded this extension. */
	registerSlot(slot: "composer.status", entry: ComposerEntry): () => void;
	call<T = unknown>(method: string, params?: unknown): Promise<T>;
	useExtensionState<T = unknown>(): T | undefined;
	useExtensionEvent(name: string | undefined, listener: (data: unknown, name: string) => void): void;
	useHostContext(): { sessionId?: string; cwd?: string; language: string };
	notify(level: "info" | "success" | "warning" | "error", message: string): void;
}

const validId = /^[a-z0-9][a-z0-9._-]{0,63}$/i;

/** Shared presentation surface. Built-ins never receive the implicit v1 RPC helpers. */
export const presentation = Object.freeze({
	React,
	ui,
	notify(level: "info" | "success" | "warning" | "error", message: string) {
		toast[level](String(message));
	},
});

export function createExtensionHost(
	namespace: string,
	track: (dispose: () => void) => void,
	gui?: Gui,
	customUi?: GuiUi,
): ExtensionHost {
	const prefixed = (id: string) => {
		if (!validId.test(id)) throw new Error(`Invalid slot entry id: ${id}`);
		return `ext:${namespace}:${id}`;
	};
	/** Composer entries render only where the composer's session declared this extension's client. */
	const composerComponent = (Component: React.ComponentType<ComposerSlotProps>) =>
		function ExtensionComposerEntry({ session }: { session: SessionState }) {
			if (!session.extensionClients?.[namespace]) return null;
			return React.createElement(Component, { sessionId: session.sessionId });
		};
	const register = (slot: string, entry: TabEntry | SectionEntry | ComposerEntry) => {
		if (gui?.signal.aborted) throw new Error("Extension UI has been unloaded");
		let dispose: () => void;
		switch (slot) {
			case "sidePanel.tab":
				dispose = registerSlot("sidePanel.tab", {
					id: prefixed(entry.id),
					order: entry.order ?? 100,
					icon: Puzzle,
					title: () => (entry as TabEntry).title,
					component: (entry as TabEntry).component,
				});
				break;
			case "settings.section":
				dispose = registerSlot("settings.section", {
					id: prefixed(entry.id),
					order: entry.order ?? 1000,
					icon: Puzzle,
					title: () => (entry as SectionEntry).title,
					description: () => (entry as SectionEntry).description ?? "",
					component: (entry as SectionEntry).component,
				});
				break;
			case "composer.action":
			case "composer.status":
				dispose = registerSlot(slot, {
					id: prefixed(entry.id),
					order: entry.order ?? 100,
					component: composerComponent((entry as ComposerEntry).component),
				});
				break;
			default:
				throw new Error(`Unknown slot: ${slot}`);
		}
		track(dispose);
		return dispose;
	};
	return Object.freeze({
		version: 1 as const,
		namespace,
		...presentation,
		...(customUi ? { ui: customUi } : {}),
		gui,
		registerSlot: register as ExtensionHost["registerSlot"],
		async call<T>(method: string, params?: unknown) {
			const sessionId = hostSessionId(useApp.getState(), namespace);
			if (!sessionId) throw new Error("No session serves this extension");
			const { result } = await getClient().request("extensions.call", { sessionId, namespace, method, params });
			return result as T;
		},
		useExtensionState<T>() {
			return useApp((s) => {
				const id = hostSessionId(s, namespace);
				return id ? s.sessionStates[id]?.extensionStates?.[namespace] : undefined;
			}) as T | undefined;
		},
		useExtensionEvent(name: string | undefined, listener: (data: unknown, name: string) => void) {
			const sessionId = useApp((s) => hostSessionId(s, namespace));
			const latest = useRef(listener);
			latest.current = listener;
			useEffect(() => {
				if (!sessionId) return;
				return getClient().onSessionEvent(({ sessionId: id, event }) => {
					if (id !== sessionId || event.type !== "extension_event" || event.namespace !== namespace) return;
					if (name === undefined || event.name === name) latest.current(event.data, event.name);
				});
			}, [sessionId, name, namespace]);
		},
		useHostContext() {
			const sessionId = useApp((s) => hostSessionId(s, namespace));
			const cwd = useApp((s) => (sessionId ? s.sessionStates[sessionId]?.cwd : undefined));
			return { sessionId, cwd, language: getLanguage() };
		},
	});
}
