import type { AssistantBlock, Interaction, InteractionResponse } from "@argonium/shared";
import { ChevronDown, ExternalLink, ShieldAlert, ShieldCheck } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { DiffStat } from "@/components/DiffView";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { agentColor, agentColorText } from "@/lib/agent-color";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useRemoteEnvironmentName } from "@/stores/desktop";
import { useIsAdmin } from "@/stores/users";
import { displayFor, rendererFor, type ToolView } from "@/tools";
import { AskCard } from "./AskCard";
import { PlanApprovalCard } from "./PlanApprovalCard";
import { TuiCard } from "./TuiCard";

/** A pending request from the agent (tool approval or an extension dialog). Owned by the backend. */
export function InteractionCard({
	sessionId,
	interaction,
	toolCall,
	onRespond,
}: {
	sessionId: string;
	interaction: Interaction;
	/** For tool approvals: the call's transcript block, which carries its display. */
	toolCall?: Extract<AssistantBlock, { type: "toolCall" }>;
	onRespond: (response: InteractionResponse) => void;
}) {
	const remoteName = useRemoteEnvironmentName();
	const { t } = useTranslation();
	const [text, setText] = useState(interaction.kind === "editor" ? (interaction.prefill ?? "") : "");
	const subagentRecord = useApp((s) => {
		const id = interaction.subagent?.id;
		if (!id) return undefined;
		return s.sessionStates[sessionId]?.subagents?.find((r) => r.id === id);
	});
	const badgeBg = agentColor(subagentRecord?.agentColor);
	const sessionCwd = useApp((s) => s.sessionStates[sessionId]?.cwd);

	const secondsLeft = useCountdown(interaction);
	const frame = (title: string, body: ReactNode, actions: ReactNode) => (
		<div className="p-3 @min-[28rem]/request:px-4">
			<div className="mb-2.5 flex items-start gap-2 text-sm font-semibold">
				{interaction.kind === "tool_approval" && (interaction.unsandboxed || interaction.requestedMode) && (
					<ShieldAlert className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
				)}
				<span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{title}</span>
				{interaction.subagent && (
					<span
						className={cn(
							"shrink-0 rounded px-1.5 py-0.5 font-mono text-[11px] font-normal",
							!badgeBg && "bg-muted text-muted-foreground",
						)}
						style={badgeBg ? { backgroundColor: badgeBg, color: agentColorText(badgeBg) } : undefined}
						title={t("subagents.fromSubagent", { name: interaction.subagent.handle })}
					>
						@{interaction.subagent.handle}
					</span>
				)}
				{secondsLeft !== undefined && (
					<span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">
						{t("approval.expiresIn", { seconds: secondsLeft })}
					</span>
				)}
			</div>
			{body}
			<div className="mt-3 flex flex-wrap items-start justify-end gap-2">{actions}</div>
		</div>
	);

	switch (interaction.kind) {
		case "ask":
			return <AskCard sessionId={sessionId} interaction={interaction} onRespond={onRespond} />;
		case "tui":
			return <TuiCard sessionId={sessionId} interaction={interaction} />;
		case "plan_approval":
			return (
				<PlanApprovalCard sessionId={sessionId} interaction={interaction} cwd={sessionCwd} onRespond={onRespond} />
			);
		case "tool_approval": {
			const view: ToolView = {
				toolCallId: interaction.toolCallId,
				name: interaction.toolName,
				source: toolCall?.source,
				display: displayFor(interaction.toolName, interaction.args, interaction.display ?? toolCall?.display),
				args: interaction.args,
				children: [],
				renderChildren: () => null,
			};
			const renderer = rendererFor(view);
			const summary = renderer.summary?.(view) ?? view.display.summary ?? "";
			const file =
				view.display.kind === "file_change" && view.display.files.length === 1
					? view.display.files[0]?.path
					: undefined;
			const title = interaction.unsandboxed
				? t("approval.unsandboxedQuestion", { tool: interaction.toolName })
				: interaction.requestedMode
					? t("approval.escalatedQuestion", { tool: interaction.toolName, mode: interaction.requestedMode })
					: view.display.title === "send_input"
						? t("approval.stdinQuestion")
						: file && (view.display.title === "edit" || view.display.title === "write")
							? t(view.display.title === "edit" ? "approval.editFile" : "approval.writeFile", { path: file })
							: view.display.kind === "file_change" && (file || summary)
								? t("approval.questionWithSummary", { tool: interaction.toolName, summary: file || summary })
								: t("approval.question", { tool: interaction.toolName });
			const Preview = renderer.Preview;
			const workdir =
				(interaction.args as { workdir?: unknown } | null)?.workdir ??
				(view.display.kind === "shell" ? (view.display.cwd ?? sessionCwd) : undefined);
			return frame(
				title,
				<>
					{interaction.unsandboxed && (
						<p className="mb-2 rounded-lg bg-amber-500/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
							{t("approval.unsandboxedDescription")}
						</p>
					)}
					{typeof workdir === "string" && workdir && (
						<p className="mb-2 font-mono text-xs text-muted-foreground break-all">
							{t("approval.workdir", { path: workdir })}
						</p>
					)}
					{interaction.justification && (
						<p className="mb-2 text-sm text-muted-foreground break-words">
							{t("approval.justification", { reason: interaction.justification })}
						</p>
					)}
					{interaction.diffs?.length ? (
						<div className="mb-1.5 flex justify-between text-xs text-muted-foreground">
							<span>
								{t("approval.preview")} · {interaction.toolName}
							</span>
							<DiffStat diffs={interaction.diffs} />
						</div>
					) : null}
					<div className="argon-detail max-h-[min(25dvh,17rem)] overflow-auto rounded-lg border border-border/70 bg-background/75 p-2.5">
						{Preview ? (
							<Preview view={view} diffs={interaction.diffs} />
						) : (
							<pre className="font-mono text-xs whitespace-pre-wrap break-all">
								{summary || JSON.stringify(interaction.args, null, 2)}
							</pre>
						)}
					</div>
				</>,
				<ApprovalActions interaction={interaction} onRespond={onRespond} />,
			);
		}
		case "network_access": {
			const host =
				interaction.port && interaction.port !== 443 && interaction.port !== 80
					? `${interaction.host}:${interaction.port}`
					: interaction.host;
			return frame(
				t("approval.networkQuestion", { host }),
				<p className="text-sm text-muted-foreground">{t("approval.networkDescription")}</p>,
				<ApprovalActions interaction={interaction} onRespond={onRespond} />,
			);
		}
		case "confirm":
			return frame(
				interaction.title,
				<p className="text-sm whitespace-pre-wrap text-muted-foreground">{interaction.message}</p>,
				<>
					<Button variant="ghost" size="sm" onClick={() => onRespond({ confirmed: false })}>
						{t("common.no")}
					</Button>
					<Button size="sm" onClick={() => onRespond({ confirmed: true })}>
						{t("common.yes")}
					</Button>
				</>,
			);
		case "select":
			return frame(
				interaction.title,
				null,
				<>
					<Button variant="ghost" size="sm" onClick={() => onRespond({ cancelled: true })}>
						{t("common.cancel")}
					</Button>
					{interaction.options.map((option) => (
						<Button key={option} variant="outline" size="sm" onClick={() => onRespond({ value: option })}>
							{option}
						</Button>
					))}
				</>,
			);
		case "oauth":
			return frame(
				interaction.title,
				<div className="space-y-2 text-sm text-muted-foreground">
					<p>
						{remoteName
							? t("approval.redirectInstructionsRemote", { name: remoteName })
							: t("approval.redirectInstructions")}
					</p>
					<Textarea
						value={text}
						onChange={(e) => setText(e.target.value)}
						placeholder={t("approval.redirectPlaceholder")}
						className="min-h-12 font-mono text-xs"
					/>
				</div>,
				<>
					<Button variant="ghost" size="sm" onClick={() => onRespond({ cancelled: true })}>
						{t("common.cancel")}
					</Button>
					<Button variant="outline" size="sm" disabled={!text.trim()} onClick={() => onRespond({ value: text.trim() })}>
						{t("approval.submitUrl")}
					</Button>
					<Button size="sm" asChild>
						<a href={interaction.url} target="_blank" rel="noopener noreferrer">
							<ExternalLink />
							{t("common.openSignIn")}
						</a>
					</Button>
				</>,
			);
		case "input":
		case "editor":
			return frame(
				interaction.title,
				<Textarea
					value={text}
					onChange={(e) => setText(e.target.value)}
					placeholder={interaction.kind === "input" ? interaction.placeholder : undefined}
					className="min-h-20 font-mono text-sm"
				/>,
				<>
					<Button variant="ghost" size="sm" onClick={() => onRespond({ cancelled: true })}>
						{t("common.cancel")}
					</Button>
					<Button size="sm" onClick={() => onRespond({ value: text })}>
						{t("common.submit")}
					</Button>
				</>,
			);
	}
}

