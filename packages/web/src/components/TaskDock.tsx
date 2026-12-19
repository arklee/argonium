import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";

// Only linger after a live → finished transition in this composer. Never replay the
// session's history on open, and don't compare a remote gateway's clock with ours.
export function taskDeadlines(previous: Map<string, number>, live: Set<string>, now: number) {
	const next = new Map<string, number>();
	for (const id of live) next.set(id, Infinity);
	for (const [id, until] of previous) {
		if (!live.has(id) && until > now) next.set(id, until === Infinity ? now + 15_000 : until);
	}
	return next.size === previous.size && [...next].every(([id, until]) => previous.get(id) === until) ? previous : next;
}

export function useDockTasks<T extends { id: string }>(items: readonly T[], active: (item: T) => boolean) {
	const [deadlines, setDeadlines] = useState(() => new Map<string, number>());
	const live = items.filter(active);
	const recent = items.filter((item) => !active(item) && deadlines.has(item.id));
	useEffect(() => {
		const ids = new Set(live.map((item) => item.id));
		const now = Date.now();
		const next = taskDeadlines(deadlines, ids, now);
		if (next !== deadlines) {
			setDeadlines(next);
			return;
		}
		const first = Math.min(...next.values());
		if (first === Infinity) return;
		const timer = setTimeout(() => setDeadlines((prev) => taskDeadlines(prev, ids, Date.now())), first - now);
		return () => clearTimeout(timer);
	}, [deadlines, live]);
	function dismiss(id: string) {
		setDeadlines((prev) => {
			const next = new Map(prev);
			next.delete(id);
			return next;
		});
	}
	return { live, recent, dismiss };
}

export function DismissTask({ onClick }: { onClick: () => void }) {
	const { t } = useTranslation();
	return (
		<Button
			type="button"
			variant="ghost"
			size="icon-xs"
			className="shrink-0 text-muted-foreground"
			title={t("jobs.dismiss")}
			aria-label={t("jobs.dismiss")}
			onClick={onClick}
		>
			<X className="size-3.5" />
		</Button>
	);
}
