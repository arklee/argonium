import { t } from "@/i18n";
import { latestNewSessionDraft } from "@/lib/drafts";
import { FOLDERLESS, targetOf } from "@/lib/folderless";
import { useSidePanel } from "@/stores/side-panel";
import { canWorkIn, useUsers } from "@/stores/users";
/**
 * App store. Holds UI-facing state only; session state comes from the shared SessionMirror,
 * which owns ordering, gap detection and resync. Nothing here does IO except through AgentClient.
 */

import {
	type AgentClient,
	AgentClientError,
	type ConnectionState,
	type ContextBreakdownSnapshot,
	type EnvironmentInfo,
	type ImageData,
	type InteractionResponse,
	type Methods,
	type ModelInfo,
	type ModelRef,
	type OnboardingState,
	type PermissionMode,
	type ProjectPrefs,
	type ProjectTrustDecision,
	SessionMirror,
	type SessionState,
	type SessionSummary,
	type SessionTreeSnapshot,
	sessionUserCount,
	sessionWorker,
	socketFor,
	type ThinkingLevel,
	WebSocketAgentClient,
} from "@argonium/shared";
import { toast } from "sonner";
import { create } from "zustand";
import { type ConnectionConfig, clearConnectionConfig } from "@/lib/connection";
import { notificationService } from "@/lib/notifications/service";
import { sessionListRefresh } from "@/lib/session-list-refresh";
import { SessionRetention } from "@/lib/session-retention";
import { canMention, routeMention } from "@/lib/subagent-mentions";
import { canSaveMax } from "@/lib/thinking-options";
import { clearTranscriptCache } from "@/lib/transcript/cache";
import {
	clearUnseenSession,
	type UnseenSessions,
	updateUnseenFromState,
	updateUnseenFromSummaries,
} from "@/lib/unseen-sessions";
import { useDesktop } from "@/stores/desktop";
import { orderedProjects } from "@/stores/project-layout";
import { useSettings } from "@/stores/settings";

interface AppState {
	addProjectOpen: boolean;
	setAddProjectOpen(open: boolean): void;
	/** Pick and add a project folder: native OS dialog on local desktop, else the in-app folder browser. */
	promptAddProject(): Promise<void>;
	/** Add a project folder (backend path) and start a session in it. */
	addProject(cwd: string): Promise<void>;
	/**
	 * New session in `target` (a project's cwd, or FOLDERLESS from lib/folderless.ts), else the current project or
	 * "No folder"; with neither available, asks for a project.
	 */
	newSession(target?: string): Promise<void>;
	memberView: boolean;
	connection: ConnectionState | undefined;
	environment: EnvironmentInfo | undefined;
	gatewayUrl?: string;
	sessions: SessionSummary[];
	sessionStates: Record<string, SessionState>;
	activeSessionId: string | undefined;
	voiceSessionId?: string;
	voiceCapability?: "audio.live" | "audio.transcribe";
	/** Append on the origin's next mount; never replace a draft or share a blank folder's key. */
	dictationDrafts: Record<string, { text: string; cwd: string; environmentId: string }>;
	projects: ProjectPrefs[];
	search: string;
	unloadedSessions: Record<string, true>;
	/** Sessions catching up after a reconnect; writes wait until they are current (SessionMirror.isSyncing). */
	syncingSessions: Record<string, true>;
	/** Background sessions that finished or failed and have not been viewed yet. */
	unseenSessions: UnseenSessions;
	/** Archiving shows a toast with an undo action. */
	setArchived(summary: SessionSummary, archived: boolean): Promise<void>;
	setPinned(summary: SessionSummary, pinned: boolean): Promise<void>;
	composerDrafts: Record<string, string>;
	refreshProjects(): Promise<void>;
	updateProject(prefs: ProjectPrefs): Promise<void>;
	duplicateSession(summary: SessionSummary): Promise<void>;
	deleteSession(summary: SessionSummary, deleteFolder?: boolean): Promise<void>;
	/** Take a project off the sidebar; its sessions stay, and adding the folder again brings it back. */
	removeProject(cwd: string): Promise<void>;
	/** Delete every saved session of a project (archived and pinned ones too), then take it off the sidebar. */
	deleteProjectSessions(cwd: string): Promise<void>;
	forkMessage(sessionId: string, itemId: string): Promise<void>;
	switchBranch(sessionId: string, itemId: string, direction: -1 | 1): Promise<void>;
	getSessionTree(sessionId: string): Promise<SessionTreeSnapshot | undefined>;
	getContextBreakdown(sessionId: string): Promise<ContextBreakdownSnapshot | undefined>;
	navigateSessionTree(
		sessionId: string,
		params: { targetId: string; toLatestLeaf?: boolean },
	): Promise<{ cancelled: boolean; editorText?: string } | undefined>;
	setTreeEntryLabel(sessionId: string, entryId: string, label?: string): Promise<boolean>;
	models: ModelInfo[];
	/** Backend onboarding progress (D35); undefined until loaded or on backends without "onboarding". */
	onboarding?: { state: OnboardingState; currentVersion: number };
	openingSession: boolean;

	connect(config: ConnectionConfig): void;
	reconnectNow(): void;
	disconnect(): void;
	refreshSessions(): Promise<void>;
	refreshModels(): Promise<void>;
	refreshOnboarding(): Promise<void>;
	updateOnboarding(params: Methods["onboarding.update"]["params"]): Promise<void>;
	hasCapability(capability: string): boolean;
	openSession(summary: SessionSummary): Promise<void>;
	/** `target`: a project's cwd, or FOLDERLESS for a new folderless session. */
	createSession(target: string): Promise<void>;
	clearActiveSession(): void;
	compact(customInstructions?: string): Promise<void>;
	/** Clears the queue and returns the removed messages, oldest first. */
	clearQueue(): Promise<string[]>;
	sendPending(sessionId: string, submissionId: string, runId: string | null): Promise<void>;
	editMessage(itemId: string, text: string): Promise<void>;
	/** Resume the last turn after a failed or stopped model request, keeping its tool calls (`sessions.continue`). */
	continueTurn(): Promise<void>;
	renameSession(name: string, summary?: SessionSummary): Promise<void>;
	sendPrompt(
		text: string,
		streamingBehavior?: "steer" | "followUp",
		images?: ImageData[],
		targetSessionId?: string,
	): Promise<void>;
	/**
	 * A new turn's prompt on its way to the backend, shown at once instead of after the round trip. It is
	 * shown only while the session still has `userCount` user messages: the real one replaces it.
	 */
	sendingPrompt: { sessionId: string; text: string; userCount: number } | undefined;
	abort(sessionId?: string): Promise<void>;
	respond(interactionId: string, response: InteractionResponse, sessionId?: string): Promise<void>;
	setModel(model: ModelRef, sessionOnly?: boolean): Promise<void>;
	setThinkingLevel(level: ThinkingLevel): Promise<void>;
	setPermissionMode(mode: PermissionMode): Promise<void>;
	setSkillEnabled(path: string, enabled: boolean): Promise<void>;
	reloadSessionResources(): Promise<void>;
	setProjectTrust(cwd: string, decision: ProjectTrustDecision): Promise<void>;
}

