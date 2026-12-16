import type { SessionState } from "@argonium/shared";
import { InteractionCard } from "@/components/InteractionCard";
import { useApp } from "@/stores/app";
import { useCanWorkIn } from "@/stores/users";
import { findToolCallBlock } from "@/tools";

/** The host owns responses, including when a secondary transcript shows a parent's request. */
export function PendingInteractions({
	session,
	child,
	compact,
}: {
	session: SessionState;
	child?: { id: string; transcript?: SessionState };
	compact?: boolean;
}) {
	const respond = useApp((s) => s.respond);
	const mayWork = useCanWorkIn(session.cwd);
	const writable =
		useApp(
			(s) =>
				s.connection?.status === "connected" &&
				!s.syncingSessions[session.sessionId] &&
				!s.unloadedSessions[session.sessionId],
		) && mayWork;
	const pending = child
		? session.pendingInteractions.filter(
				(i) => i.subagent?.id === child.id && !child.transcript?.pendingInteractions.some((other) => other.id === i.id),
			)
		: session.pendingInteractions;
	if (!pending.length) return null;
	return (
		<fieldset
			disabled={!writable}
			aria-busy={!writable}
			className={
				compact
					? "w-full min-w-0 space-y-2 px-3 pb-2 disabled:opacity-60"
					: "mx-auto w-full min-w-0 max-w-3xl space-y-2 px-6 pb-2 disabled:opacity-60"
			}
		>
			{pending.map((interaction) => (
				<InteractionCard
					key={interaction.id}
					sessionId={session.sessionId}
					interaction={interaction}
					toolCall={
						interaction.kind === "tool_approval"
							? findToolCallBlock((child?.transcript ?? session).items, interaction.toolCallId)
							: undefined
					}
					onRespond={(response) => void respond(interaction.id, response, session.sessionId)}
				/>
			))}
		</fieldset>
	);
}
