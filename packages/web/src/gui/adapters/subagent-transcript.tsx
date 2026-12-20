import type { SessionScope } from "@argonium/gui-sdk";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ContextMeter } from "@/components/ContextMeter";
import { LoadingRing } from "@/components/LoadingRing";
import { PendingInteractions } from "@/components/PendingInteractions";
import { Transcript } from "@/components/Transcript";
import { Button } from "@/components/ui/button";
import { formatTokens, thinkingLevelLabel } from "@/lib/format";
import { openReadOnlyView, useApp } from "@/stores/app";

/** The parent stays active and owns the broker. The child can only come from the parent's current record. */
export function SubagentTranscript({
	scope,
	id,
	path,
	expectedId,
	compact,
}: {
	scope: SessionScope;
	id: string;
	path: string;
	expectedId?: string;
	compact: boolean;
}) {
	const { t } = useTranslation();
	const parent = scope.owner.id;
	const [loaded, setLoaded] = useState<string>();
	const [failed, setFailed] = useState(false);
	const [attempt, retry] = useState(0);
	const owner = useApp((s) => s.sessionStates[parent]);
	const child = useApp((s) => (loaded ? s.sessionStates[loaded] : undefined));
	const unavailable = useApp((s) => !!loaded && (!s.sessionStates[loaded] || !!s.unloadedSessions[loaded]));
	// Watch before the unload. The next parent update can arrive in the same frame, after
	// spawn, even if pi reuses both the path and id for the replacement runtime.
	useEffect(() => {
		if (!loaded || scope.signal.aborted) return;
		return useApp.subscribe((next, prev) => {
			if (scope.signal.aborted || (next.sessionStates[loaded] && !next.unloadedSessions[loaded])) return;
			const records = next.sessionStates[parent]?.subagents;
			const previous = prev.sessionStates[parent]?.subagents;
			if (records === previous) return;
			const record = records?.find((r) => r.id === id);
			if (record?.sessionPath === path && record !== previous?.find((r) => r.id === id)) retry((n) => n + 1);
		});
	}, [loaded, scope, parent, id, path]);
	const ready = useApp(
		(s) => s.connection?.status === "connected" && !s.syncingSessions[parent] && !s.unloadedSessions[parent],
	);
	// biome-ignore lint/correctness/useExhaustiveDependencies: Retry reopens the same target.
	useEffect(() => {
		if (!path || !ready || scope.signal.aborted) return;
		let closed = false;
		let release: (() => void) | undefined;
		const close = () => {
			closed = true;
			release?.();
			release = undefined;
		};
		scope.signal.addEventListener("abort", close, { once: true });
		setFailed(false);
		// A discarded StrictMode mount must not start another open.
		void Promise.resolve()
			.then(() => (closed ? undefined : openReadOnlyView(path, expectedId)))
			.then(
				(view) => {
					if (!view) return;
					if (closed) return view.release();
					release = view.release;
					setLoaded(view.id);
				},
				() => {
					if (!closed) setFailed(true);
				},
			);
		return () => {
			scope.signal.removeEventListener("abort", close);
			close();
		};
	}, [path, expectedId, ready, scope, attempt]);
	const valid =
		child?.readOnly &&
		child.sessionPath === path &&
		(!expectedId || child.sessionId === expectedId) &&
		(!child.parentSessionId || child.parentSessionId === parent) &&
		(!child.subagent?.id || child.subagent.id === id);
	const session = !unavailable && valid ? child : undefined;
	if (!owner) return null;
	return (
		<>
			{session ? (
				<Transcript key={session.sessionId} session={session} compact={compact} />
			) : failed || unavailable || child ? (
				<div role="alert" className="flex flex-1 items-center justify-center gap-2 text-sm text-muted-foreground">
					{t("subagents.unavailable")}
					<Button variant="outline" size="xs" onClick={() => retry(attempt + 1)}>
						{t("common.retry")}
					</Button>
				</div>
			) : (
				<div className="flex flex-1 items-center justify-center gap-2 p-4 text-xs text-muted-foreground">
					<LoadingRing className="size-3.5" />
					{t("tools.subagent.loadingSession")}
				</div>
			)}
			{/* Older backends can route an extension dialog to the child broker itself. */}
			{session && <PendingInteractions session={session} compact={compact} />}
			<PendingInteractions session={owner} compact={compact} child={{ id, transcript: session }} />
			{session && (
				<div className="mx-auto flex w-full max-w-3xl shrink-0 flex-wrap items-center gap-2 border-t px-3 py-2 text-2xs text-muted-foreground">
					{session.model && (
						<span
							className="max-w-36 truncate font-mono text-foreground/80"
							title={`${session.model.provider}/${session.model.id}`}
						>
							{session.model.id}
						</span>
					)}
					{session.thinkingLevel && session.thinkingLevel !== "off" && (
						<span className="rounded bg-muted/70 px-1 py-0.5">{thinkingLevelLabel(session.thinkingLevel, t)}</span>
					)}
					{session.contextUsage ? (
						<ContextMeter session={session} />
					) : session.lastUsage?.totalTokens ? (
						<span className="tabular-nums">
							{t("context.tokens", { tokens: formatTokens(session.lastUsage.totalTokens) })}
						</span>
					) : null}
				</div>
			)}
		</>
	);
}
