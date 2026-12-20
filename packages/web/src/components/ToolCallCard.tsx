import type { ExecProcess, ToolCallState, ToolDisplay } from "@argonium/shared";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Collapse } from "@/components/Collapse";
import { DiffStat } from "@/components/DiffView";
import { OpenFileButton } from "@/components/FileLink";
import { CopyButton } from "@/components/MessageActions";
import { RenderBoundary } from "@/components/RenderBoundary";
import { CallIcon, type CallState, useToolVerb } from "@/components/ToolSummary";
import { JobEvidence } from "@/components/transcript/JobNotice";
import { PROCESS_DETAIL, PROCESS_ROW, PROCESS_ROW_HOVER, processChevron } from "@/components/transcript/row";
import { ToolPresentation } from "@/gui/adapters/renderers";
import { basename, formatDuration } from "@/lib/format";
import { useItemOpen } from "@/lib/transcript/disclosure";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { useToolLevel } from "@/lib/transcript/tool-level";
import { actionTitle } from "@/lib/transcript/tool-title";
import type { CallRef } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { rendererFor, type ToolRenderer, type ToolView } from "@/tools";
import { kindRendererFor, mediaKind, mediaRenderer, viewFor } from "@/tools/registry";

export interface ToolCallProps {
	call: CallRef;
	tool: ToolCallState | undefined;
	/** Kept out of process folds, with its inline view (decisions D45: pinned calls). */
	pinned?: boolean;
	cwd?: string;
	container?: boolean;
	awaitingApproval?: boolean;
	evidenceOnly?: boolean;
}

/** Whether a call must stay in view outside process folds (images, prompts, subagents). */
export function isPinnedCall(call: CallRef): boolean {
	if (call.name === "ask" || call.name === "exit_plan_mode") return true;
	const media = mediaKind(call.source, call.name);
	if (media) return media === "imagegen";
	const view = { name: call.name, source: call.source, display: call.display } as ToolView;
	const renderer = rendererFor(view);
	return renderer.pinned ?? Boolean(renderer.Inline);
}

export function callState(tool: ToolCallState | undefined, awaitingApproval?: boolean): CallState {
	if (tool?.process?.status === "running") return "running";
	if (tool?.process?.status === "failed") return "error";
	return awaitingApproval ? "approval" : (tool?.status ?? "pending");
}

/** Elapsed time and a stop button for a running background command; also used by the composer's process bar. */
export function ProcessControl({
	process,
	sessionId: explicitSessionId,
}: {
	process: Pick<ExecProcess, "id" | "startedAt">;
	sessionId?: string;
}) {
	const { t } = useTranslation();
	const transcriptSessionId = useTranscriptSessionId();
	const sessionId = explicitSessionId ?? transcriptSessionId;
	const enabled = useApp((s) => s.connection?.status === "connected" && s.hasCapability("codex.process"));
	const [stopping, setStopping] = useState(false);
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	async function stop() {
		if (!sessionId || !enabled || stopping) return;
		setStopping(true);
		try {
			await getClient().request("sessions.stopProcess", { sessionId, processId: process.id });
		} catch (error) {
			setStopping(false);
			toast.error(String(error));
		}
	}
	return (
		<div className="flex shrink-0 items-center gap-2 text-xs text-muted-foreground">
			<span className="tabular-nums">{formatDuration(Math.max(0, now - process.startedAt))}</span>
			{enabled && sessionId && (
				<button type="button" className="hover:text-destructive disabled:opacity-50" disabled={stopping} onClick={stop}>
					{t(stopping ? "tools.stoppingProcess" : "tools.stopProcess")}
				</button>
			)}
		</div>
	);
}

export function ToolWaitLabel({ names }: { names: string[] }) {
	const { t } = useTranslation();
	const mcp = names.every((name) => name.startsWith("mcp__"));
	const label = t(mcp ? "tools.waitingMcp" : "tools.waitingNamespaces", {
		names: names.map((name) => (mcp ? name.slice(5) : name)).join(", "),
	});
	return (
		<span className="min-w-0 truncate" title={label}>
			{label}
		</span>
	);
}

function readRangeLabel(offset: number | undefined, limit: number | undefined): string | undefined {
	if (offset === undefined && limit === undefined) return undefined;
	const start = Math.max(1, offset ?? 1);
	if (!Number.isInteger(start) || (limit !== undefined && (!Number.isInteger(limit) || limit < 1))) return undefined;
	return limit !== undefined ? `L${start}–${start + limit - 1}` : `L${start}+`;
}

/**
 * The one thing a row names (docs/transcript-redesign.md): a file name, a command's first line, a search
 * pattern. `full` holds what the row leaves out (directory, line range), for the hover title. Code-like
 * targets (commands, patterns) are monospaced; file names read as words.
 */
