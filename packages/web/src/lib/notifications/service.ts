import {
	type AgentClient,
	type ConnectionState,
	type DesktopNotificationTarget,
	isNotificationContent,
	isNotificationKey,
	type SessionSummary,
	type SystemNotificationEvent,
} from "@argonium/shared";
import { channelVisible, getChannel, onChannelsChanged, type ReminderChannel } from "./channels";
import { platform } from "./platform";
import { type Category, presentation, shouldShow } from "./policy";
import { useNotificationPreferences } from "./preferences";

type Connected = Extract<ConnectionState, { status: "connected" }>;
interface Host {
	sessions: SessionSummary[];
	activeSessionId?: string;
	openSession(summary: SessionSummary): Promise<void>;
}
interface Slot {
	id?: string;
	channel?: ReminderChannel;
	fallback: boolean;
	content: ReturnType<typeof presentation>;
	target?: DesktopNotificationTarget;
	sessionId?: string;
	category: Category;
}

/** Only resolve against a fresh listing from this connection. Never open a path from IPC. */
export function resolveTarget(target: DesktopNotificationTarget, sessions: SessionSummary[]) {
	const match = sessions.find((s) => s.sessionId === target.sessionId);
	if (match && (!target.sessionPath || match.sessionPath === target.sessionPath)) return match;
	return target.sessionPath ? sessions.find((s) => s.sessionPath === target.sessionPath) : undefined;
}

