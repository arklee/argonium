import { TerminalLg } from "@openai/apps-sdk-ui/components/Icon";
import { ArrowUpRight, ChevronRight, ShieldAlert, X } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Collapse } from "@/components/Collapse";
import type { Glyph } from "@/components/IconSwap";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

export function CommandDock({
	label,
	warning,
	onOpenTasks,
	children,
}: {
	label: string;
	warning?: string;
	onOpenTasks?: () => void;
	children: () => ReactNode;
}) {
	const { t } = useTranslation();
	return (
		<div className="mb-2 overflow-hidden rounded-xl border bg-muted/30 text-xs">
			<TaskDisclosure
				label={warning ?? label}
				warning={!!warning}
				icon={warning ? ShieldAlert : TerminalLg}
				panelTitle={t("jobs.title")}
				onOpenTasks={onOpenTasks}
				listClassName="max-h-[min(9rem,22dvh)]"
			>
				{children}
			</TaskDisclosure>
		</div>
	);
}

/** One line per batch. Only mount the individual rows and their timers on demand. */
export function TaskDisclosure({
	label,
	warning,
	icon: Icon,
	panelTitle,
	onOpenTasks,
	listClassName,
	children,
}: {
	label: string;
	warning?: boolean;
	icon: Glyph;
	panelTitle: string;
	onOpenTasks?: () => void;
	listClassName: string;
	children: () => ReactNode;
}) {
	const [open, setOpen] = useState(false);
	return (
		<>
			<div
				className={cn(
					"flex items-center text-muted-foreground",
					warning && "bg-amber-500/10 text-amber-800 dark:text-amber-300",
				)}
			>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen(!open)}
					className="flex h-7 min-w-0 flex-1 items-center gap-2 px-2.5 text-left hover:bg-muted/60"
				>
					<Icon aria-hidden="true" className="size-3.5 shrink-0" />
					<span role={warning ? "status" : undefined} className="truncate tabular-nums" title={label}>
						{label}
					</span>
					<ChevronRight className={cn("ml-auto size-3.5 shrink-0 transition-transform", open && "rotate-90")} />
				</button>
				{onOpenTasks && (
					<Button
						variant="ghost"
						size="icon-xs"
						className="mr-1"
						title={panelTitle}
						aria-label={panelTitle}
						onClick={onOpenTasks}
					>
						<ArrowUpRight />
					</Button>
				)}
			</div>
			<Collapse open={open} className={cn("divide-y overflow-y-auto overscroll-contain border-t", listClassName)}>
				{children}
			</Collapse>
		</>
	);
}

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
	const liveKey = live.map((item) => item.id).join("\0");
	const recent = items.filter((item) => !active(item) && deadlines.has(item.id));
	useEffect(() => {
		const ids = new Set(liveKey ? liveKey.split("\0") : []);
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
	}, [deadlines, liveKey]);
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
