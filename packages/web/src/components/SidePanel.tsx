import { MoreHorizontal, PanelRight, PanelRightClose } from "lucide-react";
import {
	Activity,
	type CSSProperties,
	memo,
	type RefObject,
	useCallback,
	useEffect,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
import { useTranslation } from "react-i18next";
import { ResizeHandle } from "@/components/ResizeHandle";
import { ReviewCommentsTray } from "@/components/ReviewComments";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { shortcutLabels } from "@/lib/shortcuts";
import { computeSidePanelTabLayout, type SidePanelTabLayout } from "@/lib/side-panel-tabs";
import { cn } from "@/lib/utils";
import { useSlot } from "@/slots/hooks";
import { useApp } from "@/stores/app";
import { SIDE_PANEL_CHAT_MIN_WIDTH, SIDE_PANEL_MIN_WIDTH, useSidePanel } from "@/stores/side-panel";

const TAB_BAR_GAP_PX = 2;
const MORE_BUTTON_WIDTH_PX = 28;

function sameArray(a: readonly string[], b: readonly string[]): boolean {
	return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameTabLayout(a: SidePanelTabLayout, b: SidePanelTabLayout): boolean {
	return a.mode === b.mode && sameArray(a.visibleIds, b.visibleIds) && sameArray(a.overflowIds, b.overflowIds);
}

/**
 * Compute how the side-panel tabs fit inside `container`: full labels -> active-only label ->
 * icon-only -> icon-only with an overflow menu.
 */
function useAdaptiveTabLayout(
	containerRef: RefObject<HTMLDivElement | null>,
	fullProbeRef: RefObject<HTMLDivElement | null>,
	iconProbeRef: RefObject<HTMLDivElement | null>,
	tabIds: readonly string[],
	activeId: string,
	language: string,
): SidePanelTabLayout {
	const [layout, setLayout] = useState<SidePanelTabLayout>(() => ({
		mode: "full",
		visibleIds: [...tabIds],
		overflowIds: [],
	}));

	const tabIdsKey = tabIds.join("\0");

	const measure = useCallback(() => {
		const container = containerRef.current;
		const fullProbe = fullProbeRef.current;
		const iconProbe = iconProbeRef.current;
		if (!container || !fullProbe || !iconProbe) return;

		const ids = tabIdsKey ? tabIdsKey.split("\0") : [];
		const fullWidths = Array.from(fullProbe.children, (el) => el.getBoundingClientRect().width);
		const iconWidths = Array.from(iconProbe.children, (el) => el.getBoundingClientRect().width);
		const next = computeSidePanelTabLayout({
			containerWidth: container.clientWidth,
			tabIds: ids,
			activeId,
			fullWidths,
			iconWidths,
			moreButtonWidth: MORE_BUTTON_WIDTH_PX,
			gap: TAB_BAR_GAP_PX,
		});
		setLayout((prev) => (sameTabLayout(prev, next) ? prev : next));
	}, [containerRef, fullProbeRef, iconProbeRef, tabIdsKey, activeId]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: Re-measure when language or tabs change.
	useLayoutEffect(() => {
		measure();
	}, [measure, language]);

	useEffect(() => {
		const container = containerRef.current;
		const fullProbe = fullProbeRef.current;
		const iconProbe = iconProbeRef.current;
		if (!container || !fullProbe || !iconProbe) return;
		const observer = new ResizeObserver(measure);
		observer.observe(container);
		observer.observe(fullProbe);
		observer.observe(iconProbe);
		return () => observer.disconnect();
	}, [containerRef, fullProbeRef, iconProbeRef, measure]);

	return layout;
}

/** Header button that shows or hides the side panel. */
export function SidePanelToggle() {
	const { t } = useTranslation();
	const open = useSidePanel((s) => s.open);
	const toggle = useSidePanel((s) => s.toggle);
	const label = t(open ? "sidePanel.hide" : "sidePanel.show", { shortcut: shortcutLabels.toggleSidePanel });
	return (
		<Button variant="ghost" size="icon-xs" aria-label={label} title={label} aria-pressed={open} onClick={toggle}>
			<PanelRight />
		</Button>
	);
}

/** The right side panel for the session at `cwd`: a tab bar over the active tab's content. */
export const SidePanel = memo(function SidePanel({ cwd }: { cwd: string }) {
	const { t, i18n } = useTranslation();
	const tabs = useSlot("sidePanel.tab");
	const open = useSidePanel((s) => s.open);
	const active = useSidePanel((s) => s.tab);
	const width = useSidePanel((s) => s.width);
	const setWidth = useSidePanel((s) => s.setWidth);
	const show = useSidePanel((s) => s.show);
	const setOpen = useSidePanel((s) => s.setOpen);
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
	const tabContainer = useRef<HTMLDivElement>(null);
	const fullProbe = useRef<HTMLDivElement>(null);
	const iconProbe = useRef<HTMLDivElement>(null);
	const [resizing, setResizing] = useState(false);
	const [mounted, setMounted] = useState(open);
	useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		const timer = window.setTimeout(() => setMounted(false), 200);
		return () => window.clearTimeout(timer);
	}, [open]);

	const tab = tabs.find((x) => x.id === active) ?? tabs[0];
	const tabIds = tabs.map((x) => x.id);
	const layout = useAdaptiveTabLayout(
		tabContainer,
		fullProbe,
		iconProbe,
		tabIds,
		tab?.id ?? "",
		i18n.resolvedLanguage ?? i18n.language,
	);
	if (!tab) return null;
	const hideLabel = t("sidePanel.hide", { shortcut: shortcutLabels.toggleSidePanel });
	const tabById = new Map(tabs.map((x) => [x.id, x]));
	const visibleTabs =
		layout.visibleIds.length > 0
			? layout.visibleIds.map((id) => tabById.get(id)).filter((x): x is (typeof tabs)[number] => Boolean(x))
			: tabs;
	const overflowTabs = layout.overflowIds
		.map((id) => tabById.get(id))
		.filter((x): x is (typeof tabs)[number] => Boolean(x));

	return (
		<>
			<div className="contents @max-[42.5rem]/panels:hidden">
				<ResizeHandle
					label={t("sidePanel.resize")}
					disabled={!open}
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
				style={{ "--side-panel-width": width === undefined ? "min(44rem, 50cqw)" : `${width}px` } as CSSProperties}
				className={cn(
					"sliding-side-panel shrink-0 overflow-hidden @max-[42.5rem]/panels:absolute @max-[42.5rem]/panels:inset-y-0 @max-[42.5rem]/panels:right-0 @max-[42.5rem]/panels:z-10",
					!resizing && "transition-[width] duration-200 ease-out motion-reduce:transition-none",
				)}
				onKeyDown={(e) => {
					if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing) return;
					if (e.target instanceof HTMLElement && e.target.isContentEditable) return;
					setOpen(false);
				}}
			>
				<div className="sliding-side-panel-content flex h-full flex-col border-l border-foreground/[0.06] bg-background">
					<div className="window-side-panel-header flex h-12 shrink-0 items-center gap-1 px-2">
						<div ref={tabContainer} className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden">
							{/* Hidden measurement strips for computing full / compact / icons / overflow modes */}
							<div
								ref={fullProbe}
								aria-hidden="true"
								className="pointer-events-none invisible absolute top-0 left-0 flex w-max items-center gap-0.5"
							>
								{tabs.map((x) => {
									const Icon = x.icon;
									return (
										<span
											key={x.id}
											className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap"
										>
											<Icon className="size-4" />
											{x.title(t)}
											{x.badge && <x.badge />}
										</span>
									);
								})}
							</div>
							<div
								ref={iconProbe}
								aria-hidden="true"
								className="pointer-events-none invisible absolute top-0 left-0 flex w-max items-center gap-0.5"
							>
								{tabs.map((x) => {
									const Icon = x.icon;
									return (
										<span
											key={x.id}
											className="flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-sm whitespace-nowrap"
										>
											<Icon className="size-4" />
											{x.badge && <x.badge />}
										</span>
									);
								})}
							</div>

							<div className="flex min-w-0 items-center gap-0.5" role="tablist">
								{visibleTabs.map((x) => {
									const Icon = x.icon;
									const selected = x.id === tab.id;
									const showLabel = layout.mode === "full" || (layout.mode === "compact" && selected);
									const tabTitle = x.title(t);
									return (
										<button
											key={x.id}
											type="button"
											role="tab"
											aria-selected={selected}
											onClick={() => show(x.id)}
											title={showLabel ? undefined : tabTitle}
											aria-label={showLabel ? undefined : tabTitle}
											className={cn(
												"flex h-7 shrink-0 items-center rounded-md text-sm whitespace-nowrap text-muted-foreground hover:bg-muted hover:text-foreground",
												showLabel ? "gap-1.5 px-2" : "gap-1 px-1.5",
												selected && "bg-muted font-medium text-foreground",
											)}
										>
											<Icon className="size-4" />
											{showLabel && tabTitle}
											{x.badge && <x.badge />}
										</button>
									);
								})}
							</div>

							{overflowTabs.length > 0 && (
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<button
											type="button"
											title={t("sidePanel.moreTabs")}
											aria-label={t("sidePanel.moreTabs")}
											className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
										>
											<MoreHorizontal className="size-4" />
										</button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="w-auto min-w-40">
										{overflowTabs.map((x) => {
											const Icon = x.icon;
											return (
												<DropdownMenuItem key={x.id} onSelect={() => show(x.id)}>
													<Icon className="size-4" />
													<span className="flex-1 truncate">{x.title(t)}</span>
													{x.badge && <x.badge />}
												</DropdownMenuItem>
											);
										})}
									</DropdownMenuContent>
								</DropdownMenu>
							)}
						</div>
						<Button
							variant="ghost"
							size="icon-xs"
							className="hidden shrink-0 @max-[42.5rem]/panels:inline-flex"
							aria-label={hideLabel}
							title={hideLabel}
							onClick={() => setOpen(false)}
						>
							<PanelRightClose />
						</Button>
					</div>
					<div role="tabpanel" className="flex min-h-0 flex-1 flex-col">
						{tabs.map(({ id, component: Content, keepAlive }) => {
							const visible = (open || mounted) && id === tab.id;
							if (!visible && !keepAlive) return null;
							return (
								<Activity key={id} mode={visible ? "visible" : "hidden"}>
									<Content key={cwd} cwd={cwd} />
								</Activity>
							);
						})}
					</div>
					<ReviewCommentsTray cwd={cwd} />
				</div>
			</aside>
		</>
	);
});