let client: AgentClient | undefined;
let mirror: SessionMirror | undefined;
// A later explicit navigation always wins, even A → B → A on the same connection.
let navigationEpoch = 0;
let listRefresh: ReturnType<typeof sessionListRefresh> | undefined;
let retention: SessionRetention | undefined;
let disposers: Array<() => void> = [];

export function getClient(): AgentClient {
	if (!client) throw new Error(t("notifications.notConnected"));
	return client;
}

/** A page belongs to its mirror, not to whichever session happens to be active on arrival. */
export async function loadHistory(id: string, all = false) {
	const source = mirror;
	if (!source) return false;
	do {
		if (!(await source.loadEarlier(id)) || mirror !== source) return false;
	} while (all && source.get(id)?.history && useApp.getState().activeSessionId === id);
	return true;
}

/** Reserve the already attached session synchronously, within the microphone click gesture. */
export function reserveVoiceSession(
	sessionId: string,
	controller: AbortController,
	capability: "audio.live" | "audio.transcribe" = "audio.live",
) {
	const { connection, activeSessionId, voiceSessionId, sessionStates, unloadedSessions, syncingSessions, environment } =
		useApp.getState();
	const origin = sessionStates[sessionId];
	if (
		!retention ||
		voiceSessionId ||
		activeSessionId !== sessionId ||
		connection?.status !== "connected" ||
		!connection.capabilities.includes(capability) ||
		environment?.id !== connection.environment.id ||
		connection.workers?.some(
			(worker) => !worker.ready && (worker.slot === 0 || worker.slot === sessionWorker(sessionId)),
		) ||
		(capability === "audio.transcribe" && syncingSessions[sessionId]) ||
		!origin ||
		origin.readOnly ||
		unloadedSessions[sessionId] ||
		controller.signal.aborted
	)
		return false;
	const { cwd, permissionMode } = origin;
	const currentUser = () => useUsers.getState().users.find((user) => user.current);
	const me = currentUser();
	if (!canWorkIn(me, useUsers.getState().loaded, cwd)) return false;

	const release = retention.hold(sessionId);
	const offApp = useApp.subscribe((s, prev) => {
		const state = s.sessionStates[sessionId];
		// Another window can delete a saved session without detaching this mirror.
		// Blank sessions can be absent from the list until their first reply.
		const removed =
			s.sessions !== prev.sessions &&
			prev.sessions.some((item) => item.sessionId === sessionId && item.messageCount > 0) &&
			!s.sessions.some((item) => item.sessionId === sessionId);
		if (
			s.connection !== connection ||
			s.environment?.id !== environment.id ||
			(capability === "audio.transcribe" && s.syncingSessions[sessionId]) ||
			removed ||
			!state ||
			state.cwd !== cwd ||
			state.permissionMode !== permissionMode ||
			state.readOnly ||
			s.unloadedSessions[sessionId]
		)
			controller.abort();
	});
	const offWorker = client?.onGlobalEvent((event) => {
		if (
			event.type === "worker_changed" &&
			!event.worker.ready &&
			(event.worker.slot === 0 || event.worker.slot === sessionWorker(sessionId))
		)
			controller.abort();
	});
	const offUsers = useUsers.subscribe(({ loaded }) => {
		const user = currentUser();
		if (user?.id !== me?.id || user?.role !== me?.role || user?.admin !== me?.admin || !canWorkIn(user, loaded, cwd))
			controller.abort();
	});
	controller.signal.addEventListener(
		"abort",
		() => {
			offApp();
			offUsers();
			offWorker?.();
			release();
			useApp.setState({ voiceSessionId: undefined, voiceCapability: undefined });
		},
		{ once: true },
	);
	useApp.setState({ voiceSessionId: sessionId, voiceCapability: capability });
	return !controller.signal.aborted;
}

/** No attach or snapshot reload: even a new, unlisted voice session is still held. */
export function returnToVoiceSession(id: string | undefined = useApp.getState().voiceSessionId): void {
	const { voiceSessionId, dictationDrafts, sessionStates, environment, sessions, openSession } = useApp.getState();
	if (!id || (id !== voiceSessionId && dictationDrafts[id]?.environmentId !== environment?.id)) return;
	if (!sessionStates[id]) {
		// A completed background draft can outlive the mirror's retention hold.
		const summary = sessions.find((item) => item.sessionId === id);
		if (summary) void openSession(summary);
		return;
	}
	navigationEpoch++;
	useApp.setState({ activeSessionId: id, openingSession: false });
	const path = sessionStates[id].sessionPath;
	if (environment && path) localStorage.setItem(LAST_SESSION_KEY(environment.id), path);
}

/** A secondary transcript never changes focus. Only a mounted view holds a cache reference. */
export async function openReadOnlyView(path: string, expectedId?: string) {
	const m = mirror;
	const cache = retention;
	if (!m || !cache || client?.connection.status !== "connected") throw new Error(t("notifications.notConnected"));
	const existing = Object.values(useApp.getState().sessionStates).find(
		(state) =>
			state.sessionPath === path && (!expectedId || expectedId === state.sessionId) && !m.isUnloaded(state.sessionId),
	);
	const state = existing ?? (await m.open(path));
	if (m !== mirror || !state.readOnly || state.sessionPath !== path || (expectedId && state.sessionId !== expectedId))
		throw new Error(t("gui.errors.unavailable"));
	cache.touch(state.sessionId);
	return { id: state.sessionId, release: cache.hold(state.sessionId) };
}

/**
 * Attach a listed session without making it active, so an overlay can read its pending interactions
 * (D59). The mirror stays the only owner of the state; the hold keeps it attached until released.
 */
