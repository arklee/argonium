import type { ExecProcess, ToolCallState, ToolDisplay } from "@argonium/shared";
import { ChevronRight } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Collapse } from "@/components/Collapse";
import { DiffStat } from "@/components/DiffView";
import { OpenFileButton } from "@/components/FileLink";
import { RenderBoundary } from "@/components/RenderBoundary";
import { CallIcon, type CallState, useToolVerb } from "@/components/ToolSummary";
import { PROCESS_DETAIL, PROCESS_ROW, PROCESS_ROW_HOVER } from "@/components/transcript/row";
import { ToolPresentation } from "@/gui/adapters/renderers";
import { basename, formatDuration } from "@/lib/format";
import { useItemOpen } from "@/lib/transcript/disclosure";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import type { CallRef } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { rendererFor, type ToolRenderer, type ToolView } from "@/tools";
import { kindRendererFor, mediaKind, useMediaRenderer, viewFor } from "@/tools/registry";

export interface ToolCallProps {
	call: CallRef;
	tool: ToolCallState | undefined;
	/** Kept out of process folds, with its inline view (decisions D45: pinned calls). */
	pinned?: boolean;
	awaitingApproval?: boolean;
}

/** Whether a call must stay in view outside process folds (images, search sources, subagents). */
export function isPinnedCall(call: CallRef): boolean {
	if (mediaKind(call.source, call.name)) return true;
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

function hasExpandableBody(view: ToolView): boolean {
	const { tool, display, args } = view;
	if (tool?.output || tool?.imageCount || tool?.extensionView?.call?.length || tool?.extensionView?.result?.length) {
		return true;
	}
	switch (display.kind) {
		case "file_read":
		case "search":
		case "subagent":
			return false;
		case "shell":
			return Boolean(display.command);
		case "script":
			return Boolean(display.source);
		default:
			return Boolean(tool?.diffs?.length) || args !== undefined;
	}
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
function HeaderTarget({ view, active, summary }: { view: ToolView; active: boolean; summary: string }) {
	const { t } = useTranslation();
	const verb = useToolVerb();
	const target = rowTarget(view.display, summary, t);
	return (
		<>
			<span className="shrink-0">{verb(view.display, view.name, active, view.source)}</span>
			<span
				title={target.full}
				className={cn("min-w-0 flex-1 truncate text-foreground/85", target.mono && "font-mono fs-code")}
			>
				{target.text}
			</span>
		</>
	);
}

export function ToolCallCard(props: ToolCallProps) {
	const view = viewFor(props.call, props.tool);
	const media = useMediaRenderer(view);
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

function ToolCard(props: ToolCallProps & { view: ToolView; renderer: ToolRenderer }) {
	const { t } = useTranslation();
	const { awaitingApproval, pinned = false } = props;
	const tool = props.view.tool;
	// Every call starts as one line; only the user opens it, so nothing grows by itself when a result
	// arrives (docs/transcript-redesign.md). Kept outside the component: the virtual list remounts rows.
	const [open, setOpen] = useItemOpen(`call:${props.call.toolCallId}`);
	const status = tool?.status ?? "pending";
	const diffs = tool?.diffs?.length ? tool.diffs : undefined;
	const { view, renderer } = props;
	const summary = renderer.summary?.(view) ?? view.display.summary ?? "";
	const hasDetails = hasExpandableBody(view) || (view.display.kind === "generic" && !!view.argsText);
	const state = callState(tool, awaitingApproval);
	const active = state === "pending" || state === "running";

	const fileTarget = primaryFile(view.display);
	const toggle = (
		<button
			type="button"
			disabled={!hasDetails}
			aria-expanded={hasDetails ? open : undefined}
			onClick={() => hasDetails && setOpen(!open)}
			className={cn("group/tool", PROCESS_ROW, hasDetails && PROCESS_ROW_HOVER)}
		>
			<CallIcon state={state} display={view.display} name={view.name} source={view.source} />
			{state === "running" && tool?.waitingNamespaces?.length ? (
				<ToolWaitLabel names={tool.waitingNamespaces} />
			) : (
				<HeaderTarget view={view} active={active} summary={summary} />
			)}
			{diffs && <DiffStat diffs={diffs} />}
			{renderer.Trailing && <renderer.Trailing view={view} />}
			{tool?.process?.status === "stopped" ? (
				<span className="shrink-0">{t("tools.processStopped")}</span>
			) : (
				state === "error" && <span className="shrink-0 text-destructive">{t("tools.commandFailed")}</span>
			)}
			{awaitingApproval && (
				<span className="shrink-0 text-amber-600 dark:text-amber-400">{t("tools.waitingApproval")}</span>
			)}
			{hasDetails && (
				<ChevronRight
					className={cn(
						"size-3.5 shrink-0 text-muted-foreground transition-transform",
						open ? "rotate-90" : "opacity-0 group-hover/tool:opacity-100",
					)}
				/>
			)}
		</button>
	);
	// The file button sits beside the toggle (a button cannot nest in a button).
	const header =
		tool?.process?.status === "running" ? (
			<div className="flex min-w-0 items-center gap-2">
				{toggle}
				<ProcessControl process={tool.process} />
			</div>
		) : fileTarget ? (
			<div className="group/file flex min-w-0 items-center">
				{toggle}
				<OpenFileButton
					target={fileTarget}
					diffs={diffs}
					className="ml-1 opacity-0 group-hover/file:opacity-100 focus-visible:opacity-100"
				/>
			</div>
		) : (
			toggle
		);
	const body = (
		<Collapse open={open && hasDetails}>
			<div className={PROCESS_DETAIL}>
				{awaitingApproval ? (
					<renderer.Body view={view} />
				) : (
					<ToolPresentation view={view} fallback={<renderer.Body view={view} />} />
				)}
				{tool?.durationMs !== undefined && status !== "running" && (
					<div className="text-[0.85em] tabular-nums text-muted-foreground/70">
						{tool.process?.exitCode !== undefined && (
							<>{t("tools.processExit", { code: String(tool.process.exitCode) })} · </>
						)}
						{t("tools.took", { duration: formatDuration(tool.durationMs) })}
					</div>
				)}
			</div>
		</Collapse>
	);

	const line = (
		<div>
			{header}
			{body}
		</div>
	);
	if (!pinned) return line;
	// Pinned calls are still one process line; what sets them apart is what they show, not a frame.
	const Line = renderer.Line;
	return (
		<div>
			{Line ? <Line view={view} fallback={line} /> : line}
			{renderer.Inline && <renderer.Inline view={view} open={open} />}
		</div>
	);
}

/** The one file a read or single-file change is about. */
function primaryFile(display: ToolDisplay): string | undefined {
	if (display.kind === "file_read") {
		if (!display.path) return undefined;
		return display.offset !== undefined && display.summary ? display.summary : display.path;
	}
	if (display.kind === "file_change" && display.files.length === 1) {
		const file = display.files[0];
		return file?.op === "delete" || !file?.path ? undefined : (file.movePath ?? file.path);
	}
	return undefined;
}
