import { type AgentClient, predictionReply, type SessionState } from "@argonium/shared";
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
	return { enabled, setEnabled };
}

export function requestPrediction(
	client: AgentClient,
	sessionId: string,
	replyId: string,
	show: (text: string) => void,
) {
	const params = { sessionId, replyId };
	let cancelled = false;
	let pending = false;
	// Give users who are already typing a chance to skip the request altogether.
	const timer = setTimeout(async () => {
		if (!client.hasCapability("sessions.predictPrompt")) return;
		pending = true;
		try {
			const { text } = await client.request("sessions.predictPrompt", params);
			if (!cancelled && text) show(text);
		} catch {
			// An unavailable suggestion should never interrupt composing.
		} finally {
			pending = false;
		}
	}, 180);
	return () => {
		clearTimeout(timer);
		cancelled = true;
		if (pending && client.hasCapability("sessions.predictPrompt"))
			void client.request("sessions.cancelPrediction", params).catch(() => undefined);
	};
}

export function usePromptPrediction(session: SessionState, empty: boolean) {
	const { enabled } = usePredictionSetting();
	const { sessionId, status } = session;
	const live = useApp(
		(s) =>
			s.activeSessionId === sessionId && !s.syncingSessions[sessionId] && s.hasCapability("sessions.predictPrompt"),
	);
	const ready = enabled && live;
	const replyId = ready && empty ? predictionReply(session)?.id : undefined;
	const running = useRef<string | undefined>(undefined);
	const [hint, setHint] = useState<string>();
	useEffect(() => {
		const finished = running.current === sessionId;
		running.current = ready && status === "running" ? sessionId : undefined;
		setHint(undefined);
		// Never predict on mount, history replay, enabling the switch, or clearing a draft.
		if (finished && replyId && !document.hidden) return requestPrediction(getClient(), sessionId, replyId, setHint);
	}, [ready, status, sessionId, replyId]);
	return { hint: replyId ? hint : undefined, dismissHint: () => setHint(undefined) };
}