export async function holdSessionView(sessionId: string): Promise<() => void> {
	const m = mirror;
	const cache = retention;
	if (!m || !cache || client?.connection.status !== "connected") throw new Error(t("notifications.notConnected"));
	const summary = useApp.getState().sessions.find((s) => s.sessionId === sessionId);
	if (!summary) throw new Error(t("gui.errors.unavailable"));
	const release = cache.hold(sessionId);
	try {
		const live = useApp.getState().sessionStates[sessionId];
		if (!live || m.isUnloaded(sessionId)) await m.attach(sessionId, summary.sessionPath);
		if (m !== mirror) throw new Error(t("gui.errors.unavailable"));
		cache.touch(sessionId);
		return release;
	} catch (error) {
		release();
		throw error;
	}
}

const LAST_SESSION_KEY = (envId: string) => `argon.lastSession.${envId}`;

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export async function activeLoadedSessionId(rethrow = false): Promise<string | undefined> {
	const id = useApp.getState().activeSessionId;
	const m = mirror;
	if (!id || !m) return undefined;
	if (!m.isUnloaded(id)) return id;
	try {
		const state = await m.reopen(id);
		if (m !== mirror || useApp.getState().activeSessionId !== id) return undefined;
		return state.sessionId;
	} catch (error) {
		if (rethrow) throw error;
		toast.error(t("notifications.openSession", { error: errorMessage(error) }));
		return undefined;
	}
}

async function loadedId(summary: SessionSummary) {
	if (summary.loaded || !summary.sessionPath) return summary.sessionId;
	if (!mirror) throw new Error(t("notifications.notConnected"));
	return (await mirror.open(summary.sessionPath)).sessionId;
}

async function activatePath(path: string, draft?: string, fromSessionId?: string) {
	const m = mirror;
	if (!m) throw new Error(t("notifications.notConnected"));
	const epoch = ++navigationEpoch;
	useApp.setState({ openingSession: false });
	const state = await m.open(path);
	if (
		epoch !== navigationEpoch ||
		m !== mirror ||
		(fromSessionId && useApp.getState().activeSessionId !== fromSessionId)
	)
		return;
	useApp.setState((s) => ({
		activeSessionId: state.sessionId,
		composerDrafts: draft === undefined ? s.composerDrafts : { ...s.composerDrafts, [state.sessionId]: draft },
	}));
	const env = useApp.getState().environment;
	if (env) localStorage.setItem(LAST_SESSION_KEY(env.id), path);
	if (fromSessionId) toast(t("notifications.switchedSession"));
}

function clearSending(sending: AppState["sendingPrompt"]): void {
	if (sending && useApp.getState().sendingPrompt === sending) useApp.setState({ sendingPrompt: undefined });
}

/** Delete one saved session and forget local state about it; throws when the backend refuses. */
async function deleteSessionFile(summary: SessionSummary, deleteFolder = false) {
	const env = useApp.getState().environment;
	const current = mirror;
	const result = await getClient().request("sessions.delete", {
		sessionPath: summary.sessionPath,
		...(summary.folderless && deleteFolder ? { deleteFolder: true } : {}),
	});
	if (current !== mirror) return;
	if (result.folderCleanupFailed) toast.warning(t("sessionMenu.cleanupFailed", { dir: summary.cwd }));
	clearTranscriptCache(summary.sessionId);
	void current?.detach(summary.sessionId, summary.sessionPath);
	useApp.setState((s) => ({ unseenSessions: clearUnseenSession(s.unseenSessions, summary.sessionId) }));
	if (useApp.getState().activeSessionId === summary.sessionId) useApp.getState().clearActiveSession();
	if (env && localStorage.getItem(LAST_SESSION_KEY(env.id)) === summary.sessionPath)
		localStorage.removeItem(LAST_SESSION_KEY(env.id));
}

