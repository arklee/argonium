import type { Interaction, InteractionResponse } from "@argonium/shared";
import { create } from "zustand";
import type { AskDraft } from "@/lib/ask-answer";
import { useApp } from "./app";
import { useCanWorkIn } from "./users";

interface Draft {
	page?: number;
	answers?: AskDraft[];
	revising?: boolean;
	feedback?: string;
	sending?: boolean;
}

interface Entry {
	sessionId: string;
	id: string;
	createdAt: number;
	draft: Draft;
}

const empty: Draft = {};
const useDrafts = create<Record<string, Entry>>(() => ({}));

/** Only in memory. Both the plan tab and the prompt in the conversation edit the same response. */
export function watchInteractionDrafts() {
	return useApp.subscribe((next, prev) => {
		if (next.gatewayUrl !== prev.gatewayUrl || next.environment?.id !== prev.environment?.id) {
			useDrafts.setState({}, true);
			return;
		}
		if (next.sessionStates === prev.sessionStates) return;
		const entries = useDrafts.getState();
		let kept: Record<string, Entry> | undefined;
		for (const [key, entry] of Object.entries(entries)) {
			const session = next.sessionStates[entry.sessionId];
			if (!session || session.pendingInteractions === prev.sessionStates[entry.sessionId]?.pendingInteractions)
				continue;
			if (!session.pendingInteractions.some((i) => i.id === entry.id && i.createdAt === entry.createdAt)) {
				kept ??= { ...entries };
				delete kept[key];
			}
		}
		if (kept) useDrafts.setState(kept, true);
	});
}

export function useInteractionDraft(sessionId: string, interaction: Interaction) {
	const { id, createdAt } = interaction;
	const key = JSON.stringify([sessionId, id, createdAt]);
	const draft = useDrafts((s) => s[key]?.draft ?? empty);
	function patch(change: Partial<Draft>) {
		useDrafts.setState((s) => ({ [key]: { sessionId, id, createdAt, draft: { ...s[key]?.draft, ...change } } }));
	}
	return { draft, patch, key };
}

export function useReply(sessionId: string, interaction: Interaction, cwd: string) {
	const { draft, patch, key } = useInteractionDraft(sessionId, interaction);
	const mayWork = useCanWorkIn(cwd);
	const connected = useApp(
		(s) =>
			s.connection?.status === "connected" &&
			!s.sessionStates[sessionId]?.readOnly &&
			!s.syncingSessions[sessionId] &&
			!s.unloadedSessions[sessionId],
	);
	const disabled = !connected || !mayWork || !!draft.sending;
	const respond = (response: InteractionResponse) => {
		const app = useApp.getState();
		const pending = app.sessionStates[sessionId]?.pendingInteractions;
		if (
			disabled ||
			useDrafts.getState()[key]?.draft.sending ||
			!pending?.some((i) => i.id === interaction.id && i.createdAt === interaction.createdAt)
		)
			return;
		patch({ sending: true });
		const entry = useDrafts.getState()[key];
		void app.respond(interaction.id, response, sessionId).finally(() => {
			if (useDrafts.getState()[key] === entry) patch({ sending: false });
		});
	};
	return { respond, disabled, sending: !!draft.sending, page: draft.page ?? 0 };
}
