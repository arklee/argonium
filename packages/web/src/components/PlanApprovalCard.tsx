import type { Interaction, InteractionResponse } from "@argonium/shared";
import {
	ArrowLeft,
	Check,
	Compass,
	FileText,
	Maximize2,
	MessageSquareText,
	Minimize2,
	PanelRightOpen,
	Play,
	Send,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useInteractionDraft, useReply } from "@/stores/interaction-drafts";
import { useSidePanel, type WorkspaceTab } from "@/stores/side-panel";

type PlanApproval = Extract<Interaction, { kind: "plan_approval" }>;
type DecisionProps = {
	sessionId: string;
	interaction: PlanApproval;
	onRespond: (response: InteractionResponse) => void;
};

function PlanActions({ sessionId, interaction, onRespond }: DecisionProps) {
	const { t } = useTranslation();
	const { draft, patch } = useInteractionDraft(sessionId, interaction);
	const feedback = draft.feedback ?? "";
	const input = useRef<HTMLTextAreaElement>(null);
	const send = () => onRespond({ plan: "revise", ...(feedback.trim() ? { feedback: feedback.trim() } : {}) });
	if (draft.revising)
		return (
			<div className="space-y-2">
				<Textarea
					ref={input}
					value={feedback}
					maxLength={20000}
					placeholder={t("planMode.feedbackPlaceholder")}
					aria-label={t("planMode.keepPlanning")}
					className="min-h-20 max-h-40 resize-none bg-background text-sm"
					onChange={(e) => patch({ feedback: e.target.value })}
					onKeyDown={(e) => {
						if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing && !e.repeat) {
							e.preventDefault();
							send();
						}
					}}
				/>
				<div className="flex justify-end gap-2">
					<Button variant="ghost" size="sm" onClick={() => patch({ revising: false })}>
						{t("common.cancel")}
					</Button>
					<Button size="sm" onClick={send}>
						<Send />
						{t("planMode.sendFeedback")}
					</Button>
				</div>
			</div>
		);
	return (
		<div className="flex flex-wrap items-center gap-1.5">
			<Button
				variant="ghost"
				size="sm"
				className="px-1.5"
				onClick={() => {
					patch({ revising: true });
					requestAnimationFrame(() => input.current?.focus());
				}}
			>
				<MessageSquareText />
				{t("planMode.keepPlanning")}
			</Button>
			<div className="flex-1" />
			<Button
				variant="outline"
				size="sm"
				title={t("planMode.freshHint")}
				onClick={() => onRespond({ plan: "implement_fresh" })}
			>
				{t("planMode.implementFresh")}
			</Button>
			<Button size="sm" title={t("planMode.implementHint")} onClick={() => onRespond({ plan: "implement" })}>
				<Play />
				{t("planMode.implement")}
			</Button>
		</div>
	);
}

export function PlanApprovalCard({ cwd, ...props }: DecisionProps & { cwd?: string }) {
	const { t } = useTranslation();
	const { interaction, sessionId } = props;
	const key = `plan:${interaction.id}`;
	const reviewing = useSidePanel((s) => s.open && s.selected === key);
	return (
		<div className="px-3 py-3 @min-[28rem]/request:px-4">
			<div className="flex items-center gap-2">
				<span className="min-w-0 flex-1 truncate text-sm font-semibold" title={interaction.title}>
					{interaction.title || t("planMode.proposedPlan")}
				</span>
				<Button
					variant="outline"
					size="sm"
					onClick={() => {
						const panel = useSidePanel.getState();
						if (reviewing) panel.setOpen(false);
						else panel.selectTab({ key, slot: "plan", plan: { sessionId, interaction } });
					}}
				>
					<PanelRightOpen />
					{t(reviewing ? "planMode.back" : "planMode.review")}
				</Button>
			</div>
			{!reviewing && (
				<>
					<div className="my-3 max-h-[min(23dvh,14rem)] overflow-auto overscroll-contain rounded-xl border border-border/70 bg-background/60 px-4 py-3 text-sm">
						<Markdown text={interaction.plan} cwd={cwd} />
					</div>
					<PlanActions {...props} />
				</>
			)}
		</div>
	);
}

