import type { ContextBreakdownSnapshot, SessionState } from "@argonium/shared";
import { useEffect, useRef, useState } from "react";
import { useApp } from "@/stores/app";

export function useContextBreakdown(session: SessionState, enabled = true) {
	const [snapshot, setSnapshot] = useState<ContextBreakdownSnapshot | null>();
	const [retry, setRetry] = useState(0);
	const connection = useApp((s) => s.connection);
	const read = useApp((s) => s.getContextBreakdown);
	const id = session.sessionId;
	const lastRead = useRef<{ id: string; retry: number; connection: typeof connection }>(undefined);
	// Follow committed messages and completion, not every streaming text delta.
	const revision =
		enabled &&
		JSON.stringify([
			session.items.length,
			session.items.at(-1)?.id,
			session.status,
			session.compacting,
			session.model,
			session.contextUsage,
		]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: revision invalidates the previous context after a committed change
	useEffect(() => {
		if (!enabled) {
			lastRead.current = undefined;
			setSnapshot(undefined);
			return;
		}
		let live = true;
		const refresh = () => {
			clearTimeout(timer);
			if (document.hidden || connection?.status !== "connected") return;
			lastRead.current = { id, retry, connection };
			void read(id).then((value) => {
				if (live) setSnapshot(value?.sessionId === id ? value : null);
			});
		};
		// Only debounce background revisions, not opening, switching sessions or explicit retries.
		const last = lastRead.current;
		const background = last?.id === id && last.retry === retry && last.connection === connection;
		const timer = setTimeout(refresh, background ? 100 : 0);
		document.addEventListener("visibilitychange", refresh);
		return () => {
			live = false;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", refresh);
		};
	}, [id, read, connection, revision, enabled, retry]);
	return {
		snapshot: snapshot && snapshot.sessionId !== id ? undefined : snapshot,
		retry: () => {
			setSnapshot(undefined);
			setRetry((n) => n + 1);
		},
	};
}
