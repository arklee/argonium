import type {
	AvailableToolInfo,
	LiveHttpExchange,
	SessionTreeNestedCall,
	SessionTreeStep,
	SessionTreeToolCall,
	UsageInfo,
} from "@argonium/shared";
import { Brain, ChevronDown, ChevronRight, CircleCheck, CircleDashed, CircleX, ImageIcon, Wrench } from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { HighlightedCode } from "@/components/HighlightedCode";
import { scriptSource, toolCallTitle } from "@/components/inspector/labels";
import { Markdown } from "@/components/Markdown";
import { CopyButton } from "@/components/MessageActions";
import type { t as i18nT } from "@/i18n";
import { formatCurrency, formatDuration, formatNumber, formatTokens, relativeTime } from "@/lib/format";
import { cacheHitPercent } from "@/lib/tree-stats";
import { type PairedToolCall, summarizeToolArgs } from "@/lib/tree-steps";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

export function stepKindLabel(kind: SessionTreeStep["kind"], translate: typeof i18nT): string {
	switch (kind) {
		case "user":
			return translate("tree.stepKind.user");
		case "llm_call":
			return translate("tree.stepKind.llmCall");
		case "tool_result":
			return translate("tree.stepKind.toolResult");
		case "compaction":
			return translate("tree.stepKind.compaction");
		case "branch_summary":
			return translate("tree.stepKind.branchSummary");
		default:
			return translate("tree.stepKind.custom");
	}
}

function ToolStatusIcon({ result, className }: { result?: SessionTreeStep; className?: string }) {
	if (!result) return <CircleDashed className={cn("size-3 shrink-0 text-muted-foreground", className)} />;
	if (result.isError) return <CircleX className={cn("size-3 shrink-0 text-destructive", className)} />;
	return <CircleCheck className={cn("size-3 shrink-0 text-emerald-500", className)} />;
}

/** Label/value pairs for a turn or a request: context, cost, counts, tokens, cache. */
export function UsageSummaryGrid({
	usage,
	contextTokens,
	contextDelta,
	llmCallCount,
	toolCallCount,
}: {
	usage?: UsageInfo;
	contextTokens?: number;
	contextDelta?: number;
	llmCallCount?: number;
	toolCallCount?: number;
}) {
	const { t } = useTranslation();
	const hitRate = usage ? cacheHitPercent(usage) : undefined;
	const rows: [string, ReactNode][] = [];
	if (contextTokens !== undefined) {
		rows.push([
			t("tree.usage.context"),
			<>
				{formatTokens(contextTokens)}
				{contextDelta !== undefined && contextDelta !== 0 && (
					<span className="ml-1 text-muted-foreground">
						{contextDelta > 0 ? `+${formatTokens(contextDelta)}` : `−${formatTokens(Math.abs(contextDelta))}`}
					</span>
				)}
			</>,
		]);
	}
	if (usage) rows.push([t("tree.usage.cost"), formatCurrency(usage.costTotal)]);
	if (llmCallCount !== undefined && llmCallCount > 0) rows.push([t("tree.usage.llmCalls"), formatNumber(llmCallCount)]);
	if (toolCallCount !== undefined && toolCallCount > 0)
		rows.push([t("tree.usage.toolCalls"), formatNumber(toolCallCount)]);
	if (usage) {
		rows.push([t("tree.usage.input"), formatTokens(usage.input)]);
		rows.push([t("tree.usage.output"), formatTokens(usage.output)]);
		rows.push([
			t("tree.usage.cacheRead"),
			`${formatTokens(usage.cacheRead)}${hitRate !== undefined ? ` · ${hitRate}%` : ""}`,
		]);
		if (usage.cacheWrite > 0) rows.push([t("tree.usage.cacheWrite"), formatTokens(usage.cacheWrite)]);
	}
	if (rows.length === 0) return null;
	return (
		<dl className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg bg-muted/40 px-3 py-2 text-xs tabular-nums">
			{rows.map(([label, value]) => (
				<div key={label} className="flex min-w-0 items-baseline justify-between gap-2">
					<dt className="shrink-0 text-muted-foreground">{label}</dt>
					<dd className="min-w-0 truncate text-right text-foreground">{value}</dd>
				</div>
			))}
		</dl>
	);
}

