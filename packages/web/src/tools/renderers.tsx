/**
 * Host defaults per display kind, including built-in search and image cards.
 */

import type { FileDiff, SubagentRunItem, ToolDisplay } from "@argonium/shared";
import { AlertCircle, ArrowUpRight, CheckCircle2, Clock, ImageIcon, Loader2, XCircle } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { SubagentRunBadge } from "@/components/AgentBadge";
import { AnsiBlock } from "@/components/AnsiBlock";
import { DiffStat, DiffView } from "@/components/DiffView";
import { FileLink } from "@/components/FileLink";
import { HighlightedCode } from "@/components/HighlightedCode";
import { SessionImages } from "@/components/Images";
import { Markdown } from "@/components/Markdown";
import {
	SubagentFacts,
	SubagentLabel,
	SubagentStatusIcon,
	useSubagentStatusText,
} from "@/components/subagents/SubagentRow";
import { useToolVerb } from "@/components/ToolSummary";
import { Button } from "@/components/ui/button";
import { formatTokens, thinkingLevelLabel } from "@/lib/format";
import { isActiveSubagent, isLegacySubagent, useSubagent, useSubagentLinks } from "@/lib/subagents";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import { cn } from "@/lib/utils";
import {
	baseRendererFor,
	registerKindRenderer,
	registerMedia,
	setExtensionViewRenderer,
	type ToolRenderer,
	type ToolView,
} from "./registry";
import { webSearchSources } from "./web-search";

type DisplayOf<K extends ToolDisplay["kind"]> = Extract<ToolDisplay, { kind: K }>;

const codeBlock = "argon-scroll-fade max-h-48 overflow-auto font-mono fs-code whitespace-pre-wrap break-all";

function ArgsJson({ view }: { view: ToolView }) {
	// During a delta, the reducer holds an empty object until final arguments arrive.
	const json = JSON.stringify(view.args, null, 2);
	const text = json === undefined || (json === "{}" && view.argsText) ? view.argsText : json;
	return text ? (
		<HighlightedCode code={text} language="json" className={cn(codeBlock, "text-muted-foreground")} />
	) : null;
}

const outputBlock =
	"argon-scroll-fade max-h-80 overflow-auto rounded-md bg-background p-2 font-mono fs-code whitespace-pre-wrap break-all";

/** Tool output and result images. Hidden for a finished change whose diff already says it all. */
function Output({
	view,
	hideWhenDone = false,
	path,
	language,
}: {
	view: ToolView;
	hideWhenDone?: boolean;
	path?: string;
	language?: string;
}) {
	const sessionId = useTranscriptSessionId();
	const tool = view.tool;
	if (!tool) return null;
	const status = tool.status;
	const isError = status === "error" || status === "blocked";
	return (
		<>
			{tool.output &&
				!(hideWhenDone && status === "done") &&
				((path || language) && !isError && status === "done" && tool.output.length <= 50000 ? (
					<HighlightedCode code={tool.output} path={path} language={language} className={outputBlock} />
				) : (
					<pre className={cn(outputBlock, isError && "text-destructive")}>{tool.output}</pre>
				))}
			{tool.imageCount && sessionId && status !== "running" ? (
				<SessionImages sessionId={sessionId} toolCallId={tool.toolCallId} count={tool.imageCount} />
			) : null}
		</>
	);
}

type FileEntry = DisplayOf<"file_change">["files"][number];

function FileHeader({ path, file, diff }: { path: string; file: FileEntry | undefined; diff?: FileDiff }) {
	const { t } = useTranslation();
	const op = file?.op === "add" || file?.op === "delete" ? file.op : undefined;
	return (
		<span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono">
			{file?.op === "delete" || file?.movePath ? (
				<span className="truncate" title={path}>
					{path}
				</span>
			) : (
				<FileLink target={path} diffs={diff && [diff]} />
			)}
			{file?.movePath && (
				<span className="truncate text-muted-foreground" title={file.movePath}>
					→ {file.movePath}
				</span>
			)}
			{op && (
				<span className="shrink-0 rounded bg-muted px-1 font-sans text-[0.9em] text-muted-foreground">
					{t(`tools.fileOp.${op}`)}
				</span>
			)}
		</span>
	);
}

