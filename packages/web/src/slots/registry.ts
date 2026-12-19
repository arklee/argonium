import type { PetSkinInfo } from "@argonium/gui-sdk";
import type { Capability, ExtensionClientInfo, ExtensionInfo, SessionState } from "@argonium/shared";
import type { TFunction } from "i18next";
import type { ComponentType } from "react";
import { create } from "zustand";
import type { WorkspaceCommands } from "@/gui/adapters/workspace-command";

/**
 * GUI slots (decisions D28). Every place an extension may add UI is a named slot; built-in features register
 * into the same slots. An entry belongs to an extension or a backend capability and is shown only while that
 * owner is available, so disabling an extension takes its menus with it.
 */

/** What decides whether an entry is shown; every field given must hold. No owner: always shown. */
export interface SlotOwner {
	/** Optional extra availability check for bundled adapters. */
	when?(context: SlotContext): boolean;
	/** Extension id as in ExtensionInfo.id, e.g. "builtin:subagent". */
	extension?: string;
	/** Backend capability the entry needs. */
	capability?: Capability;
	/** D57: scoped entries never fall back to a different session or the global host. */
	target?: "session" | "global";
	capabilities?: readonly string[];
	client?: { namespace: string; moduleHash: string };
}

/** Text resolved at render time so it follows the UI language. */
export type SlotLabel = (t: TFunction) => string;

/** Icon component rendered in slot triggers and settings lists. */
export type SlotIcon = ComponentType<{ className?: string }>;

/** Props of a side panel tab: the active session's project. */
export interface SidePanelTabProps {
	cwd: string;
}

/** Transitional Web-only adapter for tabs that can also occupy the main pane (D57 UI2). */
export interface MainPaneProps {
	session: SessionState;
	back(): void;
	restore(): void;
}

/** The slot table. Each value is what one entry of that slot carries besides the common fields. */
export interface SlotMap {
	/** Web-only, bound to the displayed session even in a read-only detail. */
	"header.action": {
		position: "status" | "controls";
		component: ComponentType<{ sessionId: string }>;
	};
	/** A tab of the right side panel (D26). */
	"sidePanel.tab": {
		icon: SlotIcon;
		title: SlotLabel;
		component: ComponentType<SidePanelTabProps>;
		preload?(): void;
		/** Preserve local state while inactive, with effects disconnected. */
		keepAlive?: boolean;
		main?: {
			scope: "session" | "workspace";
			component: ComponentType<MainPaneProps>;
			canExpand?(cwd: string): boolean;
		};
		/** Internal only: providers are revoked with this tab registration. */
		commands?: WorkspaceCommands;
		/** Small indicator after the title (counts, progress). */
		badge?: ComponentType;
	};
	/** A page of the settings dialog. */
	"settings.section": {
		icon: SlotIcon;
		title: SlotLabel;
		description: SlotLabel;
		component: ComponentType;
	};
	/** Status pill rendered in the row above the composer input box. */
	"composer.pill": {
		component: ComponentType<{ session: SessionState }>;
	};
	/** Status bar or card rendered directly above the composer input box. */
	"composer.status": {
		component: ComponentType<{ session: SessionState }>;
	};
	/** Action button rendered in the composer's left toolbar. */
	"composer.action": {
		component: ComponentType<{ session: SessionState }>;
	};
	/** A row of the composer's "+" menu; rendered inside the open menu. */
	"composer.menu": {
		component: ComponentType<{ session: SessionState }>;
	};
	/** A floating overlay inside the main window (D59). */
	"overlay.window": {
		icon: SlotIcon;
		title: SlotLabel;
		size: { width: number; height: number };
		/** Hook: false keeps the overlay closed. */
		useEnabled?: () => boolean;
		component: ComponentType;
	};
	/** A pet look (D59), validated by the host: images are data URLs. */
	"pet.skin": {
		title: SlotLabel;
		size: { width: number; height: number };
		states: PetSkinInfo["states"];
	};
	/** A native floating window (D59); only registered where the desktop bridge offers overlays. */
	"overlay.desktop": SlotMap["overlay.window"] & { clickThrough: boolean; windowFallback?: boolean };
}

export type SlotName = keyof SlotMap;

