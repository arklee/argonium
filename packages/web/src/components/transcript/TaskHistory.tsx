import type { TodoSnapshot } from "@argonium/shared";
import { CheckCircle2, Circle, CircleAlert, CircleDashed, PauseCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";

/** Past task lists never bind to the live session's edit actions or running indicator. */
export function TaskHistory({ snapshot }: { snapshot: TodoSnapshot }) {
	const { t } = useTranslation();
	return (
		<div className="my-2 rounded-xl border border-border/60 px-3 py-2 text-xs text-muted-foreground">
			{snapshot.explanation && <p className="mt-2 [overflow-wrap:anywhere]">{snapshot.explanation}</p>}
			<ul className="mt-2 space-y-2">
				{snapshot.items.map(({ id, step, description, status }) => {
					const Icon = {
						completed: CheckCircle2,
						in_progress: PauseCircle,
						pending: Circle,
						failed: CircleAlert,
						skipped: CircleDashed,
					}[status];
					return (
						<li
							key={id ?? step}
							className={cn("flex gap-2 [overflow-wrap:anywhere]", status === "failed" && "text-destructive")}
						>
							<Icon
								className="mt-0.5 size-3.5 shrink-0"
								aria-label={t(
									status === "completed"
										? "todo.done"
										: status === "in_progress"
											? "todo.unfinished"
											: `todo.${status}`,
								)}
							/>
							<div>
								<span
									className={cn(
										(status === "completed" || status === "skipped") && "line-through",
										status === "skipped" && "decoration-dashed",
									)}
								>
									{step}
								</span>
								{description && <p className="mt-1 whitespace-pre-wrap">{description}</p>}
							</div>
						</li>
					);
				})}
			</ul>
		</div>
	);
}
