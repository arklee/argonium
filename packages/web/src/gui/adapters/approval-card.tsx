import type { ApprovalCardProps } from "@argonium/gui-sdk";
import type { Interaction, InteractionResponse } from "@argonium/shared";
import { ExternalLink, ShieldQuestion } from "lucide-react";
import { type MouseEvent, useContext, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { holdSessionView, useApp } from "@/stores/app";
import { displayFor, rendererFor, type ToolView } from "@/tools";
import { OverlayContext, openListedSession } from "../surfaces/overlay";

/**
 * Compact approval for overlays (D59). The host renders and answers; a plugin only places it. Only ordinary
 * tool approvals and network access can be answered here, one at a time, with a short arming delay and
 * only from trusted clicks. Everything else (asks, plans, dialogs, sandbox escapes, escalation, "always
 * allow") opens the session in the main window instead.
 */

/** Clicks this soon after a request appears are ignored: the card may have popped up under the pointer. */
export const ARM_MS = 500;

type Answerable = Extract<Interaction, { kind: "tool_approval" | "network_access" }>;

export function answerable(interaction: Interaction): interaction is Answerable {
	if (interaction.kind === "network_access") return true;
	return interaction.kind === "tool_approval" && !interaction.unsandboxed && !interaction.requestedMode;
}

function useHeld(sessionId: string) {
	const [failed, setFailed] = useState(false);
	useEffect(() => {
		let release: (() => void) | undefined;
		let live = true;
		setFailed(false);
		holdSessionView(sessionId).then(
			(done) => {
				if (live) release = done;
				else done();
			},
			() => live && setFailed(true),
		);
		return () => {
			live = false;
			release?.();
		};
	}, [sessionId]);
	return failed;
}

export function ApprovalCard({ sessionId, onDone }: ApprovalCardProps) {
	const { t } = useTranslation();
	const overlay = useContext(OverlayContext);
	const failed = useHeld(sessionId);
	const pending = useApp((s) => s.sessionStates[sessionId]?.pendingInteractions);
	const writable = useApp(
		(s) => s.connection?.status === "connected" && !s.syncingSessions[sessionId] && !s.unloadedSessions[sessionId],
	);
	const respond = useApp((s) => s.respond);
	const [busy, setBusy] = useState(false);
	const interaction = pending?.[0];
	const [armedFor, setArmedFor] = useState<string>();
	const done = useRef(onDone);
	done.current = onDone;

	useEffect(() => {
		if (!interaction) return;
		setArmedFor(undefined);
		const timer = setTimeout(() => setArmedFor(interaction.id), ARM_MS);
		return () => clearTimeout(timer);
	}, [interaction]);

	// Answered here or elsewhere: tell the placer once nothing is left.
	const hadOne = useRef(false);
	useEffect(() => {
		if (interaction) hadOne.current = true;
		else if (hadOne.current && pending) done.current?.();
	}, [interaction, pending]);

	const open = () => (overlay ? overlay.openSession(sessionId) : openListedSession(sessionId));

	if (!interaction) {
		if (!failed && !pending) return <p className="px-3 py-2 text-xs text-muted-foreground">{t("common.loading")}</p>;
		return (
			<div className="flex items-center justify-between gap-2 px-3 py-2">
				<span className="text-xs text-muted-foreground">
					{failed ? t("overlayApproval.unavailable") : t("overlayApproval.nothing")}
				</span>
				<Button size="xs" variant="ghost" onClick={open}>
					<ExternalLink className="size-3" />
					{t("overlayApproval.open")}
				</Button>
			</div>
		);
	}

	const armed = armedFor === interaction.id && writable && !busy;
	const answer = (response: InteractionResponse) => (event: MouseEvent) => {
		// Only a real click by the user answers, never a synthetic event from a plugin.
		if (!event.nativeEvent.isTrusted || !armed) return;
		setBusy(true);
		void respond(interaction.id, response, sessionId).finally(() => setBusy(false));
	};

	const count = pending.length > 1 ? `1/${pending.length}` : undefined;
	let title: string;
	let detail: string | undefined;
	if (interaction.kind === "network_access") {
		const port = interaction.port && interaction.port !== 443 && interaction.port !== 80 ? `:${interaction.port}` : "";
		title = t("approval.networkQuestion", { host: `${interaction.host}${port}` });
	} else if (interaction.kind === "tool_approval") {
		title = t("approval.question", { tool: interaction.toolName });
		detail = toolSummary(interaction);
	} else {
		title = t(`overlayApproval.kinds.${kindKey(interaction.kind)}`);
	}

	return (
		<div className="px-3 py-2">
			<div className="flex items-start gap-2">
				<ShieldQuestion className="mt-0.5 size-4 shrink-0 text-amber-600 dark:text-amber-400" />
				<div className="min-w-0 flex-1">
					<div className="text-sm font-medium break-words">{title}</div>
					{detail && (
						<pre className="mt-1 max-h-20 overflow-hidden rounded bg-muted px-1.5 py-1 font-mono text-[11px] whitespace-pre-wrap break-all text-muted-foreground">
							{detail}
						</pre>
					)}
					{interaction.kind === "tool_approval" && (interaction.unsandboxed || interaction.requestedMode) && (
						<p className="mt-1 text-xs text-muted-foreground">{t("overlayApproval.riskier")}</p>
					)}
				</div>
				{count && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{count}</span>}
			</div>
			<div className="mt-2 flex flex-wrap justify-end gap-1.5">
				{answerable(interaction) ? (
					<>
						<Button size="xs" variant="ghost" disabled={!armed} onClick={answer({ decision: "deny" })}>
							{t("approval.deny")}
						</Button>
						{(interaction.kind === "network_access" || !interaction.onceOnly) && (
							<Button
								size="xs"
								variant="outline"
								disabled={!armed}
								// The backend's label names what is granted (a folder, a tool); too long for the button.
								title={interaction.kind === "tool_approval" ? interaction.sessionGrantLabel : undefined}
								onClick={answer({ decision: "allow_session" })}
							>
								{t("overlayApproval.allowSession")}
							</Button>
						)}
						<Button size="xs" disabled={!armed} onClick={answer({ decision: "allow" })}>
							{t("approval.allow")}
						</Button>
					</>
				) : (
					<Button size="xs" variant="outline" onClick={open}>
						<ExternalLink className="size-3" />
						{t("overlayApproval.open")}
					</Button>
				)}
			</div>
		</div>
	);
}

function kindKey(kind: Interaction["kind"]) {
	switch (kind) {
		case "ask":
		case "plan_approval":
		case "oauth":
		case "tool_approval":
			return kind;
		default:
			return "other";
	}
}

/** One or two lines: the command, the file, or the tool's own summary. */
function toolSummary(interaction: Extract<Interaction, { kind: "tool_approval" }>) {
	const view: ToolView = {
		toolCallId: interaction.toolCallId,
		name: interaction.toolName,
		display: displayFor(interaction.toolName, interaction.args, interaction.display),
		args: interaction.args,
		children: [],
		renderChildren: () => null,
	};
	let summary = "";
	try {
		summary = rendererFor(view).summary?.(view) ?? view.display.summary ?? "";
	} catch {
		/* Fall back to the diff count below. */
	}
	const diffs = interaction.diffs ?? [];
	if (diffs.length) {
		let added = 0;
		let removed = 0;
		for (const diff of diffs)
			for (const line of diff.diff.split("\n")) {
				if (line.startsWith("+")) added++;
				else if (line.startsWith("-")) removed++;
			}
		if (added || removed) summary = `${summary}${summary ? "  " : ""}+${added} −${removed}`;
	}
	return summary.split("\n").slice(0, 3).join("\n").slice(0, 300) || undefined;
}
