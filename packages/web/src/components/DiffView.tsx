import type { FileDiff } from "@argonium/shared";
import { ChevronDown, MessageSquarePlus } from "lucide-react";
import { type ComponentProps, Fragment, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { HighlightedTokens } from "@/components/HighlightedCode";
import { CommentBox } from "@/components/ReviewComments";
import { Button } from "@/components/ui/button";
import { useHighlightedLines } from "@/lib/syntax-highlight";
import { cn } from "@/lib/utils";
import { addComment, type CommentedDiffRow, type DiffComment, useReviewComments } from "@/stores/review-comments";

interface DiffLine {
	kind: "add" | "del" | "ctx" | "gap";
	lineNumber: string;
	text: string;
}

/** Parse pi's display diff: "+12 text", "-12 text", " 12 text"; anything else is a separator. */
function parse(diff: string): DiffLine[] {
	return diff.split("\n").map((raw) => {
		const match = /^([+\- ])(\s*\d+) ?(.*)$/.exec(raw);
		if (!match) return { kind: "gap", lineNumber: "", text: raw.trim() || "…" };
		const sign = match[1];
		return {
			kind: sign === "+" ? "add" : sign === "-" ? "del" : "ctx",
			lineNumber: (match[2] ?? "").trim(),
			text: match[3] ?? "",
		};
	});
}

export function diffStats(diff: string): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const line of diff.split("\n")) {
		if (/^\+\s*\d/.test(line)) added++;
		else if (/^-\s*\d/.test(line)) removed++;
	}
	return { added, removed };
}

/** Line counts summed over every file of a change. */
export function diffsStats(diffs: readonly FileDiff[]): { added: number; removed: number } {
	let added = 0;
	let removed = 0;
	for (const file of diffs) {
		const stats = diffStats(file.diff);
		added += stats.added;
		removed += stats.removed;
	}
	return { added, removed };
}

export function DiffCounts({ added, removed }: { added: number; removed: number }) {
	return (
		<span className="shrink-0 font-mono fs-code tabular-nums">
			<span className="text-emerald-600 dark:text-emerald-400">+{added}</span>{" "}
			<span className="text-red-600 dark:text-red-400">-{removed}</span>
		</span>
	);
}

export function DiffStat({ diffs }: { diffs: readonly FileDiff[] }) {
	const { added, removed } = useMemo(() => diffsStats(diffs), [diffs]);
	return <DiffCounts added={added} removed={removed} />;
}

/** Where a diff's review comments go (decisions D42 phase two); without it the diff takes none. */
export interface DiffReview {
	cwd: string;
	/** Backend path of the file (repository root joined with the diff's path). */
	path: string;
	/** Identifies this diff among others (repo, file, which changes): comments show where they were written. */
	diffKey: string;
	turn?: { key: string; step?: number };
	/** Which changes, for the agent ("unstaged changes", "commit 1a2b3c4"). */
	label: string;
}

function rowKey(row: { kind: string; line: number | string }): string {
	return `${row.kind}:${row.line}`;
}

/** Rows of the table the window selection spans, by their data-row index. */
function selectedRows(table: HTMLElement): [number, number] | undefined {
	const selection = window.getSelection();
	if (!selection || selection.isCollapsed || selection.rangeCount === 0) return undefined;
	const rowOf = (node: Node | null) => {
		const element = node instanceof Element ? node : node?.parentElement;
		const row = element?.closest<HTMLElement>("tr[data-row]");
		return row && table.contains(row) ? Number(row.dataset.row) : undefined;
	};
	const a = rowOf(selection.anchorNode);
	const b = rowOf(selection.focusNode);
	if (a === undefined || b === undefined || a === b) return undefined;
	return [Math.min(a, b), Math.max(a, b)];
}

const PAGE_LINES = 400;

/** Append rows without renumbering selections, comment anchors or review jump targets. */
export function DiffView({ diff, focusIndex, ...props }: ComponentProps<typeof DiffTable> & { focusIndex?: number }) {
	const { t } = useTranslation();
	const [requested, setRequested] = useState(PAGE_LINES);
	const limit = Math.max(requested, (focusIndex ?? -1) + 1);
	const lines = useMemo(() => diff.split("\n"), [diff]);
	const more = lines.length - limit;
	return (
		<>
			<DiffTable {...props} diff={more > 0 ? lines.slice(0, limit).join("\n") : diff} />
			{more > 0 && (
				<Button
					className="w-full rounded-none"
					size="sm"
					variant="ghost"
					onClick={() => setRequested(limit + PAGE_LINES)}
				>
					<ChevronDown />
					{t("chat.reviewMore", { number: String(Math.min(more, PAGE_LINES)) })}
				</Button>
			)}
		</>
	);
}