/** One registered entry. `order` sorts within the slot (lower first, ties by registration). */
export type SlotEntry<K extends SlotName> = SlotMap[K] & {
	id: string;
	owner?: SlotOwner;
	order?: number;
	discovery?: number;
};

interface Registry {
	entries: { [K in SlotName]: SlotEntry<K>[] };
	/** Global extension policy (extensions.list), used where no session is in view. Undefined: not known. */
	globalExtensions?: ExtensionInfo[];
}

export const useSlots = create<Registry>(() => ({
	entries: {
		"header.action": [],
		"sidePanel.tab": [],
		"settings.section": [],
		"composer.pill": [],
		"composer.status": [],
		"composer.action": [],
		"composer.menu": [],
		"overlay.window": [],
		"pet.skin": [],
		"overlay.desktop": [],
	},
}));

export type Registration = { [K in SlotName]: { slot: K; entry: SlotEntry<K> } }[SlotName];

/** Publish one activation atomically. Keep the v1 rule that the newest entry of the same id replaces the old one. */
export function publishSlots(items: readonly Registration[]): void {
	if (!items.length) return;
	useSlots.setState((s) => {
		let entries = s.entries;
		for (const { slot, entry } of items) {
			const list = entries[slot].filter((x) => x.id !== entry.id);
			entries = { ...entries, [slot]: [...list, entry] };
		}
		return { entries };
	});
}

export function removeSlot({ slot, entry }: Registration): void {
	useSlots.setState((s) => ({
		entries: { ...s.entries, [slot]: s.entries[slot].filter((x) => x !== entry) },
	}));
}

export function registerSlot<K extends SlotName>(slot: K, entry: SlotEntry<K>): () => void {
	const item = { slot, entry } as Registration;
	publishSlots([item]);
	return () => removeSlot(item);
}

export function setGlobalExtensions(items: ExtensionInfo[] | undefined): void {
	useSlots.setState({ globalExtensions: items });
}

/** What availability is judged against. */
export interface SlotContext {
	capabilities: readonly string[];
	/** The session in view, if any. */
	session?: Pick<SessionState, "loadedExtensions" | "extensionClients" | "builtinSubagentTools" | "yieldedBuiltins">;
	globalClients?: Record<string, ExtensionClientInfo>;
	globalExtensions?: readonly ExtensionInfo[];
}

/**
 * Whether an owner is available. An extension counts as loaded when the session in view says so; without a
 * session (or from a backend that does not report it) the global policy decides; with neither, it is shown, so
 * older backends keep every menu they had.
 */
export function isOwnerAvailable(owner: SlotOwner | undefined, ctx: SlotContext): boolean {
	if (!owner) return true;
	if (owner.capability && !ctx.capabilities.includes(owner.capability)) return false;
	if (owner.capabilities?.some((c) => !ctx.capabilities.includes(c))) return false;
	if (owner.target === "session" && !ctx.session) return false;
	if (owner.client) {
		const clients = owner.target === "global" ? ctx.globalClients : ctx.session?.extensionClients;
		if (clients?.[owner.client.namespace]?.moduleHash !== owner.client.moduleHash) return false;
	}
	if (owner.when && !owner.when(ctx)) return false;
	if (!owner.extension) return true;
	const id = owner.extension.toLowerCase();
	if (owner.target !== "global" && ctx.session?.yieldedBuiltins?.some((x) => x.toLowerCase() === id)) return false;
	const loaded = owner.target === "global" ? undefined : ctx.session?.loadedExtensions;
	if (loaded) return loaded.some((x) => x.toLowerCase() === id);
	const global = ctx.globalExtensions?.find((x) => x.id.toLowerCase() === id);
	return global ? global.enabled : true;
}

/** Sorted entries of a slot, unfiltered. */
export function sortedEntries<K extends SlotName>(list: readonly SlotEntry<K>[]): SlotEntry<K>[] {
	return list
		.map((entry, index) => ({ entry, index }))
		.sort(
			(a, b) =>
				(a.entry.order ?? 0) - (b.entry.order ?? 0) ||
				(a.entry.discovery ?? 0) - (b.entry.discovery ?? 0) ||
				a.index - b.index,
		)
		.map(({ entry }) => entry);
}
