import {
	Compass,
	FileCode2,
	FileDiff,
	FolderTree,
	PanelRight,
	PanelRightClose,
	Plus,
	SquareTerminal,
	X,
} from "lucide-react";
import { Activity, type CSSProperties, memo, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { FileIcon, resolveFileIconId } from "@/components/FileIcon";
import { FilePathMenuItems } from "@/components/FileLink";
import { useFileTabActions } from "@/components/FilePanel";
import { PlanReview } from "@/components/PlanApprovalCard";
import { ResizeHandle } from "@/components/ResizeHandle";
import { ReviewCommentsTray } from "@/components/ReviewComments";
import { ReviewToolbar } from "@/components/ReviewToolbar";
import { TurnReview } from "@/components/TurnReview";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from "@/components/ui/context-menu";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { newTerminal } from "@/gui/adapters/panel-commands";
import { setDraggedPath } from "@/lib/file-drag";
import { fileLinkIconName, resolveFileLinkPaths } from "@/lib/file-links";
import { basename } from "@/lib/format";
import { shortcutLabels } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import type { SlotEntry } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { SIDE_PANEL_CHAT_MIN_WIDTH, SIDE_PANEL_MIN_WIDTH, useSidePanel } from "@/stores/side-panel";
import type { TerminalLaunch } from "@/stores/terminal-workspace";

/** Header button that shows or hides the side panel. */
export function SidePanelToggle() {
	const { t } = useTranslation();
	const open = useSidePanel((s) => s.open);
	const toggle = useSidePanel((s) => s.toggle);
	const label = t(open ? "sidePanel.hide" : "sidePanel.show", { shortcut: shortcutLabels.toggleSidePanel });
	return (
		<Button variant="ghost" size="icon-sm" aria-label={label} title={label} aria-pressed={open} onClick={toggle}>
			<PanelRight />
		</Button>
	);
}

function TerminalName({ launch }: { launch: TerminalLaunch }) {
	const { t } = useTranslation();
	const state = useStore(launch);
	return <>{state.title || t("terminal.untitled", { index: state.index })}</>;
}

function TabStrip({ cwd, slots }: { cwd: string; slots: SlotEntry<"sidePanel.tab">[] }) {
	const { t } = useTranslation();
	const { tabs, selected, selectTab, closeTab, moveTab, detached, setOpen } = useSidePanel();
	const { files, dirty, dialog, requestClose, saveAll, setActiveFile } = useFileTabActions(cwd);
	const current = useRef<HTMLButtonElement>(null);
	const dragging = useRef<string>(undefined);
	const active = useRef<HTMLDivElement>(null);
	const hide = t("sidePanel.hide", { shortcut: shortcutLabels.toggleSidePanel });
	const canStart = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("terminal"),
	);
	const factories = slots.map((tab) => ({
		id: tab.id,
		preload: tab.preload,
		Icon: tab.id === "files" ? FolderTree : tab.icon,
		label:
			tab.id === "files"
				? t("sidePanel.fileTree")
				: tab.id === "git"
					? t("sidePanel.changes")
					: tab.id === "terminal"
						? t("terminal.new")
						: tab.title(t),
		open: () => (tab.id === "terminal" ? void newTerminal(cwd) : selectTab({ key: tab.id, slot: tab.id })),
	}));
	const choices = detached.filter((page) => page.terminal && canStart);
	useLayoutEffect(() => {
		if (!selected || !active.current || !current.current) return;
		const viewport = active.current.getBoundingClientRect();
		const button = current.current.getBoundingClientRect();
		if (button.left < viewport.left) active.current.scrollLeft += button.left - viewport.left;
		else if (button.right + 24 > viewport.right) active.current.scrollLeft += button.right + 24 - viewport.right;
	}, [selected]);
	return (
		<>
			<div
				data-tauri-drag-region="deep"
				className="window-side-panel-header flex h-12 shrink-0 items-center gap-1 border-b border-border/50 bg-background/85 px-2 backdrop-blur-md"
			>
				<div
					ref={active}
					role="tablist"
					className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none]"
					onWheel={(event) => {
						if (!event.deltaX) event.currentTarget.scrollLeft += event.deltaY;
					}}
				>
					{tabs.map((page) => {
						const file = files.find((f) => f.key === page.fileKey);
						const factory = factories.find((x) => x.id === page.slot);
						const Icon = page.plan
							? Compass
							: page.review
								? FileDiff
								: page.terminal || page.job
									? SquareTerminal
									: factory?.Icon;
						const label = file
							? basename(fileLinkIconName(file.target, !file.literal))
							: page.plan
								? page.plan.interaction.title || t("planMode.proposedPlan")
								: page.review
									? t("sidePanel.review")
									: (page.job?.title ?? factory?.label ?? page.slot);
						const unsaved = file?.resolved && dirty.has(file.resolved);
						const chosen = selected === page.key;
						const close = () => (file ? requestClose([file]) : closeTab(page.key));
						const slot = slots.find((x) => x.id === page.slot);
						return (
							<ContextMenu key={page.key}>
								<ContextMenuTrigger asChild>
									{/* biome-ignore lint/a11y/noStaticElementInteractions: Drag handle around separate selection and close buttons. */}
									<div
										data-tauri-drag-region="false"
										draggable
										className={cn(
											"group/tab flex h-7 max-w-44 shrink-0 items-center rounded-md text-[12.5px] text-muted-foreground transition-colors hover:bg-foreground/[0.045] hover:text-foreground",
											chosen &&
												"bg-foreground/[0.075] font-medium text-foreground hover:bg-foreground/[0.075] dark:bg-white/[0.11] dark:hover:bg-white/[0.11]",
										)}
										onDragStart={(e) => {
											dragging.current = page.key;
											if (file) {
												const { absolutePath, relativePath, fileName } = resolveFileLinkPaths(
													file.resolved ?? file.target,
													file.cwd ?? cwd,
												);
												setDraggedPath(e.dataTransfer, {
													path: absolutePath,
													ref: relativePath,
													name: fileName,
													isDir: false,
												});
											}
										}}
										onDragEnd={() => {
											dragging.current = undefined;
										}}
										onDragOver={(e) => {
											if (dragging.current) e.preventDefault();
										}}
										onDrop={(e) => {
											if (dragging.current) {
												e.preventDefault();
												moveTab(dragging.current, page.key);
												dragging.current = undefined;
											}
										}}
									>
										<button
											type="button"
											role="tab"
											ref={chosen ? current : undefined}
											aria-selected={chosen}
											title={
												file?.resolved ??
												file?.target ??
												page.changes?.files.map((f) => f.path).join("\n") ??
												(page.terminal ? undefined : label)
											}
											className="flex h-full min-w-0 items-center gap-1.5 pl-2 pr-1"
											onClick={() => {
												if (file) setActiveFile(cwd, file.key);
												selectTab(page);
											}}
											onAuxClick={(e) => {
												if (e.button === 1) close();
											}}
										>
											{file ? (
												resolveFileIconId(label) === "codeBlue" ? (
													<FileCode2 aria-hidden="true" className="size-3.5 shrink-0" />
												) : (
													<FileIcon name={label} className="size-3.5 shrink-0" />
												)
											) : (
												Icon && <Icon className="size-3.5 shrink-0" />
											)}
											<span className="truncate">
												{page.terminal ? <TerminalName launch={page.terminal} /> : label}
											</span>
											{slot?.badge && <slot.badge />}
										</button>
										<button
											type="button"
											aria-label={t("sidePanel.closeTab")}
											title={t("sidePanel.closeTab")}
											onClick={close}
											className={cn(
												"mr-0.5 flex size-5 items-center justify-center rounded-sm text-muted-foreground/75 transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:opacity-100 group-hover/tab:opacity-100",
												!chosen && !unsaved && "opacity-0 max-sm:opacity-100",
											)}
										>
											{unsaved && (
												<span className="m-0.5 block size-2 rounded-full bg-current group-hover/tab:hidden" />
											)}
											<X className={cn("size-3", unsaved && "hidden group-hover/tab:block")} />
										</button>
									</div>
								</ContextMenuTrigger>
								<ContextMenuContent>
									<ContextMenuItem onSelect={close}>{t("sidePanel.closeTab")}</ContextMenuItem>
									{file && (
										<>
											<ContextMenuItem onSelect={() => requestClose(files.filter((f) => f !== file))}>
												{t("files.closeOthers")}
											</ContextMenuItem>
											<ContextMenuItem
												onSelect={() =>
													requestClose(
														files.filter((f) => tabs.findIndex((p) => p.fileKey === f.key) > tabs.indexOf(page)),
													)
												}
											>
												{t("files.closeRight")}
											</ContextMenuItem>
											<ContextMenuItem
												onSelect={() => requestClose(files.filter((f) => !f.resolved || !dirty.has(f.resolved)))}
											>
												{t("files.closeSaved")}
											</ContextMenuItem>
											<ContextMenuItem onSelect={() => requestClose(files)}>{t("files.closeAll")}</ContextMenuItem>
											{dirty.size > 0 && <ContextMenuItem onSelect={saveAll}>{t("files.saveAll")}</ContextMenuItem>}
											<FilePathMenuItems target={file.resolved ?? file.target} cwd={file.cwd ?? cwd} />
										</>
									)}
								</ContextMenuContent>
							</ContextMenu>
						);
					})}
				</div>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button variant="ghost" size="icon-xs" aria-label={t("sidePanel.newTab")} title={t("sidePanel.newTab")}>
							<Plus />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-44">
						{factories.map(({ id, label, Icon, open, preload }) => (
							<DropdownMenuItem key={id} onSelect={open} onPointerEnter={preload} onFocus={preload}>
								<Icon className="size-4" />
								{label}
							</DropdownMenuItem>
						))}
						{choices.length > 0 && <DropdownMenuSeparator />}
						{choices.map((page) => (
							<DropdownMenuItem key={page.key} onSelect={() => selectTab(page)}>
								<SquareTerminal />
								{t("sidePanel.resume")} · <TerminalName launch={page.terminal!} />
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
				<Button variant="ghost" size="icon-xs" title={hide} aria-label={hide} onClick={() => setOpen(false)}>
					<PanelRightClose />
				</Button>
			</div>
			{!tabs.length && (
				<div className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-auto p-6">
					<div className="w-full max-w-64 space-y-0.5 rounded-2xl border border-border/70 bg-card/50 p-2 shadow-2xs">
						<h3 className="px-3 pt-1.5 pb-2 text-[11.5px] font-medium text-muted-foreground">{t("sidePanel.empty")}</h3>
						{factories.map(({ id, label, Icon, open, preload }) => (
							<Button
								key={id}
								variant="ghost"
								className="h-9 w-full justify-start gap-2.5 rounded-lg px-3 text-[13px] hover:bg-foreground/[0.05]"
								onPointerEnter={preload}
								onFocus={preload}
								onClick={open}
							>
								<Icon className="size-4 text-muted-foreground" />
								{label}
							</Button>
						))}
						{choices.map((page) => (
							<Button
								key={page.key}
								variant="ghost"
								className="h-9 w-full justify-start gap-2.5 rounded-lg px-3 text-[13px]"
								onClick={() => selectTab(page)}
							>
								<SquareTerminal className="size-4 text-muted-foreground" />
								{t("sidePanel.resume")} · <TerminalName launch={page.terminal!} />
							</Button>
						))}
					</div>
				</div>
			)}
			{dialog}
		</>
	);
}

export const SidePanel = memo(function SidePanel({ cwd }: { cwd: string }) {
	const { t } = useTranslation();
	const slots = useSlot("sidePanel.tab");
	const { open, width, setWidth, setOpen, tabs, selected } = useSidePanel();
	const page = tabs.find((x) => x.key === selected);
	const [resizing, setResizing] = useState(false);
	const [review, setReview] = useState<number | string>();
	const reviewKey = page?.plan ? page.key : page?.review?.id;
	const expanded = review !== undefined && review === reviewKey && open;
	const pendingCount = useApp((s) => {
		const id = s.activeSessionId;
		return id
			? (s.sessionStates[id]?.pendingInteractions.filter((i) => i.id !== page?.plan?.interaction.id).length ?? 0)
			: 0;
	});
	const reviewProps = {
		cwd,
		expanded,
		onExpand: () => setReview(expanded ? undefined : reviewKey),
		git: slots.some((slot) => slot.id === "git"),
	};
	useLayoutEffect(() => {
		if (!expanded) setReview(undefined);
	}, [expanded]);
	const panel = useRef<HTMLElement>(null);
	useLayoutEffect(
		() =>
			useSidePanel.getState().bindHost({
				activeSession: () => {
					const { activeSessionId, sessionStates } = useApp.getState();
					return activeSessionId ? sessionStates[activeSessionId] : undefined;
				},
				// Follow this panel's container query, not the window width or a duplicated breakpoint.
				coversMain: () => !!panel.current && getComputedStyle(panel.current).position === "absolute",
			}),
		[],
	);
	return (
		<>
			<div className="contents @max-[42.5rem]/panels:hidden">
				<ResizeHandle
					label={t("sidePanel.resize")}
					disabled={!open || expanded}
					onResizingChange={setResizing}
					width={width ?? 0}
					min={SIDE_PANEL_MIN_WIDTH}
					direction={-1}
					measure={() => panel.current?.getBoundingClientRect().width ?? 0}
					onReset={() => setWidth(undefined)}
					onResize={(next) => {
						const room =
							(panel.current?.parentElement?.clientWidth ?? Number.POSITIVE_INFINITY) - SIDE_PANEL_CHAT_MIN_WIDTH;
						setWidth(Math.round(Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(room, next))));
					}}
				/>
			</div>
			<aside
				ref={panel}
				aria-label={t("sidePanel.label")}
				inert={!open}
				aria-hidden={!open}
				data-open={open}
				data-review-expanded={expanded || undefined}
				style={{ "--side-panel-width": width === undefined ? "min(44rem, 50cqw)" : `${width}px` } as CSSProperties}
				className={cn(
					"sliding-side-panel shrink-0 overflow-hidden @max-[42.5rem]/panels:absolute @max-[42.5rem]/panels:inset-y-0 @max-[42.5rem]/panels:right-0 @max-[42.5rem]/panels:z-10",
					!resizing && !expanded && "panel-motion",
				)}
				onKeyDown={(e) => {
					if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
					if (e.target instanceof HTMLElement && (e.target.isContentEditable || e.target.matches("input,textarea")))
						return;
					if (expanded) return setReview(undefined);
					setOpen(false);
				}}
			>
				<div className="sliding-side-panel-content flex h-full flex-col border-l border-border/55 bg-background">
					<div
						className={cn(
							"contents",
							expanded && "hidden",
							page?.review && tabs.length === 1 && "@max-[42.5rem]/panels:hidden",
						)}
					>
						<TabStrip cwd={cwd} slots={slots} />
					</div>
					{page && open && (
						<div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
							{page.plan && (
								<PlanReview
									key={page.key}
									plan={page.plan}
									cwd={cwd}
									expanded={expanded}
									onExpand={reviewProps.onExpand}
								/>
							)}
							{page.changes && (
								<TurnReview key={JSON.stringify([page.review?.id, page.key])} page={page} {...reviewProps} />
							)}
							{page.slot === "git" && (
								<ReviewToolbar key={JSON.stringify([page.review?.id, page.key])} page={page} {...reviewProps} />
							)}
							{!page.plan && !page.changes && !slots.some((x) => x.id === page.slot) && (
								<p className="p-4 text-sm text-muted-foreground">{t("sidePanel.unavailable")}</p>
							)}
							{slots.map(({ id, component: Content, keepAlive }) => {
								const visible = !page.plan && !page.changes && id === page.slot;
								if (!visible && !(keepAlive && tabs.some((x) => x.slot === id))) return null;
								return (
									<Activity key={id} mode={visible ? "visible" : "hidden"}>
										<Content cwd={cwd} />
									</Activity>
								);
							})}
						</div>
					)}
					{open && pendingCount > 0 && (
						<button
							type="button"
							className={cn(
								"shrink-0 border-t bg-amber-500/10 px-3 py-2 text-sm text-amber-800 hover:bg-amber-500/15 dark:text-amber-300",
								!expanded && "@min-[42.5rem]/panels:hidden",
							)}
							onClick={() => {
								const id = useApp.getState().activeSessionId;
								if (id) useSidePanel.getState().returnToChat(id, cwd);
							}}
						>
							{t("approval.return", { count: pendingCount })}
						</button>
					)}
					{open && !page?.plan && <ReviewCommentsTray cwd={cwd} />}
				</div>
			</aside>
		</>
	);
});
