import type { Interaction, SessionState } from "@argonium/shared";
import {
	ChevronDown,
	ChevronLeft,
	ChevronRight,
	ChevronUp,
	Compass,
	MessageCircleQuestion,
	ShieldQuestion,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { InteractionCard } from "@/components/InteractionCard";
import { LoadingRing } from "@/components/LoadingRing";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { useReply } from "@/stores/interaction-drafts";
import { findToolCallBlock } from "@/tools";

/** Parent-owned requests can also be shown next to the originating call. */
export function PendingInteractions({
	session,
	child,
	compact,
}: {
	session: SessionState;
	child?: { id: string; transcript?: SessionState };
	compact?: boolean;
}) {
	const [selected, setSelected] = useState<string>();
	const pending = child
		? session.pendingInteractions.filter(
				(i) => i.subagent?.id === child.id && !child.transcript?.pendingInteractions.some((other) => other.id === i.id),
			)
		: session.pendingInteractions;
	const item = pending.find((i) => i.id === selected) ?? pending[0];
	if (!item) return null;
	const index = pending.indexOf(item);
	return (
		<div className={cn("min-w-0 shrink-0 pb-2", compact ? "w-full px-3" : "conversation-width")}>
			<Request
				key={JSON.stringify([session.sessionId, item.id, item.createdAt])}
				session={session}
				transcript={child?.transcript ?? session}
				interaction={item}
				count={pending.length}
				index={index}
				onMove={(dir) => setSelected(pending[(index + dir + pending.length) % pending.length]?.id)}
			/>
		</div>
	);
}

function Request({
	session,
	transcript,
	interaction,
	index,
	count,
	onMove,
}: {
	session: SessionState;
	transcript: SessionState;
	interaction: Interaction;
	index: number;
	count: number;
	onMove: (dir: number) => void;
}) {
	const { t } = useTranslation();
	const [collapsed, setCollapsed] = useState(false);
	const { respond, disabled, sending, page } = useReply(session.sessionId, interaction, session.cwd);
	const ask = interaction.kind === "ask",
		plan = interaction.kind === "plan_approval";
	const approval = interaction.kind === "tool_approval" || interaction.kind === "network_access";
	const Icon = ask ? MessageCircleQuestion : plan ? Compass : ShieldQuestion;
	const label = ask
		? t("ask.title")
		: plan
			? t("planMode.proposedPlan")
			: approval
				? t("approval.title")
				: t("approval.waiting");
	return (
		<div className="@container/request min-w-0 overflow-hidden rounded-2xl border border-border/90 bg-card shadow-sm">
			<div className={cn("flex items-center gap-1 px-3 py-1.5", !collapsed && "border-b border-border/60 bg-muted/30")}>
				<button
					type="button"
					className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-1 text-left text-sm font-medium outline-ring hover:text-primary"
					aria-expanded={!collapsed}
					onClick={() => setCollapsed(!collapsed)}
				>
					<Icon className={cn("size-4 shrink-0", approval ? "text-amber-600 dark:text-amber-400" : "text-primary")} />
					<span className="shrink-0">{label}</span>
					{collapsed && (
						<span className="truncate font-normal text-muted-foreground">
							{interaction.kind === "ask"
								? interaction.prompts[page]?.title
								: interaction.kind === "plan_approval"
									? interaction.title
									: interaction.kind === "tool_approval"
										? interaction.toolName
										: ""}
						</span>
					)}
					{sending && <LoadingRing className="size-3.5" label={t("common.loading")} />}
					{collapsed ? (
						<ChevronDown className="ml-auto size-3.5 text-muted-foreground" />
					) : (
						<ChevronUp className="ml-auto size-3.5 text-muted-foreground" />
					)}
				</button>
				{count > 1 && (
					<div className="ml-2 flex items-center gap-1 border-l pl-2">
						<Button variant="ghost" size="icon-xs" aria-label={t("approval.previous")} onClick={() => onMove(-1)}>
							<ChevronLeft />
						</Button>
						<span className="text-xs tabular-nums text-muted-foreground">
							{index + 1} / {count}
						</span>
						<Button variant="ghost" size="icon-xs" aria-label={t("approval.next")} onClick={() => onMove(1)}>
							<ChevronRight />
						</Button>
					</div>
				)}
			</div>
			<fieldset
				hidden={collapsed}
				disabled={disabled}
				inert={disabled}
				aria-busy={sending}
				className="max-h-[min(60dvh,36rem)] min-w-0 overflow-auto overscroll-contain disabled:opacity-60"
			>
				<InteractionCard
					sessionId={session.sessionId}
					interaction={interaction}
					toolCall={
						interaction.kind === "tool_approval"
							? findToolCallBlock(transcript.items, interaction.toolCallId)
							: undefined
					}
					onRespond={respond}
				/>
			</fieldset>
		</div>
	);
}
