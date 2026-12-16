import type { GuiHost, SessionScope } from "@argonium/gui-sdk";
import { cn } from "cn";
import { Check, CheckCircle2, ChevronDown, Gauge, Pause, Pencil, Play, RotateCcw, Target, X } from "lucide-react";
import { useState } from "react";
import { reportError } from "../common/report-error.ts";

export default function activate(host: GuiHost) {
	const disposeStatus = host.gui.add("composer.status", {
		id: "goal",
		order: 5,
		component: ({ scope }) => <GoalBar host={host} scope={scope} />,
	});
	const disposeMenu = host.gui.add("composer.menu", {
		id: "goal",
		order: 10,
		useMenuItem: (scope) => {
			const t = host.gui.useT();
			if (scope.owner.readOnly) return null;
			return { label: t("goal.menu.label"), description: t("goal.menu.description"), icon: "target", command: "goal" };
		},
	});
	return () => {
		disposeMenu();
		disposeStatus();
	};
}

const statuses = ["active", "paused", "blocked", "complete", "budget_limited", "turn_limited"] as const;
interface Goal {
	actionRevision?: string;
	liveEdit?: boolean;
	stopReason?: string;
	elapsedMs?: number;
	objective: string;
	status: (typeof statuses)[number];
	turns: number;
	tokens: number;
	budget?: number;
}
function isGoal(value: unknown): value is Goal {
	if (!value || typeof value !== "object") return false;
	const goal = value as Partial<Goal>;
	return (
		typeof goal.objective === "string" &&
		statuses.some((status) => status === goal.status) &&
		Number.isFinite(goal.turns) &&
		Number.isFinite(goal.tokens) &&
		(goal.budget === undefined || Number.isFinite(goal.budget))
	);
}

type GoalAction = "resume" | "pause" | "edit" | "clear" | "complete" | "budget" | "reopen";

function GoalBar({ host, scope }: { host: GuiHost; scope: SessionScope }) {
	const t = host.gui.useT();
	const goal = scope.extension!.useState();
	const busy = scope.useOwnerStatus() !== "idle";
	const [expanded, setExpanded] = useState(false);
	if (!isGoal(goal)) return null;
	const active = goal.status === "active";
	const done = goal.status === "complete";
	const overBudget = goal.budget !== undefined && goal.tokens >= goal.budget;
	const resumable = !active && (!done || goal.liveEdit === true);
	const seconds = Math.floor((goal.elapsedMs ?? 0) / 1000);
	const elapsed = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
	const { actionRevision } = goal;
	const runAction = async (command: GoalAction, expectedRevision: string) => {
		try {
			if (command === "edit") {
				const next = await host.gui.dialogs?.prompt(scope, {
					title: t("goal.actions.edit"),
					defaultValue: goal.objective,
					multiline: true,
				});
				if (scope.signal.aborted || next === undefined) return;
				const trimmed = next.trim();
				if (!trimmed || trimmed === goal.objective) return;
				await scope.extension!.call("edit", { objective: trimmed, expectedRevision });
				return;
			}
			if (command === "budget") {
				const used = goal.tokens.toLocaleString();
				const answer = await host.gui.dialogs?.prompt(scope, {
					title: t("goal.actions.budget"),
					description: t("goal.budgetHint", { used }),
					defaultValue: goal.budget?.toString(),
					submitLabel: t("goal.actions.resume"),
				});
				if (scope.signal.aborted || answer === undefined) return;
				const budget = Number(answer.trim());
				if (!/^[0-9]+$/.test(answer.trim()) || !Number.isSafeInteger(budget) || budget <= goal.tokens)
					return host.notify("error", t("goal.invalidBudget", { used }));
				await scope.extension!.call("resume", { budget, expectedRevision });
				return;
			}
			await scope.extension!.call(command === "reopen" ? "resume" : command, { expectedRevision });
		} catch (error) {
			reportError(host, t, scope, error);
		}
	};
	// Older backends publish goal state but have no RPC handler. Keep the status and details readable.
	const action = (command: GoalAction, Icon: typeof Play, label?: string) =>
		typeof actionRevision === "string" && (
			<button
				type="button"
				title={t(`goal.actions.${command}`)}
				aria-label={t(`goal.actions.${command}`)}
				className="inline-flex shrink-0 items-center gap-1 rounded-md p-1 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
				disabled={scope.owner.readOnly || (busy && !active)}
				onClick={() => void runAction(command, actionRevision)}
			>
				<Icon className="size-3.5" />
				{label}
			</button>
		);
	return (
		<div className="mb-2 rounded-xl border bg-muted/40 text-xs">
			<div className="flex items-center gap-1 px-2 py-1">
				<button
					type="button"
					className="flex min-w-0 flex-1 items-center gap-2 p-1 text-left"
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
				>
					{done ? (
						<CheckCircle2 className="size-4 shrink-0 text-emerald-500" />
					) : (
						<Target className={cn("size-4 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
					)}
					<span className="shrink-0 font-medium">{t(`goal.status.${goal.status}`)}</span>
					<span className="flex-1 truncate text-muted-foreground">{goal.objective}</span>
					<ChevronDown className={cn("size-3.5 shrink-0 text-muted-foreground", expanded && "rotate-180")} />
				</button>
				{active && action("pause", Pause)}
				{resumable &&
					!overBudget &&
					(done ? action("reopen", RotateCcw) : action("resume", Play, t("goal.actions.resume")))}
				{resumable && overBudget && host.gui.dialogs && action("budget", Gauge, t("goal.raiseBudget"))}
				{((!active && !done) || goal.liveEdit === true) && host.gui.dialogs && action("edit", Pencil)}
				{done && action("clear", X)}
			</div>
			{goal.stopReason && (expanded || goal.stopReason !== "stopped") && (
				<p className="px-3 pb-2 text-muted-foreground">{t(`goal.reason.${goal.stopReason}`)}</p>
			)}
			{expanded && (
				<div className="border-t px-3 py-2">
					<p className="max-h-32 overflow-auto whitespace-pre-wrap break-words">{goal.objective}</p>
					<div className="mt-1 flex items-center gap-1 text-muted-foreground">
						<span className="flex-1 tabular-nums">
							{t("goal.usage", {
								turns: String(goal.turns),
								tokens: goal.tokens.toLocaleString() + (goal.budget ? ` / ${goal.budget.toLocaleString()}` : ""),
							})}
							{Number.isFinite(goal.elapsedMs) && ` · ${t("goal.elapsed", { elapsed })}`}
						</span>
						{resumable && !overBudget && host.gui.dialogs && action("budget", Gauge)}
						{!done && action("complete", Check)}
						{!done && action("clear", X)}
					</div>
					{overBudget && resumable && <p className="mt-1 text-muted-foreground">{t("goal.increase")}</p>}
				</div>
			)}
		</div>
	);
}
