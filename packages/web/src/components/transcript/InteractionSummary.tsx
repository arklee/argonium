import type { InteractionResult } from "@argonium/shared";
import { ChevronRight, Compass, MessageCircleQuestion } from "lucide-react";
import { useTranslation } from "react-i18next";

export function InteractionSummary({ result }: { result: InteractionResult }) {
	const { t } = useTranslation();
	if (result.kind === "plan")
		return (
			<div className="flex min-w-0 items-start gap-2 text-[13px] text-muted-foreground">
				<Compass className="mt-0.5 size-4 shrink-0 text-primary" />
				<div className="min-w-0 flex-1">
					<p>{t(`planMode.decisions.${result.decision}`)}</p>
					{result.feedback && (
						<p className="mt-1 select-text whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]">
							{result.feedback}
						</p>
					)}
				</div>
			</div>
		);
	return (
		<details className="group/ask text-[13px]">
			<summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-1 text-muted-foreground hover:text-foreground">
				<MessageCircleQuestion className="size-4 shrink-0 text-primary" />
				<span className="shrink-0">
					{result.cancelled ? t("ask.cancelled") : t("ask.answered", { count: result.questions.length })}
				</span>
				<span className="truncate text-foreground/80">
					{result.questions
						.map((q) => q.answer)
						.filter(Boolean)
						.join(" · ")}
				</span>
				<ChevronRight className="size-3.5 shrink-0 transition-transform group-open/ask:rotate-90" />
			</summary>
			<dl className="ml-2 mt-1 space-y-2 border-l pl-4 select-text whitespace-pre-wrap [overflow-wrap:anywhere]">
				{result.questions.map((question, i) => (
					// biome-ignore lint/suspicious/noArrayIndexKey: questions keep their submitted order.
					<div key={i}>
						<dt className="text-muted-foreground">{question.title}</dt>
						<dd>
							{question.answer}
							{question.notes && <p className="mt-0.5 text-muted-foreground">{question.notes}</p>}
						</dd>
					</div>
				))}
			</dl>
		</details>
	);
}