function DetailSection({
	title,
	defaultOpen = false,
	action,
	children,
}: {
	title: ReactNode;
	defaultOpen?: boolean;
	action?: ReactNode;
	children: ReactNode;
}) {
	const [open, setOpen] = useState(defaultOpen);
	return (
		<section>
			<div className="flex min-h-6 items-center justify-between gap-1">
				<button
					type="button"
					aria-expanded={open}
					onClick={() => setOpen((v) => !v)}
					className="flex min-w-0 flex-1 items-center gap-1 text-left text-[11.5px] font-medium text-muted-foreground hover:text-foreground"
				>
					{open ? <ChevronDown className="size-3.5 shrink-0" /> : <ChevronRight className="size-3.5 shrink-0" />}
					<span className="min-w-0 truncate">{title}</span>
				</button>
				{action}
			</div>
			{open && <div className="mt-1">{children}</div>}
		</section>
	);
}

/** Labelled block with a copy button: the building block of the step detail views. */
function DetailBlock({
	title,
	copyText,
	meta,
	children,
}: {
	title: ReactNode;
	copyText?: string;
	meta?: ReactNode;
	children: ReactNode;
}) {
	return (
		<section className="space-y-1">
			<div className="flex min-h-6 items-center justify-between gap-2">
				<h3 className="flex min-w-0 items-center gap-1.5 text-[11.5px] font-medium text-muted-foreground">{title}</h3>
				<div className="flex shrink-0 items-center gap-1.5">
					{meta}
					{copyText !== undefined && <CopyButton text={copyText} />}
				</div>
			</div>
			{children}
		</section>
	);
}

function CodeView({
	text,
	tone,
	language,
	path,
	className,
}: {
	text: string;
	tone?: "error";
	language?: string;
	path?: string;
	className?: string;
}) {
	const classes = cn(
		"max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-foreground",
		tone === "error" && "bg-destructive/8 text-destructive",
		className,
	);
	if (tone !== "error" && (language || path)) {
		return <HighlightedCode code={text} language={language} path={path} className={classes} />;
	}
	return <pre className={classes}>{text}</pre>;
}

/** The file a read call showed, as the backend described it (decisions D62: by kind, not by tool name). */
function readResultPath(call: Pick<SessionTreeToolCall, "display">): string | undefined {
	return call.display?.kind === "file_read" ? call.display.path || undefined : undefined;
}

function ProseView({ text, className }: { text: string; className?: string }) {
	return (
		<div className={cn("max-h-80 overflow-y-auto rounded-lg bg-muted/40 p-2.5", className)}>
			<p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-foreground">{text}</p>
		</div>
	);
}