/** Always review the submitted version. Opening an editable file is a separate, explicit action. */
export function PlanReview({
	plan,
	cwd,
	expanded,
	onExpand,
}: {
	plan: NonNullable<WorkspaceTab["plan"]>;
	cwd: string;
	expanded: boolean;
	onExpand: () => void;
}) {
	const { t } = useTranslation();
	const { sessionId, interaction } = plan;
	const files = useFileNavigation(cwd);
	const pending = useApp((s) => s.sessionStates[sessionId]?.pendingInteractions.find((i) => i.id === interaction.id));
	const result = useApp((s) => s.sessionStates[sessionId]?.tools[interaction.toolCallId]?.interactionResult);
	const live =
		pending?.kind === "plan_approval" &&
		pending.plan === interaction.plan &&
		pending.createdAt === interaction.createdAt;
	const { respond, disabled } = useReply(sessionId, interaction, cwd);
	const article = useRef<HTMLElement>(null);
	const [headings, setHeadings] = useState<HTMLElement[]>([]);
	useLayoutEffect(() => {
		const elements = article.current?.querySelectorAll<HTMLElement>("h1,h2,h3");
		setHeadings(Array.from(elements ?? []).filter((heading) => heading.textContent?.trim()));
	}, []);
	const toggle = expanded ? t("chat.reviewDock") : t("chat.reviewExpand");
	return (
		<div className="@container/plan flex min-h-0 flex-1 flex-col">
			<div
				data-tauri-drag-region={expanded ? "deep" : undefined}
				className={cn(
					"flex min-h-12 shrink-0 flex-wrap items-center gap-1.5 border-b px-3 py-2",
					expanded && "window-side-panel-header",
				)}
			>
				<Button
					size="xs"
					variant="ghost"
					className="@min-[42.5rem]/panels:hidden"
					onClick={() => useSidePanel.getState().setOpen(false)}
				>
					<ArrowLeft />
					{t("sidePanel.reviewChat")}
				</Button>
				<Compass className="size-4 shrink-0 text-primary" />
				<span className="min-w-0 flex-1 truncate text-[13px] font-medium">{t("planMode.submitted")}</span>
				<Button
					variant="ghost"
					size="sm"
					title={interaction.planPath}
					aria-label={t("planMode.openFile")}
					disabled={!files}
					onClick={() => files?.open({ target: interaction.planPath, relativeTo: cwd })}
				>
					<FileText />
					<span className="hidden @min-[26rem]/plan:inline">{t("planMode.openFile")}</span>
				</Button>
				<Button
					variant="outline"
					size="sm"
					title={toggle}
					aria-label={toggle}
					className="@max-[42.5rem]/panels:hidden"
					onClick={onExpand}
				>
					{expanded ? <Minimize2 /> : <Maximize2 />}
					<span className="hidden @min-[26rem]/plan:inline">{toggle}</span>
				</Button>
			</div>
			<div className="flex min-h-0 flex-1">
				{headings.length > 1 && (
					<nav
						aria-label={t("planMode.outline")}
						className="hidden w-[min(26%,16rem)] overflow-auto border-r p-3 @min-[46rem]/plan:block"
					>
						<p className="mb-2 px-2 pt-1 text-xs font-medium text-muted-foreground">{t("planMode.outline")}</p>
						{headings.map((heading, i) => (
							<button
								type="button"
								// biome-ignore lint/suspicious/noArrayIndexKey: the submitted document is immutable.
								key={i}
								className={cn(
									"block w-full truncate rounded-md px-2 py-1.5 text-left text-[13px] text-muted-foreground hover:bg-muted hover:text-foreground",
									heading.tagName === "H3" && "pl-5",
								)}
								title={heading.textContent ?? ""}
								onClick={() => heading.scrollIntoView({ block: "start" })}
							>
								{heading.textContent}
							</button>
						))}
					</nav>
				)}
				<div className="min-w-0 flex-1 overflow-auto bg-background scroll-pt-5">
					<article
						ref={article}
						className="mx-auto w-full max-w-[48rem] select-text px-5 py-6 text-sm leading-relaxed [overflow-wrap:anywhere] @min-[32rem]/plan:px-8"
					>
						{interaction.title && !/^#\s+/.test(interaction.plan.trimStart()) && (
							<h1 className="mb-5 text-xl font-semibold">{interaction.title}</h1>
						)}
						<Markdown text={interaction.plan} cwd={cwd} />
					</article>
				</div>
			</div>
			<div className="max-h-[45dvh] shrink-0 overflow-auto border-t p-3 @min-[32rem]/plan:px-5">
				{live ? (
					<fieldset disabled={disabled} className="min-w-0 disabled:opacity-60">
						<PlanActions sessionId={sessionId} interaction={interaction} onRespond={respond} />
					</fieldset>
				) : (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<Check className="size-4" />
						{result?.kind === "plan" ? t(`planMode.decisions.${result.decision}`) : t("planMode.inactive")}
					</div>
				)}
			</div>
		</div>
	);
}
