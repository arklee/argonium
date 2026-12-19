import type { SessionScope } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { cn } from "cn";
import { Check, CheckCircle2, ChevronDown, ChevronRight, Circle, Loader2, X } from "lucide-react";
import { useState } from "react";
import { reportError } from "../common/report-error.ts";

export default function activate(host: BuiltinHost) {
	return host.gui.add("composer.status", {
		id: "todo",
		order: 10,
		component: ({ scope }) => <TodoBar host={host} scope={scope} />,
	});
}

interface TodoItem {
	step: string;
	status: "pending" | "in_progress" | "completed";
}

interface TodoState {
	items: TodoItem[];
	explanation?: string;
	actionRevision?: string;
}

function isTodo(value: unknown): value is TodoState {
	if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)) return false;
	return (
		(!("actionRevision" in value) || typeof value.actionRevision === "string") &&
		(!("explanation" in value) || value.explanation === undefined || typeof value.explanation === "string") &&
		value.items.every(
			(item) => item && typeof item.step === "string" && ["pending", "in_progress", "completed"].includes(item.status),
		)
	);
}

function TodoBar({ host, scope }: { host: BuiltinHost; scope: SessionScope }) {
	const t = host.gui.useT();
	const port = scope.extension!;
	const state = port.useState();
	const running = scope.useOwnerStatus() === "running";
	const [clearing, setClearing] = useState(false);
	const [expanded, setExpanded] = useState(false);

	if (!isTodo(state) || state.items.length === 0) return null;

	const items = state.items;
	const doneCount = items.filter((item) => item.status === "completed").length;
	const activeItem = items.find((item) => item.status === "in_progress");
	const allDone = doneCount === items.length;

	const dismiss = (event: React.MouseEvent) => {
		event.stopPropagation();
		if (clearing) return;
		setClearing(true);
		void port
			.call("clear", state.actionRevision === undefined ? {} : { expectedRevision: state.actionRevision })
			.catch((error) => reportError(host, t, scope, error))
			.finally(() => setClearing(false));
	};

	return (
		<div className="mb-2 overflow-hidden rounded-xl border bg-muted/40 text-xs">
			<div className="flex items-center gap-2 px-3 py-1.5">
				<button
					type="button"
					onClick={() => setExpanded((v) => !v)}
					aria-expanded={expanded}
					aria-label={expanded ? t("todo.collapse") : t("todo.expand")}
					className="flex min-w-0 flex-1 items-center gap-2 text-left"
				>
					{expanded ? (
						<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
					) : (
						<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
					)}
					{allDone ? (
						<CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
					) : activeItem ? (
						<Loader2 className={cn("size-3.5 shrink-0 text-primary", running && "animate-spin")} />
					) : (
						<Circle className="size-3.5 shrink-0 text-muted-foreground" />
					)}
					<span className="shrink-0 font-medium tabular-nums text-foreground">
						{t("todo.progress", { done: String(doneCount), total: String(items.length) })}
					</span>
					<span className="min-w-0 flex-1 truncate text-muted-foreground">
						{allDone
							? t("todo.completed")
							: (activeItem?.step ?? items.find((i) => i.status === "pending")?.step ?? "")}
					</span>
				</button>
				{allDone && (
					<button
						type="button"
						onClick={dismiss}
						disabled={clearing || scope.owner.readOnly}
						title={t("todo.clear")}
						aria-label={t("todo.clear")}
						className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
					>
						<X className="size-3.5" />
					</button>
				)}
			</div>
			{expanded && (
				<div className="max-h-[min(16rem,35vh)] space-y-1 overflow-y-auto overscroll-contain border-t bg-background/50 px-3 py-2 [overflow-wrap:anywhere]">
					{state.explanation && <p className="mb-1.5 text-[11px] text-muted-foreground">{state.explanation}</p>}
					{items.map((item, idx) => (
						<div
							// biome-ignore lint/suspicious/noArrayIndexKey: todo items are positional within a snapshot
							key={idx}
							className={cn(
								"flex items-start gap-2 leading-snug",
								item.status === "completed" && "text-muted-foreground line-through",
								item.status === "in_progress" && "font-medium text-foreground",
								item.status === "pending" && "text-muted-foreground",
							)}
						>
							<span className="mt-0.5 shrink-0">
								{item.status === "completed" ? (
									<Check className="size-3 text-emerald-500" />
								) : item.status === "in_progress" ? (
									<Loader2 className={cn("size-3 text-primary", running && "animate-spin")} />
								) : (
									<Circle className="size-3 text-muted-foreground/60" />
								)}
							</span>
							<span className="min-w-0 flex-1">{item.step}</span>
						</div>
					))}
				</div>
			)}
		</div>
	);
}
