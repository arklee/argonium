import type { SessionState } from "@argonium/shared";
import type { ComponentType } from "react";
import { useApp } from "@/stores/app";

/** The transcript and plugin slots consume live message/tool deltas independently of the input and window. */
export function SessionContent({
	sessionId,
	component: Component,
}: {
	sessionId: string;
	component: ComponentType<{ session: SessionState }>;
}) {
	const session = useApp((state) => state.sessionStates[sessionId]);
	return session ? <Component session={session} /> : null;
}
