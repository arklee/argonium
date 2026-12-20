import type { TurnDiff } from "@argonium/shared";
import { ChevronRight, CircleAlert, CircleStop, Clock, GitBranch, StepForward } from "lucide-react";
import { memo, type ReactNode, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Collapse } from "@/components/Collapse";
import { CopyButton, IconAction, RotateCcw } from "@/components/MessageActions";
import { TurnChangesCard } from "@/components/transcript/TurnChangesCard";
import { Button } from "@/components/ui/button";
import { humanizeError } from "@/lib/errors";
import { formatElapsed, formatNumber } from "@/lib/format";
import { turnChanges } from "@/lib/transcript/build";

import type { Tools, Turn } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import { useApp } from "@/stores/app";
import { useGitWorkspace } from "@/stores/git-workspace";
import { useSidePanel } from "@/stores/side-panel";

/** A command may write even when it fails. Offer inspection, not a claim that it changed a file. */
function WorkspaceChanges({ cwd, sessionId }: { cwd: string; sessionId: string }) {
	const { t } = useTranslation();
	const tabs = useSlot("sidePanel.tab");
	const current = useApp((s) => s.activeSessionId === sessionId && s.sessionStates[sessionId]?.cwd === cwd);
	if (!current || !tabs.some((tab) => tab.id === "git")) return null;
	return (
		<Button
			variant="ghost"
			size="xs"
			className="self-center text-muted-foreground"
			title={t("chat.workspaceScope")}
			aria-label={t("chat.workspaceScope")}
			onClick={() => {
				useGitWorkspace.getState().clearFileHistory(cwd);
				useSidePanel.getState().show("git");
			}}
		>
			<GitBranch />
			{t("sidePanel.changes")}
		</Button>
	);
}

/**
 * A failed request as one line in plain words ("Request failed: Rate limited · <provider's message>"), with
 * Continue / Regenerate beside it; the raw text is one click away (docs/transcript-redesign.md, P4).
 */
