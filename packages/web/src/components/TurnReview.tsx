import { Check, ChevronDown, ChevronRight, ChevronsDownUp, ChevronsUpDown, List, MessageSquare } from "lucide-react";
import { memo, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DiffCounts, DiffView, diffStats } from "@/components/DiffView";
import { FileIcon } from "@/components/FileIcon";
import { OpenFileButton } from "@/components/FileLink";
import { type ReviewProps, ReviewToolbar } from "@/components/ReviewToolbar";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { resolveFilePaths, toolFileTarget } from "@/lib/file-links";
import { historyFor } from "@/lib/review-history";
import type { TurnChange } from "@/lib/transcript/build";
import { cn } from "@/lib/utils";
import { useReviewComments } from "@/stores/review-comments";
import type { WorkspaceTab } from "@/stores/side-panel";

const INITIAL_FILES = 8;
const INITIAL_LINES = 400;

interface View {
	top: number;
	closed: Set<string>;
	steps: Set<string>;
	list: boolean;
}
// Keep each turn's reading position only as long as the shared review tab lives.
const views = new WeakMap<object, Map<string, View>>();

function turnViews(page: WorkspaceTab) {
	const key = page.review ?? page;
	const saved = views.get(key);
	if (saved) return saved;
	const map = new Map<string, View>();
	views.set(key, map);
	return map;
}

function CommentCount({ count }: { count?: number }) {
	const { t } = useTranslation();
	if (!count) return null;
	return (
		<span title={t("review.count", { count })} className="inline-flex shrink-0 items-center gap-1 text-primary">
			<MessageSquare className="size-3.5" />
			{count}
		</span>
	);
}

function activeSection(el: HTMLElement) {
	const files = el.children;
	let low = 0;
	let high = files.length;
	while (low + 1 < high) {
		const middle = Math.floor((low + high) / 2);
		if ((files[middle] as HTMLElement).offsetTop <= el.scrollTop + 1) low = middle;
		else high = middle;
	}
	return low;
}

function toggle(set: Set<string>, path: string) {
	const next = new Set(set);
	if (!next.delete(path)) next.add(path);
	return next;
}

function reviewRow(file: TurnChange, cwd: string, turnLabel: string) {
	return { file, turnLabel, ...resolveFilePaths(file.path, cwd), stats: diffStats(file.diff) };
}
type ReviewRow = ReturnType<typeof reviewRow>;

function ReviewDiff({ row, diff, step, page }: { row: ReviewRow; diff: string; step?: number; page: WorkspaceTab }) {
	const { t } = useTranslation();
	const [requested, setLimit] = useState(INITIAL_LINES);
	const { focus, path } = page.changes!;
	const limit =
		focus && row.file.path === path && step === focus.step ? Math.max(requested, focus.index + 1) : requested;
	const lines = useMemo(() => diff.split("\n"), [diff]);
	const label = step !== undefined ? t("chat.reviewStep", { number: String(step + 1) }) : undefined;
	const more = lines.length - limit;
	return (
		<>
			{label && <div className="border-b bg-card px-3 py-1.5 text-xs text-muted-foreground">{label}</div>}
			<DiffView
				path={row.file.path}
				diff={more > 0 ? lines.slice(0, limit).join("\n") : diff}
				className="rounded-none border-x-0 border-t-0"
				review={{
					cwd: page.changes!.cwd,
					path: row.absolutePath,
					diffKey: JSON.stringify([page.key, row.absolutePath, step ?? "result"]),
					turn: { key: page.key, step },
					label: [row.turnLabel, label].filter(Boolean).join(" · "),
				}}
			/>
			{more > 0 && (
				<Button
					className="w-full rounded-none"
					size="sm"
					variant="ghost"
					onClick={() => setLimit(limit + INITIAL_LINES)}
				>
					<ChevronDown />
					{t("chat.reviewMore", { number: String(Math.min(more, INITIAL_LINES)) })}
				</Button>
			)}
		</>
	);
}

