import { type AgentClient, type PredictionReason, predictionReply, type SessionState } from "@argonium/shared";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";
import { getClient, useApp } from "@/stores/app";
import { useMe } from "@/stores/users";

// Opt in separately for each gateway and user.
const useOverrides = create<Record<string, boolean>>(() => ({}));

export function usePredictionSetting() {
	const gateway = useApp((s) => s.gatewayUrl);
	const environment = useApp((s) => s.environment?.id);
	const user = useMe()?.id;
	const key = `argonium.predictPrompt.${JSON.stringify([gateway, environment, user])}`;
	const enabled = useOverrides((values) => {
		try {
			return values[key] ?? localStorage.getItem(key) === "true";
		} catch {
			return false;
		}
	});
	function setEnabled(next: boolean) {
		useOverrides.setState({ [key]: next });
		try {
			localStorage.setItem(key, String(next));
		} catch {
			// Session only.
		}
	}
	return { enabled, setEnabled, scope: key };
}

// Keep at most one suggestion per conversation, separate from editable drafts.
type SavedHint = { sessionId: string; replyKey: string; text: string };
const MAX_HINTS = 50;

function readHints(scope: string): SavedHint[] {
	try {
		const entries = JSON.parse(localStorage.getItem(`${scope}.hints`) ?? "[]");
		if (Array.isArray(entries))
			return entries.filter(
				(item) =>
					typeof item?.sessionId === "string" && typeof item.replyKey === "string" && typeof item.text === "string",
			);
	} catch {
		// Missing or unavailable local storage must not block composing.
	}
	return [];
}

export function savedPrediction(scope: string, sessionId: string, replyKey: string) {
	const matches = (item: SavedHint) => item.sessionId === sessionId && item.replyKey === replyKey;
	return {
		read: () => readHints(scope).find(matches)?.text,
		write(text?: string) {
			const entries = readHints(scope).filter((item) => (text ? item.sessionId !== sessionId : !matches(item)));
			if (text) entries.unshift({ sessionId, replyKey, text });
			try {
				if (entries.length) localStorage.setItem(`${scope}.hints`, JSON.stringify(entries.slice(0, MAX_HINTS)));
				else localStorage.removeItem(`${scope}.hints`);
			} catch {
				// Keep showing the suggestion in this composer even if storage is full.
			}
		},
	};
}

export function requestPrediction(
	client: AgentClient,
	sessionId: string,
	replyId: string,
	show: (text: string) => void,
	report?: (reason: PredictionReason | "hidden") => void,
) {
	const params = { sessionId, replyId };
	let cancelled = false;
	let pending = false;
	// Give users who are already typing a chance to skip the request altogether.
	const deadline = Date.now() + 10_000;
	async function start() {
		if (Date.now() >= deadline) {
			report?.("unavailable");
			return;
		}
		if (typeof document !== "undefined" && document.hidden) {
			document.addEventListener("visibilitychange", resume);
			timer = setTimeout(expire, Math.max(0, deadline - Date.now()));
			return;
		}
		if (!client.hasCapability("sessions.predictPrompt")) return;
		pending = true;
		try {
			const { text, reason } = await client.request("sessions.predictPrompt", params);
			if (!cancelled && text) show(text);
			else if (!cancelled && reason) report?.(reason);
		} catch {
			if (!cancelled) report?.("failed");
		} finally {
			pending = false;
		}
	}
	function stopWaiting() {
		clearTimeout(timer);
		if (typeof document !== "undefined") document.removeEventListener("visibilitychange", resume);
	}
	function expire() {
		stopWaiting();
		report?.("hidden");
	}
	function resume() {
		if (document.hidden) return;
		if (Date.now() >= deadline) return expire();
		stopWaiting();
		if (!cancelled) void start();
	}
	let timer = setTimeout(start, 180);
	return () => {
		stopWaiting();
		cancelled = true;
		if (pending && client.hasCapability("sessions.predictPrompt"))
			void client.request("sessions.cancelPrediction", params).catch(() => undefined);
	};
}

export function usePromptPrediction(session: SessionState, empty: boolean) {
	const { enabled, scope } = usePredictionSetting();
	const { sessionId, status } = session;
	const live = useApp(
		(s) =>
			s.activeSessionId === sessionId && !s.syncingSessions[sessionId] && s.hasCapability("sessions.predictPrompt"),
	);
	const ready = enabled && live;
	const reply = ready ? predictionReply(session) : undefined;
	const replyId = reply?.id;
	const replyKey = reply && JSON.stringify([reply.id, reply.timestamp]);
	const owner = JSON.stringify([scope, sessionId]);
	const running = useRef<string | undefined>(undefined);
	const [hint, setHint] = useState<{
		owner: string;
		replyKey: string;
		text?: string;
		reason?: PredictionReason | "hidden";
	}>();
	useEffect(() => {
		const finished = running.current === owner;
		running.current = ready && status === "running" ? owner : undefined;
		if (!replyId || !replyKey || !empty) return;
		const saved = savedPrediction(scope, sessionId, replyKey);
		const text = saved.read();
		if (text) {
			setHint({ owner, replyKey, text });
			return;
		}
		// Never predict on mount, history replay, enabling the switch, or clearing a draft.
		if (finished)
			return requestPrediction(
				getClient(),
				sessionId,
				replyId,
				(text) => {
					saved.write(text);
					setHint({ owner, replyKey, text });
				},
				(reason) => setHint({ owner, replyKey, reason }),
			);
	}, [ready, status, owner, scope, sessionId, replyId, replyKey, empty]);
	const current = hint?.owner === owner && hint.replyKey === replyKey ? hint : undefined;
	return {
		hint: empty ? current?.text : undefined,
		reason: current?.reason,
		dismissHint() {
			if (replyKey) savedPrediction(scope, sessionId, replyKey).write();
			setHint(undefined);
		},
	};
}