/** One diff per file; a change touching several files labels each one. */
function Diffs({ diffs, view }: { diffs: FileDiff[]; view: ToolView }) {
	const status = view.tool?.status;
	const settled = status === undefined || status === "done" || status === "running";
	const dim = !settled && "opacity-60";
	const files = view.display.kind === "file_change" ? view.display.files : [];
	if (diffs.length === 1 && !files[0]?.movePath && files[0]?.op !== "delete")
		return <DiffView diff={diffs[0]!.diff} path={diffs[0]!.path} className={cn("max-h-96", dim)} />;
	return (
		<div className="space-y-2">
			{diffs.map((file, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: a patch may name the same path twice
				<div key={i} className={cn("space-y-1", dim)}>
					<div className="flex items-center gap-2 text-xs">
						<FileHeader path={file.path} file={files.find((f) => f.path === file.path)} diff={file} />
						<DiffStat diffs={[file]} />
					</div>
					<DiffView diff={file.diff} path={file.path} className="max-h-72" />
				</div>
			))}
		</div>
	);
}

function ShellCommand({ command }: { command: string }) {
	return (
		<HighlightedCode
			code={command}
			language="shellscript"
			prefix={<span className="select-none text-muted-foreground">$ </span>}
			className={codeBlock}
		/>
	);
}