/**
 * Seconds until the backend answers the interaction with its default, for dialogs with a timeout.
 * Counted from when the card appeared, using the backend's own duration (expiresAt - createdAt), so a
 * remote backend's clock does not need to agree with this one.
 */
function useCountdown(interaction: Interaction): number | undefined {
	const duration = interaction.expiresAt === undefined ? undefined : interaction.expiresAt - interaction.createdAt;
	const [shownAt] = useState(() => Date.now());
	const [now, setNow] = useState(shownAt);
	useEffect(() => {
		if (duration === undefined) return;
		const timer = setInterval(() => setNow(Date.now()), 250);
		return () => clearInterval(timer);
	}, [duration]);
	if (duration === undefined) return undefined;
	return Math.max(0, Math.ceil((duration - (now - shownAt)) / 1000));
}

function ApprovalActions({
	interaction,
	onRespond,
}: {
	interaction: Extract<Interaction, { kind: "tool_approval" | "network_access" }>;
	onRespond: (response: InteractionResponse) => void;
}) {
	const { t } = useTranslation();
	const admin = useIsAdmin();
	const [more, setMore] = useState(false);
	const tool = interaction.kind === "tool_approval" ? interaction : undefined;
	const rule = tool?.suggestedRule;
	const scope =
		interaction.kind === "network_access"
			? interaction.host
			: rule?.command
				? t("approval.commandScope", { prefix: rule.command })
				: rule
					? t("approval.toolScope", { tool: rule.tool })
					: (tool?.sessionGrantLabel ?? t("approval.allowSession", { tool: interaction.toolName }));
	const permanent =
		admin && (interaction.kind === "network_access" || (!!rule && !tool?.unsandboxed && !tool?.requestedMode));
	return (
		<div className="w-full min-w-0 space-y-2">
			<div className="flex flex-wrap items-center gap-1.5">
				<Button variant="ghost" size="sm" onClick={() => onRespond({ decision: "deny" })}>
					{t("approval.deny")}
				</Button>
				<div className="flex-1" />
				{!tool?.onceOnly && (
					<Button variant="outline" size="sm" aria-expanded={more} onClick={() => setMore(!more)}>
						{t("approval.more")}
						<ChevronDown className={cn("size-3.5", more && "rotate-180")} />
					</Button>
				)}
				<Button size="sm" onClick={() => onRespond({ decision: "allow" })}>
					{t("approval.once")}
				</Button>
			</div>
			{!tool?.onceOnly && (
				<div hidden={!more} className="space-y-2 rounded-lg border bg-muted/30 p-2.5">
					<div className="flex items-start gap-1.5 text-xs leading-5">
						<ShieldCheck className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
						<span className="min-w-0 break-words" title={tool?.sessionGrantLabel}>
							{scope}
						</span>
					</div>
					<div className="flex flex-wrap justify-end gap-2">
						<Button size="sm" variant="outline" onClick={() => onRespond({ decision: "allow_session" })}>
							{t("approval.session")}
						</Button>
						{permanent && (
							<Button
								size="sm"
								variant="outline"
								onClick={() => onRespond({ decision: "allow_always", ...(rule ? { rule } : {}) })}
							>
								{t("approval.permanent")}
							</Button>
						)}
					</div>
					{permanent && (
						<p className="text-xs leading-5 text-muted-foreground">
							{t(tool ? "approval.ruleDescription" : "approval.hostRuleDescription")}
						</p>
					)}
				</div>
			)}
		</div>
	);
}
