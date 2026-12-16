import type { AssistantBlock, Interaction, InteractionResponse } from "@argonium/shared";
import { ExternalLink, ShieldQuestion } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { agentColor, agentColorText } from "@/lib/agent-color";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useRemoteEnvironmentName } from "@/stores/desktop";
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
		<div className="rounded-xl border bg-card p-3 shadow-sm">
			<div className="mb-2 flex items-center gap-2 text-sm font-medium">
				<ShieldQuestion className="size-4 text-amber-600 dark:text-amber-400" />
				<span className="min-w-0 flex-1 whitespace-pre-wrap">{title}</span>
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
			<div className="mt-3 flex items-start justify-end gap-2">{actions}</div>
		</div>
	);

	const approvalActions = ({
		toolName,
		suggestedRule: rule,
		sessionGrantLabel,
		onceOnly,
		unsandboxed,
	}: Extract<Interaction, { kind: "tool_approval" }>) => (
		<>
			<Button variant="ghost" size="sm" onClick={() => onRespond({ decision: "deny" })}>
				{t("approval.deny")}
			</Button>
			<div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
				{!onceOnly && !unsandboxed && rule && (
					<Button
						variant="ghost"
						size="sm"
						title={t("approval.ruleDescription")}
						onClick={() => onRespond({ decision: "allow_always", rule })}
					>
						<Trans
							t={t}
							i18nKey="approval.alwaysAllow"
							shouldUnescape
							tOptions={{ interpolation: { escapeValue: true } }}
							values={{ rule: rule.command ?? rule.tool }}
							components={{ rule: <code className="font-mono text-xs" /> }}
						/>
					</Button>
				)}
				{!onceOnly && (
					<Button variant="outline" size="sm" onClick={() => onRespond({ decision: "allow_session" })}>
						{sessionGrantLabel ?? t("approval.allowSession", { tool: toolName })}
					</Button>
				)}
				<Button size="sm" onClick={() => onRespond({ decision: "allow" })} autoFocus>
					{t("approval.allow")}
				</Button>
			</div>
		</>
	);

	switch (interaction.kind) {
		case "ask":
			return <AskCard interaction={interaction} onRespond={onRespond} />;
		case "tui":
			return <TuiCard sessionId={sessionId} interaction={interaction} />;
		case "plan_approval":
			return <PlanApprovalCard interaction={interaction} cwd={sessionCwd} onRespond={onRespond} />;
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
			// The path belongs in the question for file changes; other previews show the call themselves.
			const title = interaction.unsandboxed
				? t("approval.unsandboxedQuestion", { tool: interaction.toolName })
				: interaction.requestedMode
					? t("approval.escalatedQuestion", { tool: interaction.toolName, mode: interaction.requestedMode })
					: view.display.title === "send_input"
						? t("approval.stdinQuestion")
						: view.display.kind === "file_change" && summary
							? t("approval.questionWithSummary", { tool: interaction.toolName, summary })
							: t("approval.question", { tool: interaction.toolName });
			const Preview = renderer.Preview;
			const workdir = (interaction.args as { workdir?: unknown } | null)?.workdir;
			return frame(
				title,
				<>
					{interaction.unsandboxed && (
						<p className="mb-2 text-sm text-muted-foreground">{t("approval.unsandboxedDescription")}</p>
					)}
					{typeof workdir === "string" && workdir && (
						<p className="mb-2 text-sm break-all">{t("approval.workdir", { path: workdir })}</p>
					)}
					{interaction.justification && (
						<p className="mb-2 text-sm text-muted-foreground">
							{t("approval.justification", { reason: interaction.justification })}
						</p>
					)}
					<div className="argon-detail max-h-80 overflow-auto rounded-md bg-muted p-2">
						{Preview ? (
							<Preview view={view} diffs={interaction.diffs} />
						) : (
							<pre className="font-mono text-xs whitespace-pre-wrap break-all">
								{summary || JSON.stringify(interaction.args, null, 2)}
							</pre>
						)}
					</div>
				</>,
				approvalActions(interaction),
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
				<>
					<Button variant="ghost" size="sm" onClick={() => onRespond({ decision: "deny" })}>
						{t("approval.deny")}
					</Button>
					<div className="flex min-w-0 flex-1 flex-wrap items-center justify-end gap-2">
						<Button
							variant="ghost"
							size="sm"
							title={t("approval.hostRuleDescription")}
							onClick={() => onRespond({ decision: "allow_always" })}
						>
							<Trans
								t={t}
								i18nKey="approval.alwaysAllow"
								shouldUnescape
								tOptions={{ interpolation: { escapeValue: true } }}
								values={{ rule: interaction.host }}
								components={{ rule: <code className="font-mono text-xs" /> }}
							/>
						</Button>
						<Button variant="outline" size="sm" onClick={() => onRespond({ decision: "allow_session" })}>
							{t("approval.allowHostSession")}
						</Button>
						<Button size="sm" onClick={() => onRespond({ decision: "allow" })} autoFocus>
							{t("approval.allow")}
						</Button>
					</div>
				</>,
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
					<Button size="sm" onClick={() => onRespond({ confirmed: true })} autoFocus>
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
					<Button size="sm" asChild autoFocus>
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
					autoFocus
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
