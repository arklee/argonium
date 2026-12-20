import type { FileDiff } from "@argonium/shared";
import { ChevronDown, ChevronUp, FileDiff as FileDiffIcon } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { DiffCounts, diffStats } from "@/components/DiffView";
import { FileIcon } from "@/components/FileIcon";
import { FilePathMenuItems, OpenFileButton } from "@/components/FileLink";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { resolveFilePaths, toolFileTarget } from "@/lib/file-links";
import type { TurnChange } from "@/lib/transcript/build";
import { useItemOpen } from "@/lib/transcript/disclosure";
import { cn } from "@/lib/utils";
import { UndoEdits } from "./UndoEdits";

export const COLLAPSED_FILE_LIMIT = 3;
export const AUTO_EXPAND_MAX = 4;

export function splitDisplayPath(path: string, cwd?: string): { dir: string; sep: string; name: string; full: string } {
	const { relativePath } = resolveFilePaths(path, cwd);
	const slash = Math.max(relativePath.lastIndexOf("/"), relativePath.lastIndexOf("\\"));
	if (slash < 0) return { dir: "", sep: "", name: relativePath, full: relativePath };
	return {
		dir: relativePath.slice(0, slash),
		sep: relativePath[slash] ?? "/",
		name: relativePath.slice(slash + 1),
		full: relativePath,
	};
}

export function visibleTurnChanges<T>(
	items: readonly T[],
	expanded: boolean,
): { visible: readonly T[]; hiddenCount: number; collapsible: boolean } {
	const collapsible = items.length > AUTO_EXPAND_MAX;
	if (collapsible && !expanded) {
		return {
			visible: items.slice(0, COLLAPSED_FILE_LIMIT),
			hiddenCount: items.length - COLLAPSED_FILE_LIMIT,
			collapsible,
		};
	}
	return { visible: items, hiddenCount: 0, collapsible };
}

/** Inline summary card listing files changed in a finished turn, with progressive disclosure for long lists. */
export function TurnChangesCard({
	sessionId,
	turnId,
	changes,
	cwd,
}: {
	sessionId?: string;
	turnId: string;
	changes: readonly TurnChange[];
	cwd?: string;
}) {
	const { t } = useTranslation();
	const files = useFileNavigation();
	const [expanded, setExpanded] = useItemOpen(`turn-changes:${turnId}`);

	const { entries, total } = useMemo(() => {
		let added = 0;
		let removed = 0;
		const mapped = changes.map((change) => {
			const stats = diffStats(change.diff);
			added += stats.added;
			removed += stats.removed;
			return { change, stats, display: splitDisplayPath(change.path, cwd) };
		});
		return { entries: mapped, total: { added, removed } };
	}, [changes, cwd]);

	if (entries.length === 0 || total.added + total.removed === 0) return null;

	const { visible, hiddenCount, collapsible } = visibleTurnChanges(entries, expanded);
	const title = t("chat.editedFiles", { count: entries.length });
	const edits = changes.filter((change) => change.editIds?.length);
	const openChanges = () => files?.open({ turnId, changes, relativeTo: cwd });

	const openDiff = (change: FileDiff) => {
		files?.open({ turnId, changes, path: change.path, relativeTo: cwd });
	};
	const openFile = (change: FileDiff) => {
		files?.open({ ...toolFileTarget(change.path, cwd), relativeTo: cwd, diffs: [change], view: "file" });
	};

	return (
		<section
			aria-label={title}
			data-turn-changes
			className="mt-3 overflow-hidden rounded-2xl border border-border/70 bg-card shadow-[0_1px_3px_rgb(0_0_0/0.03),0_6px_16px_-10px_rgb(0_0_0/0.08)] dark:shadow-[inset_0_1px_0_rgb(255_255_255/0.04)]"
		>
			<div className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-border/55 bg-foreground/[0.02] px-3.5 py-2">
				<button
					type="button"
					disabled={!files}
					onClick={openChanges}
					title={t("sidePanel.turnChanges")}
					className="flex flex-1 items-center gap-2 text-left"
				>
					<FileDiffIcon className="size-4 shrink-0 text-muted-foreground" />
					<span className="flex flex-wrap items-center gap-x-2 text-sm font-medium whitespace-nowrap">
						{title}
						<DiffCounts added={total.added} removed={total.removed} />
					</span>
				</button>
				{sessionId && cwd && edits.length > 0 && <UndoEdits sessionId={sessionId} cwd={cwd} edits={edits} />}
				<Button type="button" size="xs" variant="outline" disabled={!files} onClick={openChanges}>
					{t("chat.viewFileChanges")}
				</Button>
			</div>
			<ul
				className={cn("py-1", collapsible && expanded && "argon-scroll-fade max-h-[min(320px,45vh)] overflow-y-auto")}
			>
				{visible.map(({ change, stats, display }) => (
					<ContextMenu key={change.path}>
						<ContextMenuTrigger asChild>
							<li className="group/change mx-1.5 flex items-center rounded-xl transition-colors hover:bg-foreground/[0.045]">
								<button
									type="button"
									disabled={!files}
									title={display.full}
									onClick={() => openDiff(change)}
									className="flex min-w-0 flex-1 items-center gap-2 px-2 py-1.5 text-left disabled:cursor-default"
								>
									<FileIcon name={display.name} className="size-3.5 shrink-0" />
									<span className="flex min-w-0 flex-1 items-baseline gap-2 overflow-hidden text-sm">
										<span className="max-w-full shrink-0 truncate font-medium text-foreground">{display.name}</span>
										{display.dir && (
											<span className="min-w-0 truncate text-xs text-muted-foreground">{display.dir}</span>
										)}
									</span>
									{change.undone && <span className="text-xs text-muted-foreground">{t("chat.undone")}</span>}
									<DiffCounts added={stats.added} removed={stats.removed} />
								</button>
								<OpenFileButton
									{...toolFileTarget(change.path, cwd)}
									relativeTo={cwd}
									diffs={[change]}
									className="mr-1.5 opacity-0 group-hover/change:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
								/>
							</li>
						</ContextMenuTrigger>
						<ContextMenuContent>
							<ContextMenuItem disabled={!files} onSelect={() => openDiff(change)}>
								{t("chat.viewFileChanges")}
							</ContextMenuItem>
							<ContextMenuItem disabled={!files} onSelect={() => openFile(change)}>
								{t("files.open")}
							</ContextMenuItem>
							<ContextMenuSeparator />
							<FilePathMenuItems target={change.path} cwd={cwd} />
						</ContextMenuContent>
					</ContextMenu>
				))}
			</ul>
			{collapsible && (
				<button
					type="button"
					aria-expanded={expanded}
					onClick={() => setExpanded(!expanded)}
					className="flex w-full items-center gap-1.5 border-t border-border/60 px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-muted/45 hover:text-foreground"
				>
					<span>{expanded ? t("chat.showFewerFiles") : t("chat.showMoreFiles", { count: hiddenCount })}</span>
					{expanded ? <ChevronUp className="size-3.5" /> : <ChevronDown className="size-3.5" />}
				</button>
			)}
		</section>
	);
}