function RequestFailure({
	message,
	retry,
	continueTurn,
}: {
	message?: string;
	retry?: () => void;
	continueTurn?: () => void;
}) {
	const { t } = useTranslation();
	const [details, setDetails] = useState(false);
	const error = message ? humanizeError(message) : undefined;
	const showRaw = error !== undefined && error.raw.trim() !== error.message;
	return (
		<div className="mt-2 select-text text-sm">
			<div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
				<CircleAlert className="size-4 shrink-0 text-destructive" />
				<span className="font-medium">{t("chat.requestFailed")}</span>
				{error?.kind && <span>· {t(`chat.errorKind.${error.kind}`)}</span>}
				{error?.message && (
					<span className="min-w-0 truncate text-muted-foreground" title={error.message}>
						{error.kind ? `· ${error.message}` : error.message}
					</span>
				)}
				{showRaw && (
					<button
						type="button"
						onClick={() => setDetails(!details)}
						aria-expanded={details}
						className="inline-flex shrink-0 items-center gap-0.5 text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
					>
						{t("chat.errorDetails")}
						<ChevronRight className={cn("size-3.5 transition-transform", details && "rotate-90")} />
					</button>
				)}
			</div>
			{showRaw && (
				<Collapse open={details}>
					<pre className="mt-1.5 max-h-60 overflow-auto rounded-md bg-muted/40 px-3 py-2 font-mono fs-code whitespace-pre-wrap break-all">
						{error.raw}
					</pre>
				</Collapse>
			)}
			{(continueTurn || retry) && (
				<div className="mt-2 flex flex-wrap gap-2">
					{continueTurn && (
						<Button variant="outline" size="sm" title={t("chat.continueHint")} onClick={continueTurn}>
							<StepForward />
							{t("chat.continue")}
						</Button>
					)}
					{retry && (
						<Button variant={continueTurn ? "ghost" : "outline"} size="sm" onClick={retry}>
							<RotateCcw />
							{t("chat.regenerate")}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

/** Time and output speed of a finished turn. */
function TurnMeta({ turn, summarized }: { turn: Turn; summarized?: boolean }) {
	const { t } = useTranslation();
	const timing = turn;
	const last = turn.items.at(-1);
	const parts: ReactNode[] = [];

	if (!summarized && timing.workMs && timing.workMs >= 1000)
		parts.push(
			<span key="time" className="flex items-center gap-1">
				<Clock className="size-3" />
				{formatElapsed(timing.workMs)}
			</span>,
		);
	if (timing.tokensPerSecond)
		parts.push(
			<span key="speed">
				{t("chat.tokensPerSecond", {
					value: formatNumber(timing.tokensPerSecond, { maximumFractionDigits: timing.tokensPerSecond < 10 ? 1 : 0 }),
				})}
			</span>,
		);
	if (!parts.length) return null;
	return (
		<div
			className="ml-auto flex items-center gap-1.5 text-xs tabular-nums text-muted-foreground [&>*+*]:before:mr-1.5 [&>*+*]:before:opacity-50 [&>*+*]:before:content-['·']"
			title={last?.model ? [last.provider, last.model].filter(Boolean).join(" / ") : undefined}
		>
			{parts}
		</div>
	);
}

interface TurnFooterProps {
	summarized?: boolean;
	sessionId?: string;
	turn: Turn;
	tools: Tools;
	/** The backend's net file changes for this turn, when it reports them (turnDiffFor). */
	turnDiff?: TurnDiff;
	cwd?: string;
	/** The transcript's last turn: its actions show without hover. */
	last: boolean;
	regenerate?: () => void;
	/** Resume a failed or stopped last turn in place. */
	continueTurn?: () => void;
}

/** Under a turn that is not running: failure or stop notice, changed files, then actions and time. */
function TurnFooterView({
	sessionId,
	turn,
	tools,
	turnDiff,
	cwd,
	last,
	regenerate,
	continueTurn,
	summarized,
}: TurnFooterProps) {
	const { t } = useTranslation();
	const replies = turn.entries.flatMap((entry) => (entry.type === "reply" ? [entry] : []));
	const finals = replies.filter((reply) => reply.final);
	const text = (finals.length ? finals : replies).map((reply) => reply.text).join("\n\n");
	const failed = turn.status === "failed";
	const changes = useMemo(() => turnChanges(turn, tools, turnDiff, cwd), [turn, tools, turnDiff, cwd]);
	// turnTools includes Code Mode children and excludes other turns.
	const command = Object.values(tools).some(
		(tool) => tool.name === "bash" && (tool.status === "done" || tool.status === "error"),
	);
	return (
		<div className="group">
			{failed && <RequestFailure message={turn.errorMessage} retry={regenerate} continueTurn={continueTurn} />}
			{turn.status === "stopped" && (
				<div className="mt-1 flex items-center gap-1.5">
					<span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">
						<CircleStop className="size-3" />
						{t("chat.stopped")}
					</span>
					{continueTurn && (
						<Button variant="ghost" size="xs" title={t("chat.continueHint")} onClick={continueTurn}>
							<StepForward />
							{t("chat.continue")}
						</Button>
					)}
				</div>
			)}
			{changes.length > 0 && <TurnChangesCard sessionId={sessionId} turnId={turn.id} changes={changes} cwd={cwd} />}
			<div className="mt-1 flex min-h-7 flex-wrap items-center gap-0.5">
				<div
					className={cn(
						"flex gap-0.5 transition-opacity",
						!last && "opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100",
					)}
				>
					{text.trim() !== "" && <CopyButton text={text} />}
					{regenerate && !failed && <IconAction title={t("chat.regenerate")} icon={RotateCcw} onClick={regenerate} />}
					{command && cwd && sessionId && <WorkspaceChanges cwd={cwd} sessionId={sessionId} />}
				</div>
				<TurnMeta turn={turn} summarized={summarized} />
			</div>
		</div>
	);
}

export const TurnFooter = memo(
	TurnFooterView,
	(prev, next) =>
		prev.sessionId === next.sessionId &&
		prev.summarized === next.summarized &&
		prev.last === next.last &&
		prev.cwd === next.cwd &&
		prev.turnDiff === next.turnDiff &&
		prev.regenerate === next.regenerate &&
		prev.continueTurn === next.continueTurn &&
		prev.turn.status === next.turn.status &&
		prev.turn.items.length === next.turn.items.length &&
		prev.turn.items.every((item, i) => item === next.turn.items[i]) &&
		Object.keys(next.tools).length === Object.keys(prev.tools).length &&
		Object.keys(next.tools).every((key) => prev.tools[key] === next.tools[key]),
);
