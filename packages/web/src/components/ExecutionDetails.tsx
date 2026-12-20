import type { ToolCallState } from "@argonium/shared";
import { ArrowLeft, MessageSquareText } from "lucide-react";
import { Tabs } from "radix-ui";
import { type ReactNode, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { CopyButton } from "@/components/MessageActions";
import { ThinkingBlock } from "@/components/ThinkingBlock";
import { ToolCallCard, ToolWaitLabel } from "@/components/ToolCallCard";
import { Button } from "@/components/ui/button";
import { formatCurrency, formatDuration, formatNumber } from "@/lib/format";
import { type ExecutionCall, type ExecutionRequest, failedCall } from "@/lib/transcript/execution";
import type { AssistantItem } from "@/lib/transcript/types";

export function requestDuration(item: AssistantItem) {
	if (item.completedAt !== undefined && item.completedAt >= item.timestamp) return item.completedAt - item.timestamp;
}

function TextBlock({ label, text }: { label: string; text: string }) {
	return (
		<section className="min-w-0">
			<div className="mb-1 flex items-center justify-between text-xs text-muted-foreground">
				{label}
				<CopyButton text={text} className="size-6" />
			</div>
			<pre className="select-text whitespace-pre-wrap wrap-anywhere rounded-lg bg-muted/45 p-3 font-mono text-xs leading-relaxed">
				{text}
			</pre>
		</section>
	);
}

function Fields({ rows }: { rows: [string, string | undefined][] }) {
	return (
		<dl className="space-y-2 text-xs tabular-nums">
			{rows.map(
				([label, value]) =>
					value !== undefined && (
						<div key={label} className="flex items-baseline justify-between gap-4">
							<dt className="shrink-0 text-muted-foreground">{label}</dt>
							<dd className="select-text text-right wrap-anywhere">{value}</dd>
						</div>
					),
			)}
		</dl>
	);
}

function RequestDetails({ item }: { item: AssistantItem }) {
	const { t } = useTranslation();
	const ms = requestDuration(item);
	const usage = item.usage;
	const tools = new Map<string, number>();
	for (const block of item.blocks)
		if (block.type === "toolCall") tools.set(block.name, (tools.get(block.name) ?? 0) + 1);
	const names = Array.from(tools, ([name, count]) => (count === 1 ? name : `${name} × ${count}`));
	return (
		<>
			<Fields
				rows={[
					[t("tree.meta.time"), new Date(item.timestamp).toLocaleString()],
					[t("execution.duration"), ms !== undefined ? formatDuration(ms) : undefined],
					[t("tree.llm.stopReason"), item.stopReason],
					[t("tree.usage.toolCalls"), names.length ? names.join(" · ") : undefined],
					[t("tree.meta.entryId"), item.entryId ?? item.id],
				]}
			/>
			{item.errorMessage && (
				<p className="select-text whitespace-pre-wrap wrap-anywhere text-sm text-destructive">{item.errorMessage}</p>
			)}
			{usage && (
				<div className="rounded-lg bg-muted/45 p-3">
					<Fields
						rows={[
							[t("context.tokenTotal"), t("context.tokens", { tokens: formatNumber(usage.totalTokens) })],
							[t("execution.uncached"), formatNumber(usage.input)],
							[t("tree.usage.cacheRead"), formatNumber(usage.cacheRead)],
							[t("tree.usage.cacheWrite"), formatNumber(usage.cacheWrite)],
							[t("tree.usage.output"), formatNumber(usage.output)],
							[t("context.cost"), usage.costTotal > 0 ? formatCurrency(usage.costTotal) : undefined],
						]}
					/>
				</div>
			)}
			{item.blocks.map((block, i) => {
				if (block.type === "toolCall" || !block.text.trim()) return null;
				const key = `execution-${item.id}:${i}`;
				if (block.type === "text") return <TextBlock key={key} label={t("tree.llm.output")} text={block.text} />;
				if (block.redacted) return null;
				return (
					<ThinkingBlock
						key={key}
						id={key}
						text={block.text}
						streaming={item.streaming && i === item.blocks.length - 1}
					/>
				);
			})}
		</>
	);
}

interface CallProps {
	operation: ExecutionCall;
	tool?: ToolCallState;
	cwd: string;
	approval: boolean;
}

function CallDetails({ operation: { call, parentName }, tool, cwd, approval }: CallProps) {
	const { t } = useTranslation();
	const args = call.argsText ?? JSON.stringify(call.args, null, 2);
	const executed = tool?.args === call.args ? args : JSON.stringify(tool?.args, null, 2);
	const output = tool?.output;
	let emptyOutput: string = output === "" ? t("tools.emptyResult") : t("tools.missingResult");
	if (approval) emptyOutput = t("tools.waitingApproval");
	else if (tool?.status === "running") emptyOutput = t("chat.working");
	const source = tool?.recordedSource ?? call.source;
	const tabs = { input: t("execution.input"), output: t("execution.output"), preview: t("execution.preview") };
	return (
		<>
			<div className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
				{parentName && <span className="wrap-anywhere">{t("tools.via", { name: parentName })}</span>}
				{approval ? (
					t("tools.waitingApproval")
				) : (
					<span className={failedCall(tool) ? "text-destructive" : undefined}>
						{tool?.status}
						{tool?.process && ` · ${t("execution.process")}: ${tool.process.status}`}
					</span>
				)}
				{tool?.durationMs !== undefined && <span>{formatDuration(tool.durationMs)}</span>}
				{tool?.waitingNamespaces?.length ? <ToolWaitLabel names={tool.waitingNamespaces} /> : null}
			</div>
			<details className="text-xs">
				<summary className="cursor-pointer text-muted-foreground hover:text-foreground">
					{t("execution.metadata")}
				</summary>
				<div className="mt-3">
					<Fields
						rows={[
							[t("tree.meta.toolCallId"), call.toolCallId],
							[t("execution.parent"), tool?.parentToolCallId],
							[tool?.recordedSource ? t("execution.source") : t("execution.sourceHint"), source],
							[t("execution.process"), tool?.process && `#${tool.process.id}`],
							[
								t("execution.duration"),
								tool?.process?.durationMs !== undefined ? formatDuration(tool.process.durationMs) : undefined,
							],
						]}
					/>
				</div>
			</details>
			<Tabs.Root defaultValue={failedCall(tool) ? "output" : "input"}>
				<Tabs.List aria-label={t("tree.toolCall.title")} className="mb-3 flex rounded-lg bg-muted/60 p-1">
					{Object.entries(tabs).map(([value, label]) => (
						<Tabs.Trigger
							key={value}
							value={value}
							className="flex-1 rounded-md px-2 py-1.5 text-xs text-muted-foreground data-[state=active]:bg-background data-[state=active]:font-medium data-[state=active]:text-foreground data-[state=active]:shadow-xs"
						>
							{label}
						</Tabs.Trigger>
					))}
				</Tabs.List>
				<Tabs.Content value="input" className="space-y-3">
					{args !== undefined && <TextBlock label={t("tools.parameters")} text={args} />}
					{executed !== undefined && executed !== args && (
						<TextBlock label={t("execution.executedArgs")} text={executed} />
					)}
					{args === undefined && executed === undefined && (
						<p className="text-xs text-muted-foreground">{t("tree.toolCall.noArgs")}</p>
					)}
				</Tabs.Content>
				<Tabs.Content value="output" className="space-y-3">
					{output ? (
						<TextBlock label={t("tree.stepKind.toolResult")} text={output} />
					) : (
						<p className="text-xs text-muted-foreground">{emptyOutput}</p>
					)}
					{!!tool?.imageCount && <p className="text-xs">{t("tree.toolCall.images", { count: tool.imageCount })}</p>}
					{tool?.process && tool.process.output !== output && (
						<TextBlock label={t("execution.processOutput")} text={tool.process.output} />
					)}
					{call.completion?.text && <TextBlock label={t("execution.processOutput")} text={call.completion.text} />}
				</Tabs.Content>
				<Tabs.Content value="preview">
					<ToolCallCard evidenceOnly call={call} tool={tool} cwd={cwd} awaitingApproval={approval} />
				</Tabs.Content>
			</Tabs.Root>
		</>
	);
}

interface Props extends Omit<CallProps, "operation"> {
	request: ExecutionRequest;
	operation?: ExecutionCall;
	children?: ReactNode;
	onBack: () => void;
	locate: () => void;
}

export function ExecutionDetails({ request, operation, children, onBack, locate, ...props }: Props) {
	const { t } = useTranslation();
	const back = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		back.current?.focus({ preventScroll: true });
	}, []);
	const { item, number } = request;
	const model = [item.provider, item.model].filter(Boolean).join(" / ");
	return (
		<section
			aria-label={t("execution.title")}
			className="flex min-h-0 min-w-0 flex-1 flex-col"
			onKeyDown={(event) => {
				if (event.key === "Escape" && !event.defaultPrevented) {
					event.stopPropagation();
					onBack();
				}
			}}
		>
			<div className="flex items-center justify-between border-b px-3 py-3">
				<Button ref={back} variant="ghost" size="sm" onClick={onBack}>
					<ArrowLeft />
					{t("common.back")}
				</Button>
				<Button variant="ghost" size="sm" className="text-muted-foreground" onClick={locate}>
					<MessageSquareText />
					{t("execution.locate")}
				</Button>
			</div>
			<div className="min-h-0 flex-1 space-y-4 overflow-y-auto overflow-x-hidden px-4 py-5">
				<div className="space-y-1">
					<p className="text-xs text-muted-foreground wrap-anywhere">
						{t("execution.request", { number: String(number) })}
						{operation && item.model && ` · ${item.model}`}
					</p>
					<h3 className="select-text wrap-anywhere font-mono text-sm font-medium">
						{operation?.call.name || model || t("tree.stepKind.llmCall")}
					</h3>
				</div>
				{children}
				{operation ? <CallDetails operation={operation} {...props} /> : <RequestDetails item={item} />}
			</div>
		</section>
	);
}
