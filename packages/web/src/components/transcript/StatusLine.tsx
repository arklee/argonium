import { Loader2, RotateCw } from "lucide-react";
import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";
import { Mark } from "@/components/conversation/Mark";
import { humanizeError } from "@/lib/errors";
import { formatElapsed } from "@/lib/format";
import { useSteady } from "@/lib/steady";
import type { LiveStatus } from "@/lib/transcript/types";

/** Re-render every `ms` while `active`, for live timers. */
export function useTicker(active: boolean, ms = 1000): number {
	const [now, tick] = useReducer(() => Date.now(), Date.now());
	useEffect(() => {
		if (!active) return;
		const id = window.setInterval(tick, ms);
		return () => window.clearInterval(id);
	}, [active, ms]);
	return now;
}

/**
 * The one live line at the bottom of a running transcript (decisions D45): how long the turn has run, and
 * what it waits on outside any group. What the turn is doing lives on its group's header.
 */
export function StatusLine({ status, startedAt }: { status: LiveStatus; startedAt?: number }) {
	const { t } = useTranslation();
	const now = useTicker(startedAt !== undefined);
	// Extensions may set their working message often (a browser step at a time): readable pace.
	const message = useSteady(status.type === "working" ? status.message : undefined);
	if (status.type === "retry") {
		// One plain line like the others: what is being retried and why, in words (P4).
		const error = humanizeError(status.errorMessage);
		const reason = [error.kind ? t(`chat.errorKind.${error.kind}`) : undefined, error.message]
			.filter(Boolean)
			.join(" · ");
		return (
			<div className="flex max-w-full min-w-0 items-center gap-2 py-0.5 text-[0.9em] text-muted-foreground">
				<RotateCw className="size-3.5 shrink-0 motion-safe:animate-spin text-amber-600 [animation-duration:2s] dark:text-amber-400" />
				<span role="status" className="shrink-0">
					{t("chat.retrying", { attempt: status.attempt, max: status.maxAttempts })}
				</span>
				<span className="min-w-0 truncate" title={error.raw}>
					· {reason}
				</span>
			</div>
		);
	}
	const elapsed = startedAt !== undefined ? Math.max(0, now - startedAt) : undefined;
	const timed = elapsed !== undefined && elapsed >= 1000;
	// What the turn is doing is said by its group's title; here only the time, unless something outside any
	// group needs words (compacting, an extension's message, or the first second before there is a time).
	const text = status.type === "compacting" ? t("chat.compacting") : (message ?? t("chat.working"));
	return (
		<div
			role="status"
			aria-label={text ?? t("chat.working")}
			className="flex max-w-full min-w-0 items-center gap-2 py-0.5 text-[0.9em] text-muted-foreground"
		>
			{status.type === "compacting" ? (
				<Loader2 className="size-3.5 shrink-0 motion-safe:animate-spin" />
			) : (
				<Mark className="size-3.5 shrink-0 text-primary motion-safe:animate-pulse" />
			)}
			{text && <span className="argon-shimmer min-w-0 truncate">{text}</span>}
			{timed && (
				<span className="shrink-0 font-mono fs-code tabular-nums text-muted-foreground/70">
					{formatElapsed(elapsed)}
				</span>
			)}
		</div>
	);
}
