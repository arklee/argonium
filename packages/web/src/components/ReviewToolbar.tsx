import { ArrowLeft, Check, ChevronDown, GitBranch, History, Maximize2, Minimize2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { DiffStat } from "@/components/DiffView";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { titleText } from "@/lib/format";
import { historyFor } from "@/lib/review-history";
import { cn } from "@/lib/utils";
import { loadHistory, useApp } from "@/stores/app";
import { useSidePanel, type WorkspaceTab } from "@/stores/side-panel";

export interface ReviewProps {
	page: WorkspaceTab;
	cwd: string;
	expanded: boolean;
	onExpand: () => void;
	git: boolean;
}

export function ReviewToolbar({
	page,
	cwd,
	expanded,
	onExpand,
	git,
	children,
}: ReviewProps & { children?: ReactNode }) {
	const { t } = useTranslation();
	const onlyReview = useSidePanel((s) => s.tabs.length === 1);
	const [turns, setTurns] = useState(() => historyFor(cwd));
	const [loading, setLoading] = useState(false);
	const current = turns.find((turn) => turn.key === page.key);
	const turnLabel = (number: number) => t("chat.reviewTurn", { number: String(number) });
	const toggle = expanded ? t("chat.reviewDock") : t("chat.reviewExpand");
	const activeStyle = "bg-card text-foreground shadow-xs ring-1 ring-border/65 hover:bg-card";
	return (
		<div
			data-tauri-drag-region={expanded || onlyReview ? "deep" : undefined}
			className={cn(
				"@container/toolbar flex shrink-0 flex-wrap items-center gap-1 border-b border-border/70 px-2 py-2",
				(expanded || onlyReview) && "window-side-panel-header",
			)}
		>
			<Button
				variant="ghost"
				size="sm"
				className="gap-1 px-1 @min-[42.5rem]/panels:hidden"
				onClick={() => useSidePanel.getState().setOpen(false)}
			>
				<ArrowLeft />
				{t("sidePanel.reviewChat")}
			</Button>
			<div className="inline-flex items-center gap-0.5 rounded-lg bg-muted/65 p-0.5 text-muted-foreground">
				<DropdownMenu
					onOpenChange={(open) => {
						if (!open) return;
						setTurns(historyFor(cwd));
						const { activeSessionId: id, sessionStates } = useApp.getState();
						if (!id || !sessionStates[id]?.history) return;
						setLoading(true);
						void loadHistory(id, true)
							.then(() => {
								if (useApp.getState().activeSessionId === id) setTurns(historyFor(cwd));
							})
							.catch(() => toast.error(t("review.turnUnavailable")))
							.finally(() => setLoading(false));
					}}
				>
					<DropdownMenuTrigger asChild>
						<Button
							size="sm"
							variant="ghost"
							aria-label={t("chat.reviewTurns")}
							title={t("chat.reviewSource")}
							className={cn("gap-1 px-1.5 @min-[24rem]/toolbar:px-2", page.changes && activeStyle)}
						>
							<History className="hidden @min-[24rem]/toolbar:block" />
							{current ? turnLabel(current.number) : t("chat.reviewTurns")}
							<ChevronDown className="size-3 opacity-70" />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent
						align="start"
						className="max-h-[min(24rem,65vh)] w-[min(22rem,86vw)] border-border shadow-xl"
					>
						{(loading || !turns.length) && (
							<p className="p-3 text-xs text-muted-foreground">{t(loading ? "common.loading" : "chat.reviewEmpty")}</p>
						)}
						{turns.map((turn) => (
							<DropdownMenuItem
								key={turn.key}
								className="gap-2 py-2"
								onSelect={() => {
									const panel = useSidePanel.getState();
									if (!panel.tabs.includes(page) || turn.key === page.key) return;
									panel.selectTab({ key: turn.key, slot: "files", changes: { cwd, files: turn.files } });
								}}
							>
								<span className="w-4 shrink-0">
									{turn.key === page.key && <Check className="size-4 text-primary" />}
								</span>
								<span className="min-w-0 flex-1">
									<span className="flex items-center justify-between gap-2 text-xs font-medium">
										{turnLabel(turn.number)}
										<span className="text-muted-foreground">{t("chat.editedFiles", { count: turn.files.length })}</span>
									</span>
									<span className="block truncate text-xs text-muted-foreground">
										{titleText(turn.prompt || turn.files[0]!.path)}
									</span>
								</span>
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
				{git && (
					<Button
						size="sm"
						variant="ghost"
						aria-label={t("sidePanel.changes")}
						aria-pressed={!page.changes}
						className={cn("gap-1 px-1.5 @min-[24rem]/toolbar:px-2", !page.changes && activeStyle)}
						onClick={() => useSidePanel.getState().show("git")}
					>
						<GitBranch className="hidden @min-[24rem]/toolbar:block" />
						<span className="hidden @min-[24rem]/toolbar:inline">{t("sidePanel.changes")}</span>
						<span className="@min-[24rem]/toolbar:hidden">{t("sidePanel.reviewWorkspace")}</span>
					</Button>
				)}
			</div>
			{page.changes && (
				<span className="hidden px-1 text-xs @min-[27rem]/toolbar:inline-flex" title={t("chat.reviewSource")}>
					<DiffStat diffs={page.changes.files} />
				</span>
			)}
			<div className="flex-1" />
			{children}
			<Button
				variant="ghost"
				size="sm"
				title={toggle}
				aria-label={toggle}
				className="px-1.5 @max-[42.5rem]/panels:hidden"
				onClick={onExpand}
			>
				{expanded ? <Minimize2 /> : <Maximize2 />}
				<span className="hidden @min-[31rem]/toolbar:inline">{toggle}</span>
			</Button>
		</div>
	);
}
