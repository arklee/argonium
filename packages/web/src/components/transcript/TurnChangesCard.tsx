import type { FileDiff } from "@argonium/shared";
import { ChevronDown, ChevronUp, FileDiff as FileDiffIcon } from "lucide-react";
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { DiffCounts, diffStats } from "@/components/DiffView";
import { FileIcon } from "@/components/FileIcon";
import { FilePathMenuItems, OpenFileButton } from "@/components/FileLink";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { resolveFileLinkPaths } from "@/lib/file-links";
import { useItemOpen } from "@/lib/transcript/disclosure";
import { cn } from "@/lib/utils";

export const COLLAPSED_FILE_LIMIT = 3;
export const AUTO_EXPAND_MAX = 4;

export function splitDisplayPath(path: string, cwd?: string): { dir: string; sep: string; name: string; full: string } {
	const { relativePath } = resolveFileLinkPaths(path, cwd);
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
	turnId,
	changes,
	cwd,
}: {
	turnId: string;
	changes: readonly FileDiff[];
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

	const openDiff = (change: FileDiff) => {
		files?.open({ turnId, changes, path: change.path, relativeTo: cwd });
	};
	const openFile = (change: FileDiff) => {
		files?.open({ target: change.path, relativeTo: cwd, diffs: [change], view: "file" });
	};

	return (
		<section
			aria-label={title}
			data-turn-changes
			className="mt-2 overflow-hidden rounded-lg border border-border/70 bg-card/70"
		>
			<button
				type="button"
				disabled={!files}
				onClick={() => files?.open({ turnId, changes, relativeTo: cwd })}
				title={t("sidePanel.turnChanges")}
				className="flex w-full items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5 text-left hover:bg-muted/60"
			>
				<FileDiffIcon className="size-3.5 shrink-0 text-muted-foreground" />
				<span className="min-w-0 truncate text-xs font-medium text-foreground">{title}</span>
				<DiffCounts added={total.added} removed={total.removed} />
			</button>
			<ul
				className={cn(
					"divide-y divide-border/40",
					collapsible && expanded && "argon-scroll-fade max-h-[min(320px,45vh)] overflow-y-auto",
				)}
			>
				{visible.map(({ change, stats, display }) => (
					<ContextMenu key={change.path}>
						<ContextMenuTrigger asChild>
							<li className="group/change flex items-center transition-colors hover:bg-muted/45">
								<button
									type="button"
									disabled={!files}
									title={display.full}
									onClick={() => openDiff(change)}
									className="flex min-w-0 flex-1 items-center gap-2 px-3 py-1.5 text-left disabled:cursor-default"
								>
									<FileIcon name={display.name} className="size-3.5 shrink-0" />
									<span className="flex min-w-0 flex-1 items-baseline overflow-hidden text-[0.9em]">
										{display.sep && (
											<>
												{display.dir && <span className="min-w-0 truncate text-muted-foreground">{display.dir}</span>}
												<span className="shrink-0 text-muted-foreground">{display.sep}</span>
											</>
										)}
										<span className="max-w-full shrink-0 truncate font-medium text-foreground">{display.name}</span>
									</span>
									<DiffCounts added={stats.added} removed={stats.removed} />
								</button>
								<OpenFileButton
									target={change.path}
									relativeTo={cwd}
									diffs={[change]}
									className="mr-1.5 opacity-0 group-hover/change:opacity-100 focus-visible:opacity-100"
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