export function rowTarget(
	display: ToolDisplay,
	summary: string,
	t: (key: string, options?: Record<string, unknown>) => string,
): { text: string; mono: boolean; full?: string } {
	switch (display.kind) {
		case "shell": {
			const line = (display.command.split(/\r\n?|\n/, 1)[0] ?? "").trim();
			return { text: line, mono: true, full: display.command };
		}
		case "file_read": {
			if (!display.path) return { text: "", mono: false };
			const range = readRangeLabel(display.offset, display.limit);
			return { text: basename(display.path), mono: false, full: range ? `${display.path} ${range}` : display.path };
		}
		case "search":
			if (display.mode === "list") return { text: display.path || ".", mono: false, full: display.path };
			return {
				text: display.pattern ?? display.path ?? "",
				mono: Boolean(display.pattern),
				full: [display.pattern, display.path].filter(Boolean).join("  ·  "),
			};
		case "file_change": {
			const [file, ...rest] = display.files;
			if (!file) return { text: "", mono: false };
			if (rest.length)
				return {
					text: t("tools.filesCount", { count: display.files.length }),
					mono: false,
					full: display.files.map((f) => f.path).join("\n"),
				};
			const name = file.movePath ? `${basename(file.path)} → ${basename(file.movePath)}` : basename(file.path);
			return { text: name, mono: false, full: file.movePath ? `${file.path} → ${file.movePath}` : file.path };
		}
		default:
			return { text: summary, mono: false, full: summary };
	}
}

/** "Read · Transcript.tsx": the verb in grey, the target in the foreground color, one line. */
function HeaderTarget({
	view,
	active,
	summary,
	approval,
}: {
	view: ToolView;
	active: boolean;
	summary: string;
	approval?: boolean;
}) {
	const { t } = useTranslation();
	const verb = useToolVerb();
	const target = rowTarget(view.display, summary, t);
	const title = actionTitle(view.display, view.args, view.name, t, approval);
	if (title)
		return (
			<span
				className="min-w-0 flex-1 truncate text-foreground/75 transition-colors group-hover/tool:text-foreground"
				title={target.full}
			>
				{title}
			</span>
		);
	return (
		<>
			<span className="shrink-0">{verb(view.display, view.name, active, view.source)}</span>
			<span
				title={target.full}
				className={cn(
					"min-w-0 flex-1 truncate text-foreground/75 transition-colors group-hover/tool:text-foreground",
					target.mono && "font-mono fs-code",
				)}
			>
				{target.text}
			</span>
		</>
	);
}

export function ToolCallCard(props: ToolCallProps) {
	const view = viewFor(props.call, props.tool);
	const media = mediaRenderer(view);
	const card = (renderer: ToolRenderer) => <ToolCard {...props} view={view} renderer={renderer} />;
	if (!media) return card(rendererFor(view));
	return (
		<RenderBoundary
			fallback={() => card(kindRendererFor(view))}
			resetKey={media}
			onError={() => console.warn("[GUI] renderer failed", "builtin:media")}
		>
			{card(rendererFor(view))}
		</RenderBoundary>
	);
}