export const useApp = create<AppState>((set, get) => ({
	sendingPrompt: undefined,
	addProjectOpen: false,
	setAddProjectOpen: (addProjectOpen) => set({ addProjectOpen }),
	async promptAddProject() {
		const s = get();
		const defaultPath = s.sessions.find((session) => !session.folderless)?.cwd ?? s.projects[0]?.cwd;
		const picked = await useDesktop.getState().pickLocalDirectory(defaultPath);
		if (picked === undefined) {
			set({ addProjectOpen: true });
			return;
		}
		if (picked === null) return;
		try {
			await get().addProject(picked);
		} catch (error) {
			toast.error(errorMessage(error));
		}
	},
	async addProject(cwd) {
		await getClient().request("projects.update", { cwd, addedAt: Date.now(), hidden: false });
		await get().refreshProjects();
		await get().createSession(cwd);
	},
	async newSession(requested) {
		const s = get();
		if (s.openingSession) return;
		const epoch = ++navigationEpoch;
		// Blank origins are not listed. Prefer the exact session, not another blank in the same folder.
		for (const [id, draft] of Object.entries(s.dictationDrafts).reverse()) {
			const state = s.sessionStates[id];
			if (!state || state.items.length || state.readOnly || state.status !== "idle" || mirror?.isUnloaded(id)) continue;
			if (draft.environmentId !== s.environment?.id || draft.cwd !== state.cwd) continue;
			if (!requested || requested === targetOf(state)) return returnToVoiceSession(id);
		}
		// No folder asked for: the folder with an unsent new-session draft wins, so "New session" brings it back.
		const target =
			requested ??
			usableTarget(latestNewSessionDraft(s.environment?.id)) ??
			currentProject() ??
			(s.hasCapability("sessions.folderless") ? FOLDERLESS : undefined);
		const active = s.activeSessionId ? s.sessionStates[s.activeSessionId] : undefined;
		// Already on an empty session there: reuse it instead of piling up blank ones.
		if (target && active && targetOf(active) === target && active.items.length === 0 && active.status === "idle") {
			document.querySelector<HTMLTextAreaElement>("#argon-composer")?.focus();
			return;
		}
		// A blank session left there earlier is not listed in the sidebar; go back to it rather than make another.
		const blank = Object.values(s.sessionStates).find(
			(state) =>
				targetOf(state) === target &&
				state.items.length === 0 &&
				state.status === "idle" &&
				!mirror?.isUnloaded(state.sessionId),
		);
		if (target && blank && mirror) {
			const state = await mirror.attach(blank.sessionId).catch(() => undefined);
			if (epoch !== navigationEpoch) return;
			if (state) {
				set({ activeSessionId: state.sessionId });
				return;
			}
		}
		if (!target) {
			void s.promptAddProject();
			return;
		}
		await s.createSession(target).catch(() => undefined);
	},
	memberView: false,
	connection: undefined,
	environment: undefined,
	sessions: [],
	projects: [],
	search: "",
	unloadedSessions: {},
	syncingSessions: {},
	unseenSessions: {},
	composerDrafts: {},
	dictationDrafts: {},
	sessionStates: {},
	activeSessionId: undefined,
	models: [],
	onboarding: undefined,
	openingSession: false,

	connect(config) {
		get().disconnect();
		client = new WebSocketAgentClient({
			url: config.url,
			token: config.token,
			clientName: "argon-web",
			loadSync: __ARGONIUM_WITH_WORKER__ ? () => import("@argonium/shared/chord") : undefined,
			// A relay URL gets an end-to-end encrypted tunnel; a direct one the plain socket.
			WebSocketImpl: socketFor(config.url, config.token),
		});
		mirror = new SessionMirror(client, { paged: true });
		const c = client;
		const m = mirror;
		let lastInstanceId: string | undefined;
		let stopSessions: (() => void) | undefined;
		let notifications: ReturnType<typeof notificationService> | undefined;
		disposers.push(
			() => notifications?.dispose(),
			() => stopSessions?.(),
		);
		const cache = new SessionRetention(m, () => {
			const { activeSessionId, sendingPrompt } = get();
			return {
				connected: c.connection.status === "connected",
				activeSessionId,
				sendingId: sendingPrompt?.sessionId,
			};
		});
		retention = cache;
		const applyList = (sessions: SessionSummary[]) => {
			cache.listed(sessions);
			set((s) => ({
				sessions,
				unseenSessions: updateUnseenFromSummaries(
					s.unseenSessions,
					s.sessions,
					sessions,
					s.sessionStates,
					s.activeSessionId,
				),
			}));
			const { activeSessionId, sessionStates, environment } = get();
			const path = activeSessionId ? sessionStates[activeSessionId]?.sessionPath : undefined;
			if (
				activeSessionId &&
				m.isUnloaded(activeSessionId) &&
				path &&
				!sessions.some((session) => session.sessionPath === path)
			) {
				get().clearActiveSession();
				if (environment && localStorage.getItem(LAST_SESSION_KEY(environment.id)) === path)
					localStorage.removeItem(LAST_SESSION_KEY(environment.id));
			}
		};

		const pendingStates = new Map<string, SessionState | undefined>();
		let flushHandle: { raf: number; timer: ReturnType<typeof setTimeout> } | undefined;
		const applyMirrorState = (sessionId: string, state: SessionState | undefined) => {
			set((s) => {
				const next = { ...s.sessionStates };
				const unloadedSessions = { ...s.unloadedSessions };
				if (m.isUnloaded(sessionId)) unloadedSessions[sessionId] = true;
				else delete unloadedSessions[sessionId];
				const syncingSessions = { ...s.syncingSessions };
				if (state && m.isSyncing(sessionId)) syncingSessions[sessionId] = true;
				else delete syncingSessions[sessionId];
				if (state) next[sessionId] = state;
				else delete next[sessionId];
				const activeGone = !state && s.activeSessionId === sessionId;
				const activeSessionId = activeGone ? undefined : s.activeSessionId;
				const unseenSessions =
					cache.evicting === sessionId
						? s.unseenSessions
						: updateUnseenFromState(s.unseenSessions, sessionId, s.sessionStates[sessionId], state, activeSessionId);
				let sendingPrompt = s.sendingPrompt;
				if (sendingPrompt?.sessionId === sessionId) {
					const userCount = state ? sessionUserCount(state) : -1;
					if (!state || state.status === "running" || userCount !== sendingPrompt.userCount) {
						sendingPrompt = undefined;
					}
				}
				return {
					unloadedSessions,
					syncingSessions,
					unseenSessions,
					sessionStates: next,
					activeSessionId,
					sendingPrompt,
				};
			});
		};
		const flushPendingStates = () => {
			if (flushHandle) {
				cancelAnimationFrame(flushHandle.raf);
				clearTimeout(flushHandle.timer);
				flushHandle = undefined;
			}
			if (pendingStates.size === 0) return;
			const entries = [...pendingStates];
			pendingStates.clear();
			for (const [id, st] of entries) applyMirrorState(id, st);
		};
		// rAF pauses in hidden windows; the timer keeps unread markers and status current there.
		const schedulePendingFlush = () => {
			if (flushHandle) return;
			flushHandle = { raf: requestAnimationFrame(flushPendingStates), timer: setTimeout(flushPendingStates, 100) };
		};
		const discardPendingStates = () => {
			pendingStates.clear();
			if (flushHandle) {
				cancelAnimationFrame(flushHandle.raf);
				clearTimeout(flushHandle.timer);
				flushHandle = undefined;
			}
		};
		disposers.push(discardPendingStates);

		// A finished transcript can await a remount after the microphone hold ends.
		// Losing an idle mirror is fine; losing the account or the saved session isn't.
		const pruneDictations = (drop: (id: string, cwd: string) => boolean) => {
			const drafts = get().dictationDrafts;
			const kept = Object.entries(drafts).filter(([id, draft]) => !drop(id, draft.cwd));
			if (kept.length !== Object.keys(drafts).length) set({ dictationDrafts: Object.fromEntries(kept) });
		};
		disposers.push(
			useUsers.subscribe((next, prev) => {
				if (!Object.keys(get().dictationDrafts).length) return;
				const me = next.users.find((u) => u.current);
				const changed = me?.id !== prev.users.find((u) => u.current)?.id;
				pruneDictations((_, cwd) => changed || !canWorkIn(me, next.loaded, cwd));
			}),
			useApp.subscribe((s, prev) => {
				if (
					s.sessions !== prev.sessions ||
					s.environment?.id !== prev.environment?.id ||
					s.connection?.status === "failed"
				) {
					pruneDictations(
						(id) =>
							s.environment?.id !== prev.environment?.id ||
							s.connection?.status === "failed" ||
							(prev.sessions.some((item) => item.sessionId === id && item.messageCount > 0) &&
								!s.sessions.some((item) => item.sessionId === id)),
					);
				}
				if (s.activeSessionId !== prev.activeSessionId) notifications?.viewed();
				if (s.activeSessionId !== prev.activeSessionId && s.activeSessionId) cache.touch(s.activeSessionId);
				else if (s.activeSessionId !== prev.activeSessionId || s.sendingPrompt !== prev.sendingPrompt) cache.schedule();
			}),
			m.subscribe((sessionId, state) => {
				// A running session can emit dozens of events per frame (tool output, text deltas). The mirror still
				// reduces every event; only the store update is coalesced to one per frame. New, removed and
				// non-running states apply at once so code awaiting attach/open sees them synchronously.
				const previous = get().sessionStates[sessionId];
				if (state && (state.readOnly || (previous && previous.cwd !== state.cwd)))
					pruneDictations((id) => id === sessionId);
				if (!state || m.isUnloaded(sessionId)) useSidePanel.getState().forgetViews(sessionId);
				if (!state) cache.forget(sessionId);
				else if (!previous) cache.touch(sessionId);
				else if (state.status === "idle") cache.schedule();
				if (state && previous && state.status === "running" && state.history === previous.history) {
					pendingStates.set(sessionId, state);
					schedulePendingFlush();
					return;
				}
				// A short run can finish before the first frame. Publish its running state for unread tracking.
				if (!state || previous?.status === "running") pendingStates.delete(sessionId);
				flushPendingStates();
				applyMirrorState(sessionId, state);
			}),
			m.onNotification((_sessionId, event) => {
				const show = event.level === "error" ? toast.error : event.level === "warning" ? toast.warning : toast;
				show(event.message);
			}),
			c.onGlobalEvent((event) => {
				if (event.type === "system_notification") return notifications?.receive(event);
				useSettings.getState().onGlobalEvent(event);
				if (event.type === "backend_error") {
					const key = event.fatal ? "notifications.backendRestarting" : "notifications.backendError";
					toast.error(t(key, { error: event.message }), { id: `backend-error:${event.message}` });
				}
				if (event.type === "worker_changed" && event.worker.ready) {
					void get().refreshProjects();
					if (event.worker.slot === 0) {
						void get().refreshModels();
						void get().refreshOnboarding();
					}
				}
				if (event.type === "providers_changed") void get().refreshModels();
				if (event.type === "onboarding_changed") void get().refreshOnboarding();
				if (event.type === "projects_changed") void get().refreshProjects();
				if (event.type === "users_changed") void useUsers.getState().refresh(c);
				if (event.type === "session_requested" && get().activeSessionId === event.fromSessionId)
					toast(t("notifications.sessionReady"), {
						action: {
							label: t("gateways.open"),
							onClick: () => {
								if (client !== c || get().activeSessionId !== event.fromSessionId) return;
								void activatePath(event.sessionPath, undefined, event.fromSessionId).catch((e) =>
									toast.error(errorMessage(e)),
								);
							},
						},
					});
				if (!c.sync && (event.type === "sessions_changed" || event.type === "session_unloaded")) listRefresh?.notify();
			}),
			c.onConnectionChange((connection) => {
				notifications?.dispose();
				notifications = undefined;
				listRefresh?.dispose();
				listRefresh = undefined;
				stopSessions?.();
				stopSessions = undefined;
				const member = connection.status === "connected" && connection.capabilities.includes("collaboration.member");
				if (member) {
					navigationEpoch++;
					discardPendingStates();
					cache.listed([]);
					useUsers.getState().clear();
					useSidePanel.getState().forgetViews();
					clearTranscriptCache();
					useSettings.getState().reset();
					set({
						connection,
						memberView: true,
						openingSession: false,
						addProjectOpen: false,
						sendingPrompt: undefined,
						unloadedSessions: {},
						syncingSessions: {},
						unseenSessions: {},
						models: [],
						onboarding: undefined,
						environment: connection.environment,
						gatewayUrl: config.url,
						activeSessionId: undefined,
						sessionStates: {},
						sessions: [],
						projects: [],
						composerDrafts: {},
						dictationDrafts: {},
						search: "",
					});
					void useUsers.getState().refresh(c);
					return;
				}
				set({ connection, ...(connection.status === "connected" ? { memberView: false } : {}) });
				if (connection.status === "connected") {
					if (lastInstanceId !== undefined && connection.instanceId !== lastInstanceId)
						useSidePanel.getState().forgetViews();
					lastInstanceId = connection.instanceId;
					set({ onboarding: undefined, environment: connection.environment, gatewayUrl: config.url });
					if (typeof document !== "undefined")
						notifications = notificationService(c, connection, get, () =>
							toast.error(t("systemNotifications.unavailable")),
						);
					if (connection.capabilities.includes("users")) void useUsers.getState().refresh(c);
					else useUsers.getState().clear();
					// Explicit refreshes still use sessions.list. A newer push wins over a pending response.
					let revision = 0;
					let requestedAt = 0;
					const refresh = sessionListRefresh(
						async () => {
							requestedAt = revision;
							return (await c.request("sessions.list", {})).sessions;
						},
						(sessions) => {
							if (requestedAt === revision) applyList(sessions);
						},
					);
					listRefresh = refresh;
					if (c.sync) {
						stopSessions = c.sync.onSessions((sessions) => {
							if (listRefresh !== refresh) return;
							revision++;
							applyList(sessions);
						});
					} else void refresh.refresh();
					if (!connection.workers?.some((worker) => worker.slot === 0 && !worker.ready)) {
						void get().refreshModels();
						void get().refreshOnboarding();
					}
					void get().refreshProjects();
					void restoreLastSession(connection.environment.id);
				}
				if (connection.status === "failed" && connection.error.code === "unauthorized") {
					clearConnectionConfig();
				}
			}),
		);
		set({ connection: c.connection });

		const restoreLastSession = async (envId: string) => {
			if (get().activeSessionId || get().openingSession) return;
			const epoch = navigationEpoch;
			const sessionPath = localStorage.getItem(LAST_SESSION_KEY(envId));
			if (!sessionPath) return;
			// Don't let Welcome auto-create a folderless draft while the previous session is still opening.
			set({ openingSession: true });
			try {
				const state = await m.open(sessionPath);
				if (epoch === navigationEpoch && m === mirror && !get().activeSessionId)
					set({ activeSessionId: state.sessionId });
			} catch (error) {
				if (
					m === mirror &&
					error instanceof AgentClientError &&
					error.code === "not_found" &&
					localStorage.getItem(LAST_SESSION_KEY(envId)) === sessionPath
				)
					localStorage.removeItem(LAST_SESSION_KEY(envId));
			} finally {
				if (epoch === navigationEpoch && m === mirror) set({ openingSession: false });
			}
		};
	},

	reconnectNow() {
		client?.reconnectNow?.();
	},

	disconnect() {
		navigationEpoch++;
		retention?.dispose();
		retention = undefined;
		useSidePanel.getState().forgetViews();
		clearTranscriptCache();
		listRefresh?.dispose();
		listRefresh = undefined;
		for (const dispose of disposers) dispose();
		disposers = [];
		mirror?.dispose();
		client?.close();
		useSettings.getState().reset();
		useUsers.getState().clear();
		client = undefined;
		mirror = undefined;
		set({
			memberView: false,
			onboarding: undefined,
			models: [],
			connection: undefined,
			openingSession: false,
			environment: undefined,
			gatewayUrl: undefined,
			addProjectOpen: false,
			sessionStates: {},
			activeSessionId: undefined,
			sessions: [],
			projects: [],
			search: "",
			unloadedSessions: {},
			syncingSessions: {},
			unseenSessions: {},
			composerDrafts: {},
			dictationDrafts: {},
			sendingPrompt: undefined,
		});
	},

	async refreshSessions() {
		return listRefresh?.refresh();
	},

	async refreshOnboarding() {
		const c = client;
		if (!c?.hasCapability("onboarding")) {
			set({ onboarding: undefined });
			return;
		}
		try {
			const res = await c.request("onboarding.get", {});
			if (client === c) set({ onboarding: res });
		} catch (error) {
			console.warn("onboarding.get failed", error);
		}
	},

	async updateOnboarding(params) {
		const c = client;
		if (!c?.hasCapability("onboarding")) return;
		try {
			const { state } = await c.request("onboarding.update", params);
			const current = get().onboarding;
			if (client === c) set({ onboarding: { state, currentVersion: current?.currentVersion ?? state.version } });
		} catch (error) {
			toast.error(t("notifications.save", { error: errorMessage(error) }));
		}
	},

	hasCapability(capability) {
		return client?.hasCapability(capability as never) ?? false;
	},

	async setArchived(summary, archived) {
		const c = client;
		const { activeSessionId, sessionStates, environment } = get();
		const wasActive = Boolean(activeSessionId && sessionStates[activeSessionId]?.sessionPath === summary.sessionPath);
		try {
			await getClient().request("sessions.setArchived", { sessionPath: summary.sessionPath, archived });
			if (client !== c) return;
			await get().refreshSessions();
		} catch (error) {
			toast.error(errorMessage(error));
			return;
		}
		if (!archived || client !== c) return;
		// Archiving the open conversation closes it, like delete; undo brings it back.
		if (wasActive && activeSessionId === get().activeSessionId) {
			get().clearActiveSession();
			if (environment && localStorage.getItem(LAST_SESSION_KEY(environment.id)) === summary.sessionPath)
				localStorage.removeItem(LAST_SESSION_KEY(environment.id));
		}
		toast(t("sessionMenu.archivedToast"), {
			action: {
				label: t("common.undo"),
				onClick: () =>
					client === c &&
					void get()
						.setArchived(summary, false)
						.then(() => (wasActive && client === c ? activatePath(summary.sessionPath) : undefined))
						.catch((e) => toast.error(errorMessage(e))),
			},
		});
	},
	async setPinned(summary, pinned) {
		try {
			await getClient().request("sessions.setPinned", { sessionPath: summary.sessionPath, pinned });
			await get().refreshSessions();
		} catch (error) {
			toast.error(errorMessage(error));
		}
	},
	async refreshModels() {
		const c = client;
		if (!c) return;
		try {
			const { models } = await c.request("models.list", {});
			if (client === c) set({ models });
		} catch (error) {
			toast.error(t("notifications.loadModels", { error: errorMessage(error) }));
		}
	},

	async openSession(summary) {
		if (!mirror) return;
		const epoch = ++navigationEpoch;
		const current = mirror;
		const connection = client?.connection;
		set({ openingSession: true });
		try {
			const state =
				mirror.isUnloaded(summary.sessionId) || summary.loaded || !summary.sessionPath
					? await mirror.attach(summary.sessionId, summary.sessionPath)
					: await mirror.open(summary.sessionPath);
			if (epoch !== navigationEpoch || current !== mirror || client?.connection !== connection) return;
			set((s) => ({
				activeSessionId: state.sessionId,
				unseenSessions: clearUnseenSession(clearUnseenSession(s.unseenSessions, summary.sessionId), state.sessionId),
			}));
			const envId = get().environment?.id;
			if (envId && state.sessionPath) localStorage.setItem(LAST_SESSION_KEY(envId), state.sessionPath);
		} catch (error) {
			toast.error(t("notifications.openSession", { error: errorMessage(error) }));
		} finally {
			if (epoch === navigationEpoch) set({ openingSession: false });
		}
	},

	async createSession(target) {
		if (!mirror) return;
		const epoch = ++navigationEpoch;
		set({ openingSession: true });
		try {
			// A new session in a project removed from the sidebar brings the project back, or it would vanish.
			if (target !== FOLDERLESS && get().projects.some((p) => p.cwd === target && p.hidden)) {
				await getClient().request("projects.update", { cwd: target, hidden: false });
				void get().refreshProjects();
			}
			if (epoch !== navigationEpoch) return;
			const state = await mirror.create(target === FOLDERLESS ? { folderless: true } : { cwd: target });
			if (epoch !== navigationEpoch) return;
			set({ activeSessionId: state.sessionId });
			const envId = get().environment?.id;
			if (envId && state.sessionPath) localStorage.setItem(LAST_SESSION_KEY(envId), state.sessionPath);
			void get().refreshSessions();
		} catch (error) {
			toast.error(t("notifications.createSession", { error: errorMessage(error) }));
			throw error;
		} finally {
			if (epoch === navigationEpoch) set({ openingSession: false });
		}
	},

	clearActiveSession() {
		navigationEpoch++;
		set({ activeSessionId: undefined, openingSession: false });
	},

	async compact(customInstructions) {
		const sessionId = await activeLoadedSessionId();
		if (!client || !sessionId) return;
		await client
			.request("sessions.compact", { sessionId, customInstructions })
			.catch((e) => toast.error(errorMessage(e)));
	},

	async clearQueue() {
		const sessionId = await activeLoadedSessionId();
		if (!client || !sessionId) return [];
		try {
			const { steering, followUp } = await client.request("sessions.clearQueue", { sessionId });
			return [...steering, ...followUp];
		} catch (error) {
			toast.error(errorMessage(error));
			return [];
		}
	},

	async sendPending(sessionId, submissionId, runId) {
		if (
			get().activeSessionId !== sessionId ||
			!client?.hasCapability("sessions.sendPending") ||
			mirror?.isUnloaded(sessionId) ||
			mirror?.isSyncing(sessionId)
		)
			return;
		try {
			const { status } = await client.request("sessions.sendPending", { sessionId, submissionId, runId });
			if (status === "busy") toast(t("composer.pendingBusy"));
		} catch (error) {
			toast.error(errorMessage(error));
		}
	},

	async editMessage(itemId, text) {
		try {
			const sessionId = await activeLoadedSessionId(true);
			if (client?.connection.status !== "connected" || !sessionId) throw new Error(t("notifications.connectToSend"));
			const clientMessageId = crypto.randomUUID();
			await client.request("sessions.editMessage", { sessionId, itemId, text, clientMessageId });
		} catch (error) {
			toast.error(errorMessage(error));
			throw error;
		}
	},

	async continueTurn() {
		try {
			const sessionId = await activeLoadedSessionId(true);
			if (client?.connection.status !== "connected" || !sessionId) throw new Error(t("notifications.connectToSend"));
			await client.request("sessions.continue", { sessionId, clientMessageId: crypto.randomUUID() });
		} catch (error) {
			toast.error(errorMessage(error));
		}
	},

	async refreshProjects() {
		const c = client;
		if (!c) return;
		try {
			const { projects } = await c.request("projects.list", {});
			if (client === c) set({ projects });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async updateProject(prefs) {
		await getClient()
			.request("projects.update", prefs)
			.catch((e) => toast.error(errorMessage(e)));
	},
	async renameSession(name, summary) {
		try {
			const sessionId = summary ? await loadedId(summary) : await activeLoadedSessionId();
			if (sessionId) await getClient().request("sessions.rename", { sessionId, name });
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async duplicateSession(summary) {
		const epoch = navigationEpoch;
		try {
			const { sessionPath } = await getClient().request("sessions.clone", { sessionId: await loadedId(summary) });
			if (epoch === navigationEpoch) await activatePath(sessionPath);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async deleteSession(summary, deleteFolder) {
		try {
			await deleteSessionFile(summary, deleteFolder);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async removeProject(cwd) {
		await get().updateProject({ cwd, hidden: true, addedAt: 0 });
	},
	async deleteProjectSessions(cwd) {
		const targets = get().sessions.filter((s) => targetOf(s) === cwd && s.sessionPath);
		let failed = 0;
		for (const summary of targets) {
			try {
				await deleteSessionFile(summary);
			} catch {
				failed++;
			}
		}
		if (failed > 0) {
			toast.error(t("sidebar.deleteSessionsFailed", { count: failed }));
			return;
		}
		await get().updateProject({ cwd, addedAt: 0 });
	},
	async forkMessage(sessionId, itemId) {
		const epoch = navigationEpoch;
		try {
			if (sessionId === get().activeSessionId) {
				const loaded = await activeLoadedSessionId();
				if (!loaded) return;
				sessionId = loaded;
			}
			const { sessionPath, text } = await getClient().request("sessions.fork", { sessionId, itemId });
			if (epoch === navigationEpoch) await activatePath(sessionPath, text);
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},
	async switchBranch(sessionId, itemId, direction) {
		if (sessionId === get().activeSessionId) {
			const loaded = await activeLoadedSessionId();
			if (!loaded) return;
			sessionId = loaded;
		}
		await getClient()
			.request("sessions.switchBranch", { sessionId, itemId, direction })
			.catch((e) => toast.error(errorMessage(e)));
	},
	async getSessionTree(sessionId) {
		try {
			if (sessionId === get().activeSessionId) {
				const loaded = await activeLoadedSessionId();
				if (!loaded) return undefined;
				sessionId = loaded;
			}
			return await getClient().request("sessions.getTree", { sessionId });
		} catch (e) {
			toast.error(errorMessage(e));
			return undefined;
		}
	},
	async getContextBreakdown(sessionId) {
		if (!getClient().hasCapability("sessions.contextBreakdown")) return undefined;
		try {
			if (sessionId === get().activeSessionId) {
				const loaded = await activeLoadedSessionId();
				if (!loaded) return undefined;
				sessionId = loaded;
			}
			return await getClient().request("sessions.getContextBreakdown", { sessionId });
		} catch {
			return undefined;
		}
	},
	async navigateSessionTree(sessionId, params) {
		try {
			if (sessionId === get().activeSessionId) {
				const loaded = await activeLoadedSessionId();
				if (!loaded) return undefined;
				sessionId = loaded;
			}
			const result = await getClient().request("sessions.navigateTree", { sessionId, ...params });
			if (!result.cancelled) {
				set((s) => ({
					...(s.sendingPrompt?.sessionId === sessionId ? { sendingPrompt: undefined } : {}),
					...(result.editorText !== undefined
						? { composerDrafts: { ...s.composerDrafts, [sessionId]: result.editorText! } }
						: {}),
				}));
			}
			return result;
		} catch (e) {
			toast.error(errorMessage(e));
			return undefined;
		}
	},
	async setTreeEntryLabel(sessionId, entryId, label) {
		try {
			if (sessionId === get().activeSessionId) {
				const loaded = await activeLoadedSessionId();
				if (!loaded) return false;
				sessionId = loaded;
			}
			await getClient().request("sessions.setEntryLabel", { sessionId, entryId, label });
			return true;
		} catch (e) {
			toast.error(errorMessage(e));
			return false;
		}
	},
	async sendPrompt(text, streamingBehavior, images, targetSessionId) {
		let release: (() => void) | undefined;
		try {
			const sessionId = targetSessionId ?? (await activeLoadedSessionId(true));
			const c = client;
			if (c?.connection.status !== "connected" || !sessionId) throw new Error(t("notifications.connectToSend"));
			if (mirror?.isSyncing(sessionId)) throw new Error(t("gui.errors.syncing"));
			release = retention?.hold(sessionId);
			const clientMessageId = crypto.randomUUID();
			const state = get().sessionStates[sessionId];
			if (text.startsWith("@") && c.hasCapability("subagents.mention") && state) {
				const connection = c.connection;
				const routed = await routeMention(
					c,
					state,
					text,
					state.status === "idle" && streamingBehavior === "steer" ? undefined : streamingBehavior,
					images?.length ?? 0,
				);
				if (c !== client || c.connection !== connection) throw new Error(t("notifications.connectToSend"));
				if (mirror?.isSyncing(sessionId)) throw new Error(t("gui.errors.syncing"));
				if (routed.kind === "blocked") throw new Error(t("subagents.externalBlocked"));
				if (routed.kind === "mention") {
					if (
						!canMention(get().sessionStates[sessionId]) ||
						get().syncingSessions[sessionId] ||
						get().unloadedSessions[sessionId]
					)
						throw new Error(t("gui.errors.unavailable"));
					await c.request("subagents.mention", {
						sessionId,
						clientMessageId,
						target: routed.target,
						text,
					});
					return;
				}
				text = routed.text;
			}
			// Queued prompts (steer / follow-up) show in the queue, and commands may never become a message.
			const sending =
				state && state.status === "idle" && !text.startsWith("/")
					? { sessionId, text, userCount: sessionUserCount(state) }
					: undefined;
			if (sending) set({ sendingPrompt: sending });
			try {
				const { disposition } = await c.request("sessions.prompt", {
					sessionId,
					clientMessageId,
					text,
					streamingBehavior,
					images: images?.length ? images : undefined,
				});
				// Handled by an extension command or queued: no user message will come.
				if (disposition !== "started") clearSending(sending);
			} catch (error) {
				clearSending(sending);
				throw error;
			}
		} catch (error) {
			// The request may already have committed when the connection or its worker failed.
			// Never automatically submit the prompt again.
			if (
				error instanceof AgentClientError &&
				(error.code === "disconnected" || error.code === "timeout" || error.code === "unavailable")
			)
				toast.warning(t("composer.resultUnknown"), { duration: 10_000 });
			else toast.error(errorMessage(error));
			throw error;
		} finally {
			release?.();
		}
	},

	async abort(sessionId) {
		const targetSessionId = sessionId ?? get().activeSessionId;
		if (!client || !targetSessionId || mirror?.isUnloaded(targetSessionId)) return;
		await client.request("sessions.abort", { sessionId: targetSessionId }).catch((e) => toast.error(errorMessage(e)));
	},

	async respond(interactionId, response, sessionId) {
		const targetSessionId = sessionId ?? get().activeSessionId;
		// A session still syncing may show an interaction that was already answered elsewhere.
		if (!client || !targetSessionId || mirror?.isUnloaded(targetSessionId) || mirror?.isSyncing(targetSessionId))
			return;
		try {
			const { accepted } = await client.request("interactions.respond", {
				sessionId: targetSessionId,
				interactionId,
				response,
			});
			if (!accepted) toast.warning(t("notifications.answered"));
		} catch (error) {
			if (
				error instanceof AgentClientError &&
				error.code === "conflict" &&
				("plan" in response || "decision" in response)
			) {
				toast.error(t("plan" in response ? "planMode.changed" : "approval.changed"));
				return;
			}
			toast.error(errorMessage(error));
		}
	},

	async setModel(model, sessionOnly) {
		const sessionId = await activeLoadedSessionId();
		if (!client || !sessionId) return;
		// The backend also saves it as the default for new sessions (decisions D49).
		try {
			await client.request("sessions.setModel", {
				sessionId,
				model,
				...(client.hasCapability("models.preferences") ? { sessionOnly } : {}),
			});
		} catch (e) {
			toast.error(errorMessage(e));
		}
	},

	async setThinkingLevel(level) {
		const sessionId = await activeLoadedSessionId();
		if (!client || !sessionId) return;
		if (level === "max" && !canSaveMax(client.connection)) {
			toast.warning(t("thinking.maxRequiresUpgrade"));
			return;
		}
		// The backend remembers it for the session's model (decisions D49).
		await client.request("sessions.setThinkingLevel", { sessionId, level }).catch((e) => toast.error(errorMessage(e)));
	},

	async setPermissionMode(mode) {
		const sessionId = await activeLoadedSessionId();
		if (!client || !sessionId) return;
		await client.request("sessions.setPermissionMode", { sessionId, mode }).catch((e) => toast.error(errorMessage(e)));
	},

	async setSkillEnabled(path, enabled) {
		const sessionId = await activeLoadedSessionId();
		if (!sessionId || !client?.hasCapability("sessions.skills")) return;
		await client
			.request("sessions.setSkillEnabled", { sessionId, path, enabled })
			.catch((e) => toast.error(errorMessage(e)));
	},

	async reloadSessionResources() {
		const sessionId = await activeLoadedSessionId();
		if (!sessionId || !client?.hasCapability("sessions.reloadResources")) return;
		try {
			const { pending } = await client.request("sessions.reloadResources", { sessionId });
			if (pending) toast(t("skillPicker.reloadPending"));
			else toast.success(t("skillPicker.reloaded"));
		} catch (error) {
			toast.error(t("skillPicker.reloadFailed", { error: errorMessage(error) }));
		}
	},

	async setProjectTrust(cwd, decision) {
		if (!client) return;
		await client.request("projects.setTrust", { cwd, decision }).catch((e) => toast.error(errorMessage(e)));
	},
}));

/** The active session's project, else the top project in the sidebar. */
function currentProject(): string | undefined {
	const s = useApp.getState();
	const active = s.activeSessionId ? s.sessionStates[s.activeSessionId] : undefined;
	if (active?.cwd) return usableTarget(targetOf(active));
	return usableTarget(orderedProjects(s, "")[0]?.group.cwd);
}

/** FOLDERLESS only works with backends that offer folderless sessions (e.g. not an older remote one). */
function usableTarget(target: string | undefined): string | undefined {
	if (target !== FOLDERLESS) return target;
	return useApp.getState().hasCapability("sessions.folderless") ? target : undefined;
}

export function useActiveSession(): SessionState | undefined {
	return useApp((s) => (s.activeSessionId ? s.sessionStates[s.activeSessionId] : undefined));
}

useApp.subscribe((state) => {
	if (state.activeSessionId && state.activeSessionId in state.unseenSessions) {
		useApp.setState((s) => ({ unseenSessions: clearUnseenSession(s.unseenSessions, state.activeSessionId) }));
	}
});
