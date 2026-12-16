import type { Reminder } from "@argonium/gui-sdk";

/**
 * Overlays offered as reminder channels (D59). Registered by `gui.reminders.useChannel` while the overlay is
 * mounted; the notification service delivers to the one the user picked, besides or instead of system
 * notifications. The id is the overlay entry id, so it survives switching between window and desktop.
 */
export interface ReminderChannel {
	readonly id: string;
	readonly kind: "window" | "desktop";
	/** Localized display name, for the settings. */
	title(): string;
	show(reminder: Reminder): void;
	close(key: string): void;
}

const channels = new Map<string, ReminderChannel>();
const listeners = new Set<() => void>();
let snapshot: readonly ReminderChannel[] = [];

function changed() {
	snapshot = Object.freeze([...channels.values()]);
	for (const listener of listeners) listener();
}

/** A later registration of the same id replaces the earlier one; disposing a replaced one is a no-op. */
export function registerChannel(channel: ReminderChannel): () => void {
	channels.set(channel.id, channel);
	changed();
	return () => {
		if (channels.get(channel.id) !== channel) return;
		channels.delete(channel.id);
		changed();
	};
}

export function getChannel(id: string | null | undefined): ReminderChannel | undefined {
	return id ? channels.get(id) : undefined;
}

export function listChannels(): readonly ReminderChannel[] {
	return snapshot;
}

/**
 * Whether the user can see the channel right now, computed by the host, never reported by the plugin.
 * A desktop window is visible while mounted; a window overlay only while the main window is in front
 * (visible and focused): a visible window behind another app hides its overlay as well.
 */
export function channelVisible(channel: ReminderChannel): boolean {
	return (
		channel.kind === "desktop" ||
		(typeof document !== "undefined" && document.visibilityState === "visible" && document.hasFocus())
	);
}

/** Fires on register, unregister and main-window visibility or focus changes. */
export function onChannelsChanged(listener: () => void): () => void {
	listeners.add(listener);
	const changed = () => listener();
	if (typeof document !== "undefined") document.addEventListener("visibilitychange", changed);
	if (typeof window !== "undefined") window.addEventListener("blur", changed);
	return () => {
		listeners.delete(listener);
		if (typeof document !== "undefined") document.removeEventListener("visibilitychange", changed);
		if (typeof window !== "undefined") window.removeEventListener("blur", changed);
	};
}

/** For React: the registered channels, re-rendering on changes. */
export function subscribeChannels(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}