function DiffTable({
	diff,
	path,
	className,
	review,
}: {
	diff: string;
	path?: string;
	className?: string;
	review?: DiffReview;
}) {
	const { t } = useTranslation();
	const lines = useMemo(() => parse(diff), [diff]);
	const highlighted = useHighlightedLines(lines, undefined, path ?? review?.path);
	const table = useRef<HTMLTableElement>(null);
	const anchor = useRef<number>(undefined);
	const diffKey = review?.diffKey;
	const all = useReviewComments((s) => s.comments);
	const collapsed = useReviewComments((s) => s.collapsed);
	const comments = useMemo(
		() => (diffKey ? all.filter((c): c is DiffComment => c.source === "diff" && c.diffKey === diffKey) : []),
		[all, diffKey],
	);
	/** Comment ids by the key of the row they are shown under (their last row). */
	const after = useMemo(() => {
		const map = new Map<string, string[]>();
		for (const c of comments) {
			const last = c.rows.at(-1);
			if (!last) continue;
			const key = rowKey(last);
			map.set(key, [...(map.get(key) ?? []), c.id]);
		}
		return map;
	}, [comments]);
	const commented = useMemo(() => new Set(comments.flatMap((c) => c.rows.map(rowKey))), [comments]);

	const comment = (index: number, shift: boolean) => {
		if (!review) return;
		let first = index;
		let last = index;
		const selected = table.current ? selectedRows(table.current) : undefined;
		if (shift && anchor.current !== undefined) {
			first = Math.min(anchor.current, index);
			last = Math.max(anchor.current, index);
		} else if (selected && index >= selected[0] && index <= selected[1]) {
			[first, last] = selected;
		}
		anchor.current = index;
		const rows: CommentedDiffRow[] = [];
		for (let i = first; i <= last; i++) {
			const line = lines[i];
			if (!line || line.kind === "gap") continue;
			rows.push({ kind: line.kind, line: Number(line.lineNumber), text: line.text });
		}
		if (rows.length === 0) return;
		window.getSelection()?.removeAllRanges();
		addComment({
			source: "diff",
			cwd: review.cwd,
			path: review.path,
			diffKey: review.diffKey,
			turn: review.turn && { ...review.turn, index: last },
			label: review.label,
			rows,
		});
	};

	return (
		<div
			className={cn(
				"overflow-auto rounded-md border bg-background font-mono fs-code leading-5",
				review && "@container/diff",
				className,
			)}
		>
			<table ref={table} className="w-full border-collapse select-text">
				<tbody>
					{lines.map((line, i) => {
						const key = line.kind === "gap" ? undefined : rowKey({ kind: line.kind, line: line.lineNumber });
						const notes = key ? after.get(key) : undefined;
						return (
							// biome-ignore lint/suspicious/noArrayIndexKey: diff lines are positional
							<Fragment key={i}>
								<tr
									data-row={i}
									className={cn(
										"group/row",
										line.kind === "add" && "bg-emerald-500/10",
										line.kind === "del" && "bg-red-500/10",
										line.kind === "gap" && "bg-muted/50 text-muted-foreground",
									)}
								>
									<td
										className={cn(
											"relative w-px px-2 align-top text-right text-muted-foreground/70 select-none",
											review && "pl-6",
											key && commented.has(key) && "shadow-[inset_2px_0_0_var(--primary)]",
										)}
									>
										{review && line.kind !== "gap" && (
											<button
												type="button"
												aria-label={t("review.commentLine", { line: line.lineNumber })}
												title={t("review.commentLineHint")}
												className="absolute top-0 left-0.5 flex size-5 items-center justify-center rounded-sm text-primary hover:bg-primary/15 opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-60"
												onMouseDown={(e) => e.preventDefault()}
												onClick={(e) => comment(i, e.shiftKey)}
											>
												<MessageSquarePlus className="size-3.5" />
											</button>
										)}
										{line.lineNumber}
									</td>
									<td
										className={cn(
											"w-px pr-1 align-top select-none",
											line.kind === "add" && "text-emerald-600 dark:text-emerald-400",
											line.kind === "del" && "text-red-600 dark:text-red-400",
										)}
									>
										{line.kind === "add" ? "+" : line.kind === "del" ? "-" : " "}
									</td>
									<td className="pr-3 whitespace-pre-wrap [overflow-wrap:anywhere] @max-[32rem]/diff:whitespace-pre">
										<HighlightedTokens tokens={highlighted?.[i]} fallback={line.text} />
									</td>
								</tr>
								{!collapsed &&
									notes?.map((id) => (
										<tr key={id}>
											<td colSpan={3} className="px-2 py-1 font-sans">
												<div id={`diff-comment-${id}`} className="sticky left-2 w-[calc(100cqw-1rem)]">
													<CommentBox id={id} />
												</div>
											</td>
										</tr>
									))}
							</Fragment>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}