/** A single connected epoch. No replay or synthesis of events from session state. */
export function notificationService(
	client: AgentClient,
	connection: Connected,
	get: () => Host,
	unavailable: () => void,
) {
	const environmentId = connection.environment.id;
	const { instanceId } = connection;
	let disposed = false;
	const seen = new Set<string>();
	const slots = new Map<string, Slot>();
	const foreground = () => document.visibilityState === "visible" && document.hasFocus();
	const view = () => ({ foreground: foreground(), activeSessionId: get().activeSessionId });
	function closeBubble(key: string, slot: Slot) {
		const channel = slot.channel;
		slot.channel = undefined;
		try {
			channel?.close(key);
		} catch {
			/* A plugin cannot prevent cleanup. */
		}
	}
	function closeSystem(slot: Slot) {
		if (slot.id) void platform.close(slot.id);
		slot.id = undefined;
	}
	function close(key: string) {
		const slot = slots.get(key);
		if (!slot) return;
		slots.delete(key);
		closeSystem(slot);
		closeBubble(key, slot);
	}
	function prune(key: string, slot: Slot) {
		if (!slot.channel && !slot.id && slots.get(key) === slot) slots.delete(key);
	}
	function showSystem(key: string, slot: Slot) {
		if (!globalThis.crypto?.randomUUID) return;
		// Mark delivery before awaiting the platform so repeated visibility events cannot duplicate it.
		slot.fallback = false;
		const id = crypto.randomUUID();
		slot.id = id;
		void platform
			.show({ id, target: slot.target, ...slot.content }, JSON.stringify([environmentId, key]))
			.then((ok) => {
				if (slots.get(key)?.id !== id) {
					if (ok) void platform.close(id);
				} else if (!ok) {
					slot.id = undefined;
					prune(key, slot);
				}
			});
	}
	const offChannels = onChannelsChanged(() => {
		const prefs = useNotificationPreferences.getState();
		for (const [key, slot] of slots) {
			const channel = slot.channel;
			if (!channel) continue;
			if (getChannel(channel.id) !== channel) slot.channel = undefined;
			else if (channelVisible(channel)) continue;
			if (slot.fallback && shouldShow(prefs, slot.category, slot.sessionId, view())) showSystem(key, slot);
			prune(key, slot);
		}
	});
	function viewed() {
		if (!foreground()) return;
		for (const [key, { sessionId }] of slots) if (!sessionId || sessionId === get().activeSessionId) close(key);
	}
	async function navigate(id: string, target?: DesktopNotificationTarget) {
		if (disposed) return;
		for (const [key, slot] of slots) if (id === slot.id) close(key);
		if (!target) return;
		if (
			!connection.capabilities.includes("system.notifications") ||
			target.environmentId !== environmentId ||
			target.instanceId !== instanceId
		)
			return unavailable();
		try {
			const { sessions } = await client.request("sessions.list", { includeEmptyId: target.sessionId });
			if (disposed) return;
			const summary = resolveTarget(target, sessions);
			if (!summary) return unavailable();
			await get().openSession(summary);
		} catch {
			if (!disposed) unavailable();
		}
	}
	const offClick = platform.onClick((id, target) => void navigate(id, target));
	const offPreferences = useNotificationPreferences.subscribe((prefs, old) => {
		const rank = { hidden: 0, name: 1, full: 2 };
		for (const [key, slot] of slots) {
			if (rank[prefs.preview] < rank[old.preview] || !prefs[slot.category]) {
				close(key);
				continue;
			}
			if (prefs.channel !== old.channel || prefs.channelMode !== old.channelMode) closeBubble(key, slot);
			if (
				(prefs.enabled !== old.enabled || prefs.timing !== old.timing) &&
				!shouldShow(prefs, slot.category, slot.sessionId, view())
			)
				closeSystem(slot);
			prune(key, slot);
		}
	});
	window.addEventListener("focus", viewed);
	document.addEventListener("visibilitychange", viewed);

	function receive({ eventId, notice }: SystemNotificationEvent) {
		if (disposed || !connection.capabilities.includes("system.notifications") || seen.has(eventId)) return;
		seen.add(eventId);
		if (seen.size > 1024) seen.delete(seen.values().next().value!);
		const session = notice.kind === "extension" && notice.scope === "global" ? undefined : notice;
		const sessionId = session?.sessionId;
		let key: string;
		let category: Category;
		switch (notice.kind) {
			case "work_started":
			case "work_ended":
				key = JSON.stringify(["work", sessionId]);
				close(key);
				if (notice.kind === "work_started" || notice.result === "stopped") return;
				category = notice.result;
				break;
			case "input_requested":
			case "input_resolved":
				key = JSON.stringify(["input", sessionId, notice.interactionId]);
				if (notice.kind === "input_resolved") return close(key);
				if (slots.has(key)) return;
				category = "input";
				break;
			case "extension":
				if (!isNotificationKey(notice.namespace) || !isNotificationKey(notice.id)) return;
				key = JSON.stringify(["extension", notice.scope, sessionId, notice.namespace, notice.id]);
				if (notice.op === "close") return close(key);
				if (!isNotificationContent(notice.content)) return;
				close(key);
				category = "extension";
				break;
			default:
				return;
		}
		const prefs = useNotificationPreferences.getState();
		if (!prefs[category]) return;
		const current = view();
		const channel = getChannel(prefs.channel);
		const bubble = channel && !(current.foreground && sessionId === current.activeSessionId) && channelVisible(channel);
		const system = shouldShow(prefs, category, sessionId, current);
		if (!bubble && !system) return;
		const name = get().sessions.find((s) => s.sessionId === sessionId)?.name;
		const content = presentation(notice, category, prefs, name);
		const target = session
			? { environmentId, instanceId, sessionId: session.sessionId, sessionPath: session.sessionPath }
			: undefined;
		const slot: Slot = { category, sessionId, content, target, fallback: prefs.channelMode === "first" };
		if (slots.size >= 64) close(slots.keys().next().value!);
		slots.set(key, slot);
		if (bubble) {
			slot.channel = channel;
			try {
				channel.show({
					key,
					sessionId,
					kind: category,
					title: content.title,
					body: content.body,
					source: notice.kind === "extension" && prefs.preview !== "hidden" ? notice.namespace : undefined,
				});
			} catch {
				slot.channel = undefined;
			}
		}
		if (slots.get(key) !== slot) return;
		if (system && !slot.id && !(slot.channel && slot.fallback)) showSystem(key, slot);
		prune(key, slot);
	}
	return {
		receive,
		viewed,
		dispose() {
			if (disposed) return;
			disposed = true;
			offClick();
			offPreferences();
			offChannels();
			window.removeEventListener("focus", viewed);
			document.removeEventListener("visibilitychange", viewed);
			for (const key of slots.keys()) close(key);
		},
	};
}