function ToolCard({
	view,
	renderer,
	call,
	pinned,
	container,
	cwd,
	awaitingApproval,
	evidenceOnly,
}: ToolCallProps & { view: ToolView; renderer: ToolRenderer }) {
	const { t } = useTranslation();
	const { tool, display } = view;
	const level = useToolLevel();
	const [open, setOpen] = useItemOpen(`call:${call.toolCallId}`, level === "detailed");
	const { completion } = call;
	const state = completion ? "done" : callState(tool, awaitingApproval);
	const duration =
		tool?.process?.durationMs ?? (completion?.seconds !== undefined ? completion.seconds * 1000 : tool?.durationMs);
	const active = state === "running" || state === "pending";
	const error = state === "error" || state === "blocked";
	const diffs = tool?.diffs?.length ? tool.diffs : undefined;
	const file =
		display.kind === "file_read"
			? display.path
			: display.kind === "file_change" && display.files.length === 1
				? (display.files[0]?.movePath ?? display.files[0]?.path)
				: undefined;
	const workdir = display.kind === "shell" ? (display.cwd ?? cwd) : undefined;
	const summary = renderer.summary?.(view) ?? display.summary ?? "";
	const range = display.kind === "file_read" ? readRangeLabel(display.offset, display.limit) : undefined;
	const marker =
		display.kind === "shell" && tool?.output ? /(?:^|\n)\[exit code: (-?\d+)\]\s*$/.exec(tool.output) : null;
	const exitCode = tool?.process?.exitCode ?? marker?.[1];
	// Keep the raw tool result intact. In the activity panel the exit code already appears in the header.
	const result =
		evidenceOnly && tool?.output && marker
			? { ...view, tool: { ...tool, output: tool.output.slice(0, marker.index) } }
			: view;
	const body = <renderer.Body view={result} />;
	const copyOutput = evidenceOnly && [result.tool?.output, completion?.text].filter(Boolean).join("\n");
	const evidence = () => (
		<div
			className={cn(
				PROCESS_DETAIL,
				"text-sm leading-5",
				evidenceOnly &&
					display.kind === "shell" &&
					"[&_pre.argon-scroll-fade]:whitespace-pre [&_pre.argon-scroll-fade]:break-normal",
			)}
		>
			<div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
				<span>{view.name}</span>
				{workdir && <span className="select-text break-all">{workdir}</span>}
				{file && <span className="select-text break-all">{file}</span>}
				{!completion && exitCode !== undefined && <span>{t("tools.processExit", { code: String(exitCode) })}</span>}
			</div>
			{evidenceOnly && display.kind === "shell" && (
				<div className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
					<span className="flex items-center gap-1">
						{t("execution.copyCommand")}
						<CopyButton text={display.command} className="size-5" />
					</span>
					{copyOutput && (
						<span className="flex items-center gap-1">
							{t("execution.copyOutput")}
							<CopyButton text={copyOutput} className="size-5" />
						</span>
					)}
				</div>
			)}
			{view.args !== undefined && (
				<details open={level === "detailed" || awaitingApproval}>
					<summary className="cursor-pointer text-xs text-muted-foreground">{t("tools.parameters")}</summary>
					<pre className="select-text font-mono fs-code whitespace-pre-wrap wrap-anywhere">
						{JSON.stringify(view.args, null, 2)}
					</pre>
				</details>
			)}
			{awaitingApproval ? body : <ToolPresentation view={view} fallback={body} />}
			{completion && (
				<div className="space-y-2">
					<JobEvidence
						result={completion}
						text={completion.text}
						timestamp={completion.notice.timestamp}
						toolCallId={call.toolCallId}
					/>
				</div>
			)}
			{!active &&
				!completion &&
				!awaitingApproval &&
				!diffs &&
				!tool?.imageCount &&
				!tool?.extensionView?.result?.length &&
				!result.tool?.output && (
					<p className="text-xs text-muted-foreground">
						{tool?.output === undefined ? t("tools.missingResult") : t("tools.emptyResult")}
					</p>
				)}
		</div>
	);
	if (evidenceOnly) return evidence();
	const hasTrailingControl = (!completion && tool?.process?.status === "running") || Boolean(file);
	const line = (
		<div data-failed={error || undefined} data-operation={call.name}>
			<div className="group/file flex min-w-0 items-center">
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen(!open)}
					className={cn("group/tool", PROCESS_ROW, PROCESS_ROW_HOVER, "w-auto flex-1", hasTrailingControl && "mr-0")}
				>
					<CallIcon state={state} display={display} name={view.name} source={view.source} />
					{container && <span className="shrink-0">{t("tools.scriptResult")}</span>}
					{state === "running" && tool?.waitingNamespaces?.length ? (
						<ToolWaitLabel names={tool.waitingNamespaces} />
					) : (
						<HeaderTarget
							view={view}
							active={active || error || awaitingApproval === true}
							approval={awaitingApproval}
							summary={summary}
						/>
					)}
					{range && <span className="text-xs">{range}</span>}
					{diffs && <DiffStat diffs={diffs} />}
					{renderer.Trailing && <renderer.Trailing view={view} />}
					{awaitingApproval ? (
						<span className="shrink-0 text-amber-700 dark:text-amber-400">{t("tools.waitingApproval")}</span>
					) : error ? (
						<span className="shrink-0 text-destructive">{t("tools.commandFailed")}</span>
					) : tool?.process?.status === "stopped" ? (
						<span>{t("tools.processStopped")}</span>
					) : (
						<span className="shrink-0 text-xs tabular-nums text-muted-foreground">
							{active ? t("chat.working") : duration !== undefined ? formatDuration(duration) : t("tools.completed")}
						</span>
					)}
					<ChevronRight className={processChevron(open)} />
				</button>
				{!completion && tool?.process?.status === "running" ? (
					<ProcessControl process={tool.process} />
				) : file ? (
					<OpenFileButton
						target={file}
						diffs={diffs}
						className="ml-1 opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100"
					/>
				) : null}
			</div>
			<Collapse open={open}>{evidence}</Collapse>
		</div>
	);
	if (!pinned) return line;
	const Line = renderer.Line;
	return (
		<div>
			{Line ? <Line view={view} fallback={line} /> : line}
			{renderer.Inline && <renderer.Inline view={view} open={open} />}
		</div>
	);
}