const ReviewBody = memo(function ReviewBody({
	row,
	page,
	steps,
}: {
	row: ReviewRow;
	page: WorkspaceTab;
	steps: boolean;
}) {
	const { file } = row;
	if (!file.parts || (file.combined && !steps)) return <ReviewDiff row={row} diff={file.diff} page={page} />;
	return file.parts.map((part, index) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: historical steps are immutable and ordered.
		<ReviewDiff key={index} row={row} diff={part.diff} page={page} step={index} />
	));
});

export function TurnReview(props: ReviewProps) {
	const { page } = props;
	const { t } = useTranslation();
	const root = useRef<HTMLDivElement>(null);
	const changes = page.changes!;
	const files = changes.files;
	const [turn] = useState(() => historyFor(props.cwd).find((entry) => entry.key === page.key)?.number);
	const turnLabel = turn ? t("chat.reviewTurn", { number: String(turn) }) : t("sidePanel.turnChanges");
	const rows = useMemo(
		() => files.map((file) => reviewRow(file, changes.cwd, turnLabel)),
		[files, changes.cwd, turnLabel],
	);
	const comments = useReviewComments((s) => s.comments);
	const counts = useMemo(() => {
		const map = new Map<string, number>();
		for (const c of comments) {
			if (c.source === "diff" && c.turn?.key === page.key && c.body) map.set(c.path, (map.get(c.path) ?? 0) + 1);
		}
		return map;
	}, [comments, page.key]);
	const [active, setActive] = useState(0);
	const saved = turnViews(page).get(page.key);
	const [list, setList] = useState(() => saved?.list ?? true);
	const [steps, setSteps] = useState(() => saved?.steps ?? new Set<string>());
	const [closed, setClosed] = useState(() => {
		const paths = new Set(saved?.closed ?? files.slice(INITIAL_FILES).map((file) => file.path));
		if (changes.path) paths.delete(changes.path);
		return paths;
	});
	const [target, setTarget] = useState<{ index: number; commentId?: string }>();
	function jump(index: number) {
		const path = files[index]?.path;
		if (path && closed.has(path)) setClosed(toggle(closed, path));
		setTarget({ index });
	}
	useLayoutEffect(() => {
		const el = root.current;
		if (!el) return;
		const index = files.findIndex((file) => file.path === changes.path);
		if (index >= 0) {
			setClosed((prev) => (prev.has(files[index]!.path) ? toggle(prev, files[index]!.path) : prev));
			if (changes.focus) {
				const split = changes.focus.step !== undefined;
				const path = files[index]!.path;
				setSteps((prev) => (prev.has(path) === split ? prev : toggle(prev, path)));
			}
			setTarget({ index, commentId: changes.focus?.id });
		} else el.scrollTop = turnViews(page).get(page.key)?.top ?? 0;
	}, [page, changes.path, changes.focus, files]);
	useLayoutEffect(() => {
		const el = root.current;
		if (!el) return;
		if (target !== undefined) {
			const note = target.commentId && document.getElementById(`diff-comment-${target.commentId}`);
			const start = (el.children[target.index] as HTMLElement).offsetTop;
			// Keep the matching file active even when its first comment is near the header.
			const center =
				note && el.contains(note)
					? el.scrollTop + note.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 2
					: start;
			el.scrollTop = Math.max(start, center);
			setTarget(undefined);
		}
		setActive(activeSection(el));
		return () => {
			turnViews(page).set(page.key, { top: el.scrollTop, list, steps, closed });
		};
	}, [page, target, closed, list, steps]);
	const title = t("chat.reviewFiles");
	const allClosed = closed.size === files.length;
	const foldLabel = allClosed ? t("chat.reviewExpandAll") : t("chat.reviewCollapse");
	return (
		<div className="@container/review flex min-h-0 flex-1 flex-col">
			<ReviewToolbar {...props}>
				{files.length > 1 && (
					<>
						<Button
							size="icon-sm"
							variant="ghost"
							title={title}
							aria-label={title}
							aria-pressed={list}
							className="hidden aria-pressed:bg-sidebar-accent aria-pressed:text-primary @min-[44rem]/review:inline-flex"
							onClick={() => setList(!list)}
						>
							<List />
						</Button>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									size="icon-sm"
									variant="ghost"
									title={title}
									aria-label={title}
									className="@min-[44rem]/review:hidden"
								>
									<List />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="max-h-80 w-[min(85vw,22rem)] overflow-y-auto">
								{rows.map(({ file, absolutePath, relativePath, stats }, i) => (
									<DropdownMenuItem key={file.path} onSelect={() => jump(i)}>
										{i === active ? <Check className="size-4" /> : <FileIcon name={relativePath} className="size-4" />}
										<span className="min-w-0 flex-1 truncate">{relativePath}</span>
										<CommentCount count={counts.get(absolutePath)} />
										<DiffCounts {...stats} />
									</DropdownMenuItem>
								))}
							</DropdownMenuContent>
						</DropdownMenu>
						<Button
							size="icon-sm"
							variant="ghost"
							title={foldLabel}
							aria-label={foldLabel}
							onClick={() => {
								setClosed(new Set(allClosed ? [] : files.map((file) => file.path)));
								setTarget({ index: 0 });
							}}
						>
							{allClosed ? <ChevronsUpDown /> : <ChevronsDownUp />}
						</Button>
					</>
				)}
			</ReviewToolbar>
			<div className="flex min-h-0 flex-1">
				{files.length > 1 && list && (
					<nav
						aria-label={title}
						className="hidden w-[min(30%,18rem)] shrink-0 overflow-auto border-r bg-muted/20 p-2 @min-[44rem]/review:block"
					>
						<div className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
							{t("chat.editedFiles", { count: files.length })}
						</div>
						{rows.map(({ file, absolutePath, relativePath, fileName, stats }, i) => (
							<button
								key={file.path}
								type="button"
								title={relativePath}
								aria-current={i === active ? "true" : undefined}
								onClick={() => jump(i)}
								className={cn(
									"flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-xs hover:bg-muted",
									i === active && "bg-sidebar-accent text-primary shadow-[inset_2px_0_0_var(--primary)]",
								)}
							>
								<FileIcon name={fileName} className="size-4 shrink-0" />
								<span className="min-w-0 flex-1">
									<span className="block truncate font-medium">{fileName}</span>
									{relativePath !== fileName && (
										<span className="block truncate text-muted-foreground">
											{relativePath.slice(0, -fileName.length - 1)}
										</span>
									)}
								</span>
								<CommentCount count={counts.get(absolutePath)} />
								<DiffCounts {...stats} />
							</button>
						))}
					</nav>
				)}
				<div
					ref={root}
					className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-background"
					onScroll={(e) => setActive(activeSection(e.currentTarget))}
				>
					{rows.map((row, i) => {
						const { file, relativePath, fileName, stats } = row;
						const folded = closed.has(file.path);
						const showSteps = steps.has(file.path);
						return (
							<section
								key={file.path}
								onFocusCapture={() => setActive(i)}
								onPointerDown={() => setActive(i)}
								className={cn(!folded && "mb-3 last:mb-0", !allClosed && "last:min-h-full")}
							>
								<header className="sticky top-0 z-10 flex items-center gap-2 border-y border-border/65 bg-muted px-2.5 text-xs">
									<button
										type="button"
										className="flex min-w-0 flex-1 items-center gap-2 py-2.5 text-left font-medium hover:text-primary"
										title={relativePath}
										aria-expanded={!folded}
										onClick={() => setClosed(toggle(closed, file.path))}
									>
										{folded ? (
											<ChevronRight className="size-3.5 shrink-0" />
										) : (
											<ChevronDown className="size-3.5 shrink-0" />
										)}
										<FileIcon name={fileName} className="size-4 shrink-0" />
										<span className="truncate">{relativePath}</span>
									</button>
									{file.combined && !folded && (
										<Button variant="outline" size="xs" onClick={() => setSteps(toggle(steps, file.path))}>
											{showSteps ? t("chat.reviewCombined") : t("chat.reviewSteps")}
										</Button>
									)}
									<DiffCounts {...stats} />
									<OpenFileButton {...toolFileTarget(file.path, changes.cwd)} relativeTo={changes.cwd} diffs={[file]} />
								</header>
								{!folded && <ReviewBody row={row} page={page} steps={showSteps} />}
							</section>
						);
					})}
				</div>
			</div>
		</div>
	);
}
