import type { TodoSnapshot } from "@argonium/shared";
import { CheckCircle2, ChevronRight, Circle, CircleDot } from "lucide-react";
import { useTranslation } from "react-i18next";

/** Past task lists never bind to the live session's edit actions or running indicator. */
export function TaskHistory({ snapshot }: { snapshot: TodoSnapshot }) {
	const { t } = useTranslation();
	const done = snapshot.items.filter((item) => item.status === "completed").length;
	return (
		<details className="group my-2 rounded-xl border bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
			<summary className="flex cursor-pointer list-none items-center gap-2">
				<ChevronRight className="size-3.5 group-open:rotate-90" />
				{done === snapshot.items.length ? t("todo.completed") : t("todo.title")}
				<span className="tabular-nums">
					{t("todo.progress", { done: String(done), total: String(snapshot.items.length) })}
				</span>
			</summary>
			{snapshot.explanation && <p className="mt-2 [overflow-wrap:anywhere]">{snapshot.explanation}</p>}
			<ul className="mt-2 space-y-2">
				{snapshot.items.map(({ id, step, description, status }) => {
					const Icon = status === "completed" ? CheckCircle2 : status === "in_progress" ? CircleDot : Circle;
					return (
						<li key={id ?? step} className="flex gap-2 [overflow-wrap:anywhere]">
							<Icon
								className="mt-0.5 size-3.5 shrink-0"
								aria-label={t(status === "completed" ? "todo.done" : `todo.${status}`)}
							/>
							<div>
								<span className="text-foreground">{step}</span>
								{description && <p className="mt-1 whitespace-pre-wrap">{description}</p>}
							</div>
						</li>
					);
				})}
			</ul>
		</details>
	);
}