/** Script source with syntax highlighting, rendered as a fenced block longer than any fence inside the code. */
function ScriptView({ source, language }: { source: string; language: string }) {
	const longest = Math.max(2, ...[...source.matchAll(/`+/g)].map((m) => m[0].length));
	const fence = "`".repeat(longest + 1);
	return (
		<div className="max-h-96 overflow-auto text-xs [&_.argon-markdown]:my-0">
			<Markdown text={`${fence}${language}\n${source}\n${fence}`} />
		</div>
	);
}

function Chip({ children, className, title }: { children: ReactNode; className?: string; title?: string }) {
	return (
		<span
			title={title}
			className={cn(
				"inline-flex max-w-full items-center gap-1 truncate rounded bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground tabular-nums",
				className,
			)}
		>
			{children}
		</span>
	);
}

function MetaRow({ label, children }: { label: string; children: ReactNode }) {
	return (
		<div className="flex items-center justify-between gap-3">
			<span className="shrink-0 text-muted-foreground">{label}</span>
			<span className="min-w-0 truncate text-right font-mono">{children}</span>
		</div>
	);
}

/** Steps of a turn: each request with the tool calls it made nested under it. */
/** Detail of one LLM call: what the model thought, said and asked to call, plus optional in-memory HTTP payload. */
export function LlmCallDetail({
	sessionId,
	step,
	calls,
	onSelectToolCall,
}: {
	sessionId?: string;
	step: SessionTreeStep;
	calls: PairedToolCall[];
	onSelectToolCall: (call: PairedToolCall) => void;
}) {
	const { t } = useTranslation();
	const getLiveHttpExchange = useApp((s) => s.getLiveHttpExchange);
	const hasLiveHttp =
		useApp((s) => s.connection?.status === "connected") && getClient().hasCapability("sessions.liveHttp");
	// Only requests this backend process captured have a payload; older ones would always show "unavailable".
	const showHttpTab = Boolean(sessionId) && hasLiveHttp && Boolean(step.hasLiveHttp);
	const [tab, setTab] = useState<"detail" | "http">("detail");
	const [httpLoading, setHttpLoading] = useState(false);
	const [exchange, setExchange] = useState<LiveHttpExchange | null | undefined>(undefined);

	useEffect(() => {
		if (tab !== "http" || !sessionId || !showHttpTab || exchange !== undefined) return;
		let cancelled = false;
		setHttpLoading(true);
		void getLiveHttpExchange(sessionId, step.entryId)
			.then((res) => {
				if (!cancelled) setExchange(res);
			})
			.finally(() => {
				if (!cancelled) setHttpLoading(false);
			});
		return () => {
			cancelled = true;
		};
	}, [tab, sessionId, showHttpTab, step.entryId, exchange, getLiveHttpExchange]);

	const text = step.fullText ?? (step.toolCalls?.length ? "" : step.preview);
	return (
		<div className="space-y-3.5">
			{showHttpTab && (
				<div className="inline-flex rounded-md bg-muted p-0.5 text-[11px]">
					<button
						type="button"
						onClick={() => setTab("detail")}
						className={cn(
							"rounded-[5px] px-2 py-0.5 transition-colors",
							tab === "detail" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground",
						)}
					>
						{t("inspector.http.detailTab")}
					</button>
					<button
						type="button"
						onClick={() => setTab("http")}
						className={cn(
							"rounded-[5px] px-2 py-0.5 transition-colors",
							tab === "http" ? "bg-background font-medium text-foreground shadow-xs" : "text-muted-foreground",
						)}
					>
						{t("inspector.http.tab")}
					</button>
				</div>
			)}

			{showHttpTab && tab === "http" ? (
				<div className="space-y-3">
					{httpLoading ? (
						<div className="rounded-lg border bg-muted/20 p-4 text-center text-xs text-muted-foreground">
							{t("common.loading")}
						</div>
					) : !exchange ? (
						<div className="rounded-lg border border-dashed bg-muted/20 p-4 text-center text-xs text-muted-foreground">
							<p className="font-medium text-foreground/80">{t("inspector.http.unavailableTitle")}</p>
							<p className="mt-1">{t("inspector.http.unavailableHint")}</p>
						</div>
					) : (
						<>
							<div className="flex flex-wrap items-center gap-1.5">
								{exchange.status !== undefined && (
									<Chip
										className={cn(
											exchange.status >= 400
												? "bg-destructive/15 text-destructive"
												: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
										)}
									>
										HTTP {exchange.status}
									</Chip>
								)}
								<Chip>{relativeTime(exchange.capturedAt)}</Chip>
								{exchange.truncated && (
									<Chip className="bg-amber-500/15 text-amber-700 dark:text-amber-300">
										{t("inspector.http.truncated")}
									</Chip>
								)}
							</div>
							{exchange.responseHeaders && Object.keys(exchange.responseHeaders).length > 0 && (
								<DetailBlock
									title={t("inspector.http.responseHeaders")}
									copyText={JSON.stringify(exchange.responseHeaders, null, 2)}
								>
									<CodeView text={JSON.stringify(exchange.responseHeaders, null, 2)} language="json" />
								</DetailBlock>
							)}
							<DetailBlock title={t("inspector.http.requestPayload")} copyText={exchange.payloadJson}>
								<CodeView text={exchange.payloadJson} language="json" />
							</DetailBlock>
						</>
					)}
				</div>
			) : (
				<>
					<div className="flex flex-wrap gap-1.5">
						{step.model && <Chip className="text-foreground">{step.model}</Chip>}
						{step.stopReason && (
							<Chip
								title={t("tree.llm.stopReason")}
								className={cn(
									step.isError && "bg-destructive/15 text-destructive",
									step.aborted && "bg-amber-500/15 text-amber-700 dark:text-amber-300",
								)}
							>
								{t("tree.llm.stopReason")}: {step.stopReason}
							</Chip>
						)}
						{step.durationMs !== undefined && (
							<Chip title={t("tree.llm.duration")}>{formatDuration(step.durationMs)}</Chip>
						)}
						{step.label && (
							<Chip className="bg-amber-500/15 font-sans text-amber-700 dark:text-amber-300">{step.label}</Chip>
						)}
					</div>

					{step.usage && <UsageSummaryGrid usage={step.usage} />}

					{step.thinking && (
						<DetailSection
							title={
								<span className="inline-flex items-center gap-1.5">
									<Brain className="size-3.5" />
									{t("tree.llm.thinking")}
								</span>
							}
							action={<CopyButton text={step.thinking} />}
						>
							<p className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words text-[11px] italic leading-relaxed text-muted-foreground">
								{step.thinking}
							</p>
						</DetailSection>
					)}

					{text ? (
						<DetailBlock title={t("tree.llm.output")} copyText={text}>
							{step.isError ? <CodeView text={text} tone="error" /> : <ProseView text={text} />}
						</DetailBlock>
					) : null}

					{calls.length > 0 && (
						<DetailBlock title={t("tree.llm.toolCalls", { count: calls.length })}>
							<div className="divide-y overflow-hidden rounded-lg bg-muted/30">
								{calls.map((pc) => {
									const { title, via } = toolCallTitle(pc);
									return (
										<button
											key={pc.call.id}
											type="button"
											onClick={() => onSelectToolCall(pc)}
											className="block w-full px-2.5 py-2 text-left transition-colors hover:bg-muted/50"
										>
											<div className="flex items-center gap-2">
												<ToolStatusIcon result={pc.result} />
												<span className="min-w-0 truncate font-mono text-[11px] font-medium text-foreground">
													{title}
												</span>
												{via && (
													<span className="shrink-0 text-[10.5px] text-muted-foreground">
														{t("tools.via", { name: via })}
													</span>
												)}
												<span className="ml-auto flex items-center gap-1 text-[10px] text-muted-foreground">
													{pc.result?.durationMs !== undefined && (
														<span className="font-mono tabular-nums">{formatDuration(pc.result.durationMs)}</span>
													)}
													<ChevronRight className="size-3" />
												</span>
											</div>
											<pre className="mt-1 line-clamp-3 whitespace-pre-wrap break-all pl-5 font-mono text-[10px] leading-relaxed text-muted-foreground">
												{pc.call.argsJson === "{}" ? t("tree.toolCall.noArgs") : pc.call.argsJson}
											</pre>
										</button>
									);
								})}
							</div>
						</DetailBlock>
					)}

					<div className="space-y-1 px-0.5 text-[11px]">
						<MetaRow label={t("tree.meta.entryId")}>{step.entryId}</MetaRow>
						<MetaRow label={t("tree.meta.time")}>{new Date(step.timestamp).toLocaleString()}</MetaRow>
					</div>
				</>
			)}
		</div>
	);
}

/** The tool's definition as currently registered (it may have changed since this call). */
function useToolDefinition(name: string): AvailableToolInfo | undefined {
	return useApp((s) => s.availableTools.find((tool) => tool.name === name));
}

function NestedCallsList({ calls }: { calls: SessionTreeNestedCall[] }) {
	const { t } = useTranslation();
	return (
		<div className="divide-y overflow-hidden rounded-lg bg-muted/30">
			{calls.map((nc) => (
				<NestedCallRow key={nc.id} call={nc} />
			))}
			{calls.length === 0 && <p className="p-2 text-muted-foreground">{t("tree.toolCall.noNested")}</p>}
		</div>
	);
}

function NestedCallRow({ call }: { call: SessionTreeNestedCall }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const canOpen = Boolean(call.argsJson || call.error || call.output);
	return (
		<div className="text-[11px]">
			<button
				type="button"
				disabled={!canOpen}
				onClick={() => setOpen((v) => !v)}
				className="flex w-full items-center gap-2 px-2.5 py-1.5 text-left enabled:hover:bg-muted/50"
			>
				{call.status === "ok" ? (
					<CircleCheck className="size-3 shrink-0 text-emerald-500" />
				) : call.status === "error" ? (
					<CircleX className="size-3 shrink-0 text-destructive" />
				) : (
					<CircleDashed className="size-3 shrink-0 text-amber-500" />
				)}
				<span className="shrink-0 font-mono font-medium">{call.name}</span>
				<span className="min-w-0 flex-1 truncate font-mono text-muted-foreground">
					{call.argsJson
						? summarizeToolArgs(call.argsJson)
						: call.argsBytes !== undefined
							? t("tree.toolCall.argsOmitted", { size: formatNumber(call.argsBytes) })
							: ""}
				</span>
				{call.durationMs !== undefined && (
					<span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
						{formatDuration(call.durationMs)}
					</span>
				)}
			</button>
			{open && (
				<div className="space-y-1.5 px-2.5 pb-2">
					{call.argsJson && <CodeView text={call.argsJson} language="json" className="max-h-48 text-[10px]" />}
					{call.output && <CodeView text={call.output} path={readResultPath(call)} className="max-h-48 text-[10px]" />}
					{call.error && <CodeView text={call.error} tone="error" className="max-h-48 text-[10px]" />}
				</div>
			)}
		</div>
	);
}

/** Detail of one tool call: the tool's definition, the arguments the model sent, and what came back. */
export function ToolCallDetail({ paired }: { paired: PairedToolCall }) {
	const { t } = useTranslation();
	const { call, result, llmStep } = paired;
	const def = useToolDefinition(call.name);
	const resultText = result ? (result.fullText ?? "") : undefined;
	const script = scriptSource(call);
	const readPath = readResultPath(call);

	return (
		<div className="space-y-3.5">
			<div className="flex flex-wrap items-center gap-1.5">
				<span className="inline-flex items-center gap-1.5 font-mono text-sm font-medium text-foreground">
					<Wrench className="size-3.5 text-amber-500" />
					{call.name}
				</span>
				{call.namespace && <Chip>{call.namespace}</Chip>}
				<Chip
					className={cn(
						!result && "text-muted-foreground",
						result?.isError && "bg-destructive/15 text-destructive",
						result && !result.isError && "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
					)}
				>
					<ToolStatusIcon result={result} className="size-2.5" />
					{!result ? t("tree.toolCall.noResult") : result.isError ? t("tree.toolCall.failed") : t("tree.toolCall.ok")}
				</Chip>
				{result?.durationMs !== undefined && (
					<Chip title={t("tree.toolCall.duration")}>{formatDuration(result.durationMs)}</Chip>
				)}
			</div>

			{script && (
				<DetailBlock title={t("inspector.scriptSource")}>
					<ScriptView source={script.source} language={script.language} />
				</DetailBlock>
			)}

			{/* What the model was told about this tool. */}
			<DetailSection
				defaultOpen={!script}
				title={
					<span className="inline-flex items-center gap-1.5">
						{t("tree.toolCall.definition")}
						{def && <span className="font-normal text-muted-foreground">· {t("tree.toolCall.fromRegistry")}</span>}
					</span>
				}
				action={def?.description ? <CopyButton text={def.description} /> : undefined}
			>
				{def ? (
					<div className="space-y-2">
						{def.description ? (
							<p className="max-h-56 overflow-y-auto whitespace-pre-wrap break-words text-[11px] leading-relaxed text-foreground">
								{def.description}
							</p>
						) : (
							<p className="text-[11px] text-muted-foreground">{t("tree.toolCall.noDescription")}</p>
						)}
						{def.parametersJson && (
							<DetailSection title={t("tree.toolCall.schema")} action={<CopyButton text={def.parametersJson} />}>
								<CodeView
									text={def.parametersJson}
									language="json"
									className="max-h-64 border-0 bg-transparent p-0 text-[10px]"
								/>
							</DetailSection>
						)}
						{def.sourcePath && (
							<p className="truncate font-mono text-[10px] text-muted-foreground" title={def.sourcePath}>
								{t("tree.toolCall.registeredBy")}: {def.sourcePath}
							</p>
						)}
						<p className="text-[10px] text-muted-foreground">{t("tree.toolCall.registryHint")}</p>
					</div>
				) : (
					<p className="text-[11px] text-muted-foreground">{t("tree.toolCall.definitionUnavailable")}</p>
				)}
			</DetailSection>

			{script ? (
				<DetailSection title={t("tree.toolCall.arguments")} action={<CopyButton text={call.argsJson} />}>
					{call.argsError && <CodeView text={call.argsError} tone="error" className="mb-1.5" />}
					<CodeView text={call.argsJson} language="json" />
				</DetailSection>
			) : (
				<DetailBlock title={t("tree.toolCall.arguments")} copyText={call.argsJson}>
					{call.argsError && <CodeView text={call.argsError} tone="error" className="mb-1.5" />}
					<CodeView
						text={call.argsJson === "{}" ? t("tree.toolCall.noArgs") : call.argsJson}
						language={call.argsJson === "{}" ? undefined : "json"}
					/>
				</DetailBlock>
			)}

			{result ? (
				<DetailBlock
					title={t("tree.toolCall.result")}
					copyText={resultText}
					meta={
						result.imageCount ? (
							<Chip>
								<ImageIcon className="size-2.5" />
								{t("tree.toolCall.images", { count: result.imageCount })}
							</Chip>
						) : undefined
					}
				>
					<CodeView
						text={resultText || result.preview}
						tone={result.isError ? "error" : undefined}
						path={result.isError ? undefined : readPath}
						className="max-h-96"
					/>
				</DetailBlock>
			) : (
				<div className="rounded-lg border border-dashed bg-muted/20 p-2.5 text-[11px] text-muted-foreground">
					{t("tree.toolCall.noResultHint")}
				</div>
			)}

			{result?.detailsJson && (
				<DetailSection title={t("tree.toolCall.details")} action={<CopyButton text={result.detailsJson} />}>
					<p className="mb-1.5 text-[10px] text-muted-foreground">{t("tree.toolCall.detailsHint")}</p>
					<CodeView text={result.detailsJson} language="json" className="max-h-72 text-[10px]" />
				</DetailSection>
			)}

			{result?.nestedCalls && result.nestedCalls.length > 0 && (
				<DetailBlock title={t("tree.toolCall.nested", { count: result.nestedCalls.length })}>
					<NestedCallsList calls={result.nestedCalls} />
				</DetailBlock>
			)}

			<div className="space-y-1 px-0.5 text-[11px]">
				<MetaRow label={t("tree.meta.toolCallId")}>{call.id}</MetaRow>
				<MetaRow label={t("tree.meta.llmEntryId")}>{llmStep.entryId}</MetaRow>
				{result && <MetaRow label={t("tree.meta.resultEntryId")}>{result.entryId}</MetaRow>}
				{result && <MetaRow label={t("tree.meta.time")}>{new Date(result.timestamp).toLocaleString()}</MetaRow>}
			</div>
		</div>
	);
}