/** Script source with syntax highlighting (a fenced block longer than any fence inside the code). */
function ScriptSource({ display }: { display: DisplayOf<"script"> }) {
	const longest = Math.max(2, ...[...display.source.matchAll(/`+/g)].map((m) => m[0].length));
	const fence = "`".repeat(longest + 1);
	return (
		// No scroll of its own: the detail panel or approval preview around it is the one scroller.
		<div className="text-xs [&_.argon-markdown]:my-0">
			<Markdown text={`${fence}${display.language}\n${display.source}\n${fence}`} />
		</div>
	);
}

/** Any kind can carry a diff (e.g. from an older backend without display); show it rather than drop it. */
function DiffOrArgs({ view }: { view: ToolView }) {
	return view.tool?.diffs?.length ? <Diffs diffs={view.tool.diffs} view={view} /> : <ArgsJson view={view} />;
}

registerKindRenderer("shell", {
	// No inline live tail: it appeared and vanished with every command. The output shows once opened.
	Body: ({ view }) => {
		const command = (view.display as DisplayOf<"shell">).command;

		return (
			<>
				{command && <ShellCommand command={command} />}
				<Output view={view} />
			</>
		);
	},
	Preview: ({ view }) => <ShellCommand command={(view.display as DisplayOf<"shell">).command} />,
});

registerKindRenderer("file_read", {
	Body: ({ view }) => <Output view={view} path={(view.display as DisplayOf<"file_read">).path} />,
});

registerKindRenderer("file_change", {
	Body: ({ view }) => (
		<>
			<DiffOrArgs view={view} />
			<Output view={view} hideWhenDone={Boolean(view.tool?.diffs?.length)} />
		</>
	),
	Preview: ({ view, diffs }) => (diffs?.length ? <Diffs diffs={diffs} view={view} /> : <ArgsJson view={view} />),
});

registerKindRenderer("search", {
	Body: ({ view }) => <Output view={view} />,
});

registerKindRenderer("script", {
	placesChildren: true,
	Body: ({ view }) => (
		<>
			<ScriptSource display={view.display as DisplayOf<"script">} />
			{view.renderChildren()}
			<Output view={view} />
		</>
	),
	Preview: ({ view }) => <ScriptSource display={view.display as DisplayOf<"script">} />,
});

// write_stdin / job_output / job_kill: the input sent (if any), then what the process printed.
registerKindRenderer("process", {
	Body: ({ view }) => {
		const input = (view.display as DisplayOf<"process">).input;
		return (
			<>
				{input && <ShellCommand command={JSON.stringify(input)} />}
				<Output view={view} />
			</>
		);
	},
	Preview: ({ view }) => {
		const input = (view.display as DisplayOf<"process">).input;
		return input ? <ShellCommand command={JSON.stringify(input)} /> : <ArgsJson view={view} />;
	},
});

// A resumed script: the calls it dispatched, then its output.
registerKindRenderer("script_wait", {
	placesChildren: true,
	Body: ({ view }) => (
		<>
			{view.renderChildren()}
			<Output view={view} />
		</>
	),
});

registerKindRenderer("generic", {
	Body: ({ view }) => (
		<>
			<DiffOrArgs view={view} />
			<Output view={view} hideWhenDone={Boolean(view.tool?.diffs?.length)} />
		</>
	),
	Preview: ({ view, diffs }) => (diffs?.length ? <Diffs diffs={diffs} view={view} /> : <ArgsJson view={view} />),
});

function imagegenArgs(view: ToolView): { prompt?: string; path?: string } {
	const args = view.args as { prompt?: unknown; path?: unknown } | undefined;
	return {
		prompt: typeof args?.prompt === "string" ? args.prompt : undefined,
		path: typeof args?.path === "string" ? args.path : undefined,
	};
}

function ImagegenPrompt({ view }: { view: ToolView }) {
	const { t } = useTranslation();
	const { prompt, path } = imagegenArgs(view);
	if (prompt === undefined) return <ArgsJson view={view} />;
	return (
		<div className="space-y-1 text-xs">
			<p className="whitespace-pre-wrap break-words">{prompt}</p>
			{view.tool?.imageModel && (
				<p className="text-muted-foreground break-all">
					{t("tools.imagegen.requested", { id: view.tool.imageModel.requested })} ·{" "}
					{view.tool.imageModel.reported
						? t("tools.imagegen.reported", { id: view.tool.imageModel.reported })
						: t("tools.imagegen.unreported")}
				</p>
			)}
			{path && (
				<p className="text-muted-foreground">
					{t("tools.imagegen.savedTo")} <span className="font-mono break-all">{path}</span>
				</p>
			)}
		</div>
	);
}

/** The generated image under its line, outside process folds; the line itself shows the progress. */
function ImagegenInline({ view }: { view: ToolView }) {
	return <ImagegenArtifact view={view} className="mt-1 mb-2" />;
}

function ImagegenArtifact({ view, className = "px-3 py-2" }: { view: ToolView; className?: string }) {
	const sessionId = useTranscriptSessionId();
	const tool = view.tool;
	if (tool?.status !== "done" || !tool.imageCount || !sessionId) return null;
	return (
		<SessionImages
			sessionId={sessionId}
			toolCallId={tool.toolCallId}
			count={tool.imageCount}
			className={className}
			large
		/>
	);
}

const imagegenRenderer: ToolRenderer = {
	Artifact: ImagegenArtifact,
	summary: (view) => imagegenArgs(view).prompt?.split(/\r\n?|\n/, 1)[0] ?? view.display.summary ?? "",
	Inline: ImagegenInline,
	Body: ({ view }) => (
		<>
			<ImagegenPrompt view={view} />
			{(view.tool?.status !== "done" || !view.tool.imageCount) && <Output view={view} />}
		</>
	),
	Preview: ({ view }) => (
		<div className="flex gap-2">
			<ImageIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
			<ImagegenPrompt view={view} />
		</div>
	),
};

function webSearchDone(view: ToolView): { title: string; url: string }[] | undefined {
	return view.tool?.status === "done" ? webSearchSources(view.tool.output ?? "") : undefined;
}

function hostOf(url: string): string {
	return new URL(url).hostname.replace(/^www\./, "");
}

/** A few sources as stacked initials and the count, at the end of the line. No remote favicons: they would tell a third party what was searched. */
function WebSearchTrailing({ view }: { view: ToolView }) {
	const { t } = useTranslation();
	const sources = webSearchDone(view);
	if (!sources?.length) return null;
	return (
		<span className="flex shrink-0 items-center gap-1.5">
			<span className="flex">
				{sources.slice(0, 3).map((source) => (
					<span
						key={source.url}
						className="-ml-1 flex size-4 items-center justify-center rounded-full border border-background bg-muted text-[length:calc(var(--ui-font-size)-4px)] font-medium uppercase text-muted-foreground first:ml-0"
					>
						{hostOf(source.url).charAt(0)}
					</span>
				))}
			</span>
			<span className="tabular-nums">{t("tools.webSearch.sources", { count: sources.length })}</span>
		</span>
	);
}

function WebSearchSources({ sources }: { sources: { title: string; url: string }[] }) {
	return (
		<ul className="space-y-0.5 text-xs">
			{sources.map((source) => (
				<li key={source.url} className="flex min-w-0 items-baseline gap-2">
					<a
						href={source.url}
						target="_blank"
						rel="noopener noreferrer"
						className="min-w-0 truncate text-foreground/90 hover:underline"
						title={source.url}
					>
						{source.title}
					</a>
					{source.title !== new URL(source.url).hostname && (
						<span className="shrink-0 text-muted-foreground">{hostOf(source.url)}</span>
					)}
				</li>
			))}
		</ul>
	);
}

const webSearchRenderer: ToolRenderer = {
	pinned: true,
	Trailing: WebSearchTrailing,
	Preview: ({ view }) => <ArgsJson view={view} />,
	Body: ({ view }) => {
		const sources = webSearchDone(view);
		if (!sources) {
			return (
				<>
					<ArgsJson view={view} />
					<Output view={view} />
				</>
			);
		}
		return (
			<>
				{sources.length > 0 && <WebSearchSources sources={sources} />}
				<div className="text-xs">
					<Markdown text={view.tool?.output ?? ""} />
				</div>
				{view.tool?.imageCount ? <Output view={view} hideWhenDone /> : null}
			</>
		);
	},
};

registerMedia({ web_search: webSearchRenderer, imagegen: imagegenRenderer });

function formatDuration(ms: number): string {
	if (ms < 1000) return `${ms}ms`;
	const sec = ms / 1000;
	if (sec < 60) return `${sec.toFixed(1)}s`;
	const min = Math.floor(sec / 60);
	const rem = Math.round(sec % 60);
	return `${min}m ${rem}s`;
}

function RunStatusIcon({ status }: { status: SubagentRunItem["status"] }) {
	switch (status) {
		case "running":
			return <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />;
		case "queued":
			return <Clock className="size-3.5 shrink-0 text-muted-foreground" />;
		case "done":
			return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />;
		case "failed":
			return <XCircle className="size-3.5 shrink-0 text-destructive" />;
		case "aborted":
			return <AlertCircle className="size-3.5 shrink-0 text-amber-500" />;
	}
}

/**
 * One subagent as one process line: status, verb, type, what it does, facts, and an arrow to its own
 * transcript. A running one gets a faint frame so it stands out until it settles.
 */
function SubagentLine({
	active,
	onOpen,
	openTitle,
	children,
	actions,
	className,
}: {
	active: boolean;
	onOpen?: () => void;
	openTitle?: string;
	children: ReactNode;
	actions?: ReactNode;
	className?: string;
}) {
	return (
		<div
			className={cn(
				"group/sub -mx-1.5 flex h-7 min-w-0 items-center gap-1 rounded-md border px-1.5 text-[0.9em] leading-none text-muted-foreground transition-colors",
				active ? "border-border/70 bg-muted/25" : "border-transparent",
				onOpen && "hover:bg-muted/45 hover:text-foreground",
				className,
			)}
		>
			<button
				type="button"
				disabled={!onOpen}
				onClick={onOpen}
				title={openTitle}
				className={cn(
					"flex h-full min-w-0 flex-1 items-center gap-2 text-left",
					onOpen ? "cursor-pointer" : "cursor-default",
				)}
			>
				{children}
				{onOpen && <ArrowUpRight className="size-3.5 shrink-0 opacity-50 group-hover/sub:opacity-100" />}
			</button>
			{actions}
		</div>
	);
}

function RunLine({
	run,
	id,
	verb,
	className,
}: {
	run: SubagentRunItem;
	id?: string;
	verb?: string;
	className?: string;
}) {
	const { t } = useTranslation();
	const links = useSubagentLinks();
	const canOpen = links && run.sessionPath && id;
	const firstLine = (run.task.trim().split(/\r?\n/, 1)[0] ?? "").trim();
	const statusText = t(`tools.subagent.status.${run.status}`);
	const active = run.status === "running" || run.status === "queued";
	return (
		<SubagentLine
			active={active}
			onOpen={canOpen ? () => links.open(canOpen) : undefined}
			openTitle={canOpen ? t("tools.subagent.openTranscript") : statusText}
			className={className}
		>
			<RunStatusIcon status={run.status} />
			{verb && <span className="shrink-0">{verb}</span>}
			<SubagentRunBadge run={run} />
			<span className="min-w-0 flex-1 truncate">
				<span className="text-foreground/85">{firstLine || statusText}</span>
				{run.status === "failed" && run.error && (
					<span className="ml-2 text-destructive" title={run.error}>
						{run.error}
					</span>
				)}
			</span>
			<span className="flex shrink-0 items-center gap-2 text-2xs tabular-nums">
				{run.model && (
					<span className="hidden max-w-32 truncate font-mono sm:inline" title={run.model}>
						{run.model.includes("/") ? run.model.slice(run.model.indexOf("/") + 1) : run.model}
					</span>
				)}
				{run.thinkingLevel && run.thinkingLevel !== "off" && (
					<span className="hidden sm:inline">{thinkingLevelLabel(run.thinkingLevel, t)}</span>
				)}
				{run.tokens ? <span>{t("context.tokens", { tokens: formatTokens(run.tokens) })}</span> : null}
				{run.changedFileCount ? <span>{t("tools.subagent.filesChanged", { count: run.changedFileCount })}</span> : null}
				{run.durationMs ? <span>{formatDuration(run.durationMs)}</span> : null}
			</span>
		</SubagentLine>
	);
}

/** A single run is the call's own line; several hang under the header line. */
function SubagentRunLine({ view, fallback }: { view: ToolView; fallback: ReactNode }) {
	const verb = useToolVerb();
	if (view.display.kind !== "subagent" || view.display.runs.length !== 1) return fallback;
	const run = view.display.runs[0]!;
	return (
		<RunLine
			id={isLegacySubagent(view.tool) ? `legacy:${view.toolCallId}:0` : undefined}
			run={run}
			verb={verb(view.display, view.name, run.status === "running")}
		/>
	);
}

function SubagentRunsInline({ view }: { view: ToolView }) {
	if (view.display.kind !== "subagent" || view.display.runs.length < 2) return null;
	return (
		<div className="ml-1.5 border-l pl-3">
			{view.display.runs.map((run, idx) => (
				<RunLine
					id={isLegacySubagent(view.tool) ? `legacy:${view.toolCallId}:${idx}` : undefined}
					key={run.sessionId ?? `${run.agent}-${idx}`}
					run={run}
				/>
			))}
		</div>
	);
}

registerKindRenderer("subagent", {
	pinned: true,
	Line: SubagentRunLine,
	Inline: SubagentRunsInline,
	Body: ({ view }) => <Output view={view} />,
});

// `Agent` calls (D47): the call's line is the subagent's live record from the parent session's state.
function AgentLine({ view, fallback }: { view: ToolView; fallback: ReactNode }) {
	const { t } = useTranslation();
	const verb = useToolVerb();
	const statusText = useSubagentStatusText();
	const sessionId = useTranscriptSessionId();
	const links = useSubagentLinks();
	const subagentId = view.display.kind === "agent" ? view.display.subagentId : undefined;
	const record = useSubagent(sessionId, subagentId, view.toolCallId);
	if (!record || !sessionId) return fallback;
	const active = isActiveSubagent(record.status);
	const waiting = Boolean(record.waitingApproval && record.status === "running");
	const foreground = record.mode === "foreground" && record.status === "running";
	// Only what the icon does not already say: what it is doing, a wait, an error, or why it ended early.
	const secondary =
		waiting || (record.status === "running" && record.activity)
			? statusText(record)
			: record.status === "failed"
				? record.error
				: record.status === "stopped" || record.status === "interrupted"
					? statusText(record)
					: undefined;
	const description = record.description.trim() || (view.display.kind === "agent" ? view.display.description : "");
	return (
		<SubagentLine
			active={active}
			onOpen={links ? () => links.open(record.id) : undefined}
			openTitle={links ? t("tools.subagent.openTranscript") : statusText(record)}
			actions={
				foreground && links?.background ? (
					<Button
						type="button"
						variant="ghost"
						size="xs"
						className="h-5 shrink-0 px-1.5 text-2xs text-muted-foreground"
						title={t("subagents.toBackgroundHint")}
						onClick={() => links.background?.(record)}
					>
						{t("subagents.toBackground")}
					</Button>
				) : undefined
			}
		>
			<SubagentStatusIcon status={record.status} waitingApproval={record.waitingApproval} />
			<span className="shrink-0">{verb(view.display, view.name, active)}</span>
			<SubagentLabel record={record} hideHandle />
			<span className="min-w-0 flex-1 truncate" title={`@${record.handle}`}>
				<span className="text-foreground/85">{description || statusText(record)}</span>
				{secondary && (
					<span
						className={cn(
							"ml-2",
							record.status === "failed" && "text-destructive",
							waiting && "font-medium text-amber-600 dark:text-amber-400",
						)}
					>
						{secondary}
					</span>
				)}
			</span>
			{record.delivery === "held" && (
				<span className="shrink-0 rounded bg-amber-500/15 px-1.5 py-px text-3xs font-medium text-amber-600 dark:text-amber-400">
					{t("subagents.delivery.held")}
				</span>
			)}
			<SubagentFacts record={record} />
		</SubagentLine>
	);
}

registerKindRenderer("agent", {
	pinned: true,
	summary: (view) => (view.display.kind === "agent" ? view.display.description : ""),
	Line: AgentLine,
	Body: ({ view }) => <Output view={view} />,
});

// Tools that draw themselves (pi's renderCall / renderResult, decisions D27): their own view first,
// with the regular card body one click away.
function ExtensionViewBody({ view }: { view: ToolView }) {
	const { t } = useTranslation();
	const [raw, setRaw] = useState(false);
	const ext = view.tool?.extensionView;
	const base = baseRendererFor(view);
	return (
		<div className="min-w-0 space-y-1.5">
			{raw ? (
				<>
					<base.Body view={view} />
					{!base.placesChildren && view.renderChildren()}
				</>
			) : (
				<>
					{ext?.call?.length ? <AnsiBlock lines={ext.call} /> : null}
					{ext?.result?.length ? <AnsiBlock lines={ext.result} /> : null}
					{view.renderChildren()}
				</>
			)}
			<button
				type="button"
				className="text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
				onClick={() => setRaw((r) => !r)}
			>
				{raw ? t("tools.extensionView") : t("tools.rawView")}
			</button>
		</div>
	);
}

function ExtensionViewInline({ view, open }: { view: ToolView; open?: boolean }) {
	const Inline = baseRendererFor(view).Inline;
	return Inline ? <Inline view={view} open={open} /> : null;
}

function ExtensionViewPreview({ view, diffs }: { view: ToolView; diffs?: FileDiff[] }) {
	const base = baseRendererFor(view);
	const Preview = base.Preview;
	return Preview ? <Preview view={view} diffs={diffs} /> : <base.Body view={view} />;
}

setExtensionViewRenderer({
	summary: (view) => {
		const base = baseRendererFor(view);
		return base.summary?.(view) ?? view.display.summary ?? "";
	},
	Body: ExtensionViewBody,
	Inline: ExtensionViewInline,
	Trailing: ({ view }) => {
		const Trailing = baseRendererFor(view).Trailing;
		return Trailing ? <Trailing view={view} /> : null;
	},
	Preview: ExtensionViewPreview,
	placesChildren: true,
});
