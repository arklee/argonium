import type { Interaction, InteractionResponse } from "@argonium/shared";
import { Compass, FileText, Play, Sparkles } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useFileNavigation } from "@/gui/adapters/file-navigation";

type PlanApproval = Extract<Interaction, { kind: "plan_approval" }>;

/** `exit_plan_mode` waiting for the user (decisions D50): implement here, implement fresh, or keep planning. */
export function PlanApprovalCard({
	interaction,
	cwd,
	onRespond,
}: {
	interaction: PlanApproval;
	cwd?: string;
	onRespond: (response: InteractionResponse) => void;
}) {
	const { t } = useTranslation();
	const files = useFileNavigation();
	const [revising, setRevising] = useState(false);
	const [feedback, setFeedback] = useState("");

	const sendRevision = () => {
		const text = feedback.trim();
		onRespond({ plan: "revise", ...(text ? { feedback: text } : {}) });
	};

	return (
		<section aria-label={t("planMode.proposedPlan")} className="overflow-hidden rounded-xl border bg-card shadow-sm">
			<div className="flex items-center gap-2 border-b bg-muted/40 px-3.5 py-2">
				<Compass className="size-4 shrink-0 text-primary" />
				<span className="min-w-0 flex-1 truncate text-sm font-medium">
					{interaction.title || t("planMode.proposedPlan")}
				</span>
				<Button
					variant="ghost"
					size="xs"
					className="text-muted-foreground"
					title={interaction.planPath}
					disabled={!files}
					onClick={() => files?.open({ target: interaction.planPath, relativeTo: cwd })}
				>
					<FileText className="mr-1 size-3.5" />
					{t("planMode.openFile")}
				</Button>
			</div>
			<div className="max-h-[45vh] overflow-y-auto px-4 py-3 text-sm">
				<Markdown text={interaction.plan} cwd={cwd} />
			</div>
			{revising ? (
				<div className="space-y-2 border-t bg-muted/20 px-3.5 py-2.5">
					<Textarea
						autoFocus
						value={feedback}
						placeholder={t("planMode.feedbackPlaceholder")}
						className="min-h-16 text-sm"
						onChange={(e) => setFeedback(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
								e.preventDefault();
								sendRevision();
							}
						}}
					/>
					<div className="flex justify-end gap-2">
						<Button variant="ghost" size="sm" onClick={() => setRevising(false)}>
							{t("common.cancel")}
						</Button>
						<Button size="sm" onClick={sendRevision}>
							{t("planMode.sendFeedback")}
						</Button>
					</div>
				</div>
			) : (
				<div className="flex flex-wrap items-center gap-2 border-t bg-muted/20 px-3.5 py-2.5">
					<Button variant="ghost" size="sm" onClick={() => setRevising(true)}>
						{t("planMode.keepPlanning")}
					</Button>
					<div className="ml-auto flex items-center gap-2">
						<Button variant="outline" size="sm" onClick={() => onRespond({ plan: "implement_fresh" })}>
							<Sparkles className="mr-1.5 size-3.5" />
							{t("planMode.implementFresh")}
						</Button>
						<Button size="sm" autoFocus onClick={() => onRespond({ plan: "implement" })}>
							<Play className="mr-1.5 size-3.5" />
							{t("planMode.implement")}
						</Button>
					</div>
				</div>
			)}
		</section>
	);
}
