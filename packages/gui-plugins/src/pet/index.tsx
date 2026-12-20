import type { ActivitySession, GuiHost, GuiReminders, OverlayApi, Reminder, Text } from "@argonium/gui-sdk";
import { cn } from "cn";
import { ArrowUpRight, Bell, CheckCircle2, CircleAlert, Ellipsis, Loader2, Moon, Pin, X, XCircle } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { petLayout } from "./layout.ts";
import { usePetMood } from "./mood.ts";
import { scales, updatePrefs, usePrefs } from "./prefs.ts";
import { enqueueReminder } from "./reminders.ts";
import { builtinSkin, SkinView, useRegisteredSkins, useSkin } from "./skin-view.tsx";
import { SkinSettings } from "./skins-settings.tsx";

/**
 * The built-in pet (D59). Uses only the public SDK: both overlay entries (one shown at a time, chosen by
 * the user), the activity projection and a global settings section, so a third-party module could build
 * the same thing.
 */
export default function activate(host: GuiHost) {
	const { activity, useOverlay, desktopWindows } = host.gui;
	if (!activity || !useOverlay) return;
	const component = function PetOverlay() {
		return <Pet host={host} sessions={activity.useSessions()} overlay={useOverlay()} />;
	};
	const common = {
		id: "pet",
		title: (t: Text) => t("pet.title"),
		icon: "sparkles",
		size: petLayout(builtinSkin.manifest.size, 1).collapsed,
		component,
	};
	const disposeWindow = host.gui.add("overlay.window", {
		...common,
		useEnabled: () => {
			const { enabled, placement } = usePrefs();
			return enabled && (!desktopWindows || placement === "window");
		},
	});
	const disposeDesktop = desktopWindows
		? host.gui.add("overlay.desktop", {
				...common,
				windowFallback: true,
				useEnabled: () => {
					const { enabled, placement } = usePrefs();
					return enabled && placement === "desktop";
				},
			})
		: undefined;
	const disposeSettings = host.gui.add("settings.section", {
		id: "pet",
		scope: "global",
		title: (t) => t("pet.title"),
		description: (t) => t("pet.description"),
		icon: "sparkles",
		component: () => <PetSettings host={host} />,
	});
	return () => {
		disposeSettings();
		disposeDesktop?.();
		disposeWindow();
	};
}

const PANEL_WIDTH = 300;
const BUBBLE_WIDTH = 240;
const MENU_WIDTH = 200;
function useViewport(overlay: OverlayApi) {
	const [viewport, setViewport] = useState<{ width: number; height: number }>();
	const { kind, window: win } = overlay;
	useLayoutEffect(() => {
		if (kind !== "window") return;
		// Match the in-window host's 16px inset on each side.
		const update = () =>
			setViewport({ width: Math.max(80, win.innerWidth - 32), height: Math.max(96, win.innerHeight - 32) });
		update();
		win.addEventListener("resize", update);
		return () => win.removeEventListener("resize", update);
	}, [kind, win]);
	return viewport;
}

function basename(path: string) {
	const parts = path.split(/[\\/]+/).filter(Boolean);
	return parts.at(-1) ?? path;
}

/** Non-blocking reminders fold away after this long; ones that need the user stay. */
const BUBBLE_MS = 8000;
const PEEK_MS = 420;
const LEAVE_MS = 300;

function Pet({
	host,
	sessions,
	overlay,
}: {
	host: GuiHost;
	sessions: readonly ActivitySession[];
	overlay: OverlayApi;
}) {
	const t = host.gui.useT();
	const { scale, placement, dnd, skin: skinId } = usePrefs();
	const skin = useSkin(skinId, useRegisteredSkins(host));
	const { box, collapsed, maxWidth, aboveHeight } = petLayout(skin.manifest.size, scale, useViewport(overlay));
	const { center, below, space, dock } = overlay.placement ?? {
		center: undefined,
		below: false,
		space: Infinity,
		dock: undefined,
	};
	const { width, height } = dock ? { width: 36, height: 44 } : collapsed;
	const mood = usePetMood(sessions);
	const [view, setView] = useState<"peek" | "panel" | "menu">();
	const [poked, setPoked] = useState(false);
	const hoverTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const cancelHover = useCallback(() => clearTimeout(hoverTimer.current), []);
	useEffect(() => cancelHover, [cancelHover]);
	useEffect(() => {
		if (!poked) return;
		const timer = setTimeout(() => setPoked(false), 600);
		return () => clearTimeout(timer);
	}, [poked]);
	useLayoutEffect(() => {
		if (dock || overlay.dragging) {
			cancelHover();
			setView(undefined);
		}
	}, [dock, overlay.dragging, cancelHover]);
	const open = view === "panel" || view === "peek";
	const root = useRef<HTMLDivElement>(null);
	const above = useRef<HTMLDivElement>(null);
	const awaiting = sessions.filter((x) => x.status === "awaiting").length;
	const running = sessions.filter((x) => x.status === "running").length;
	const { ApprovalCard } = host.gui;

	// Reminders the user routed to the pet (D59). The host decides what and when; we only show them.
	const [reminders, setReminders] = useState<readonly Reminder[]>([]);
	const onReminder = useCallback((reminder: Reminder) => {
		setReminders((list) => enqueueReminder(list, reminder));
	}, []);
	const onClose = useCallback((key: string) => setReminders((list) => list.filter((x) => x.key !== key)), []);
	// Do not disturb withdraws the channel: the host then sends what is still open as system notifications.
	useEffect(() => {
		if (dnd) setReminders([]);
	}, [dnd]);
	const bubble = reminders.at(-1);
	useEffect(() => {
		if (!bubble || bubble.kind === "input") return;
		const timer = setTimeout(() => onClose(bubble.key), BUBBLE_MS);
		return () => clearTimeout(timer);
	}, [bubble, onClose]);
	const showBubble = !dock && !view && !!bubble && !dnd && !overlay.dragging;
	const canPeek = !dnd && (!bubble || !!dock) && !overlay.dragging && sessions.length > 0;
	useEffect(() => {
		if (canPeek) return;
		cancelHover();
		setView((was) => (was === "peek" ? undefined : was));
	}, [canPeek, cancelHover]);

	// Measure at the final width, not the old (possibly 36px) frame width.
	const frameWidth = Math.min(
		maxWidth,
		Math.max(width, open ? PANEL_WIDTH : view === "menu" ? MENU_WIDTH : BUBBLE_WIDTH),
	);
	const panelStyle = {
		width: frameWidth - 8,
		maxHeight: Math.max(0, Math.min(aboveHeight, space - 8)),
		...(below ? { top: height + 8 } : { bottom: height + 8 }),
	};
	const resize = overlay.resize;
	useLayoutEffect(() => {
		const handle = { width, height };
		if ((!view && !showBubble) || !above.current) {
			resize(handle, handle);
			return;
		}
		const measure = () =>
			resize({ width: frameWidth, height: height + (above.current?.offsetHeight ?? 0) + 8 }, handle);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(above.current);
		return () => observer.disconnect();
	}, [view, showBubble, width, height, frameWidth, resize]);

	useEffect(() => {
		if (!view) return;
		const doc = overlay.document;
		const onDown = (event: PointerEvent) => {
			if (!root.current?.contains(event.target as Node)) setView(undefined);
		};
		const onKey = (event: KeyboardEvent) => {
			if (event.key === "Escape") setView(undefined);
		};
		const onBlur = () => setView(undefined);
		if (overlay.kind === "desktop") overlay.window.addEventListener("blur", onBlur);
		doc.addEventListener("pointerdown", onDown, true);
		doc.addEventListener("keydown", onKey);
		return () => {
			doc.removeEventListener("pointerdown", onDown, true);
			doc.removeEventListener("keydown", onKey);
			overlay.window.removeEventListener("blur", onBlur);
		};
	}, [view, overlay]);

	const status = [
		dnd && t("pet.dnd"),
		awaiting ? t("pet.awaiting", { count: awaiting }) : "",
		running ? t("pet.running", { count: running }) : "",
		!awaiting && !running && !dnd && (sessions.length ? t("pet.results") : t(`pet.mood.${mood}`)),
		dock && !dnd && bubble?.title,
	]
		.filter(Boolean)
		.join(" · ");
	const badge = awaiting || running;
	const openSession = (id: string) => {
		setView(undefined);
		overlay.openSession(id);
	};
	const state = dnd ? "sleep" : mood;
	const dragging = overlay.dragging && skin.manifest.states.drag;
	const poke = poked && !dnd && skin.manifest.states.poke && (mood === "idle" || mood === "sleep");

	return (
		<div
			ref={root}
			className="pointer-events-none relative h-full w-full [&_[data-overlay-hit]]:pointer-events-auto"
			onPointerEnter={(event) => {
				cancelHover();
				if (event.pointerType !== "mouse" || event.buttons || view || !canPeek) return;
				hoverTimer.current = setTimeout(() => setView((was) => was ?? "peek"), PEEK_MS);
			}}
			onPointerLeave={() => {
				cancelHover();
				// Leave enough time to cross the transparent gap between the ball and the list.
				if (view === "peek" && !above.current?.contains(overlay.document.activeElement))
					hoverTimer.current = setTimeout(() => setView((was) => (was === "peek" ? undefined : was)), LEAVE_MS);
			}}
			onPointerDownCapture={cancelHover}
		>
			{!dnd && host.gui.reminders && (
				<ReminderChannel reminders={host.gui.reminders} onShow={onReminder} onClose={onClose} />
			)}
			{open && (
				<div
					ref={above}
					style={panelStyle}
					data-overlay-hit
					role="dialog"
					aria-label={t("pet.title")}
					className="absolute inset-x-1 flex flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-md"
				>
					<div className="flex shrink-0 items-center gap-1 border-b py-1.5 pr-2 pl-3">
						<span className="flex-1 truncate text-xs font-medium text-muted-foreground">{status}</span>
						{view === "peek" && (
							<button
								type="button"
								onClick={() => setView("panel")}
								title={t("pet.pin")}
								aria-label={t("pet.pin")}
								className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<Pin className="size-3.5" />
							</button>
						)}
						{overlay.showMain && (
							<button
								type="button"
								onClick={() => {
									setView(undefined);
									overlay.showMain?.();
								}}
								title={t("pet.showMain")}
								aria-label={t("pet.showMain")}
								className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
							>
								<ArrowUpRight className="size-4" />
							</button>
						)}
						<button
							type="button"
							onClick={() => setView("menu")}
							title={t("pet.menu")}
							aria-label={t("pet.menu")}
							className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<Ellipsis className="size-4" />
						</button>
						<button
							type="button"
							onClick={() => setView(undefined)}
							title={t("pet.dismiss")}
							aria-label={t("pet.dismiss")}
							className="rounded-md p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
						>
							<X className="size-3.5" />
						</button>
					</div>
					{sessions.length === 0 ? (
						<p className="px-3 py-4 text-center text-xs text-muted-foreground">{t("pet.empty")}</p>
					) : (
						<ul className="min-h-0 max-h-[22rem] divide-y overflow-y-auto">
							{sessions.map((item) => (
								<li key={item.id} className="py-1">
									<button
										type="button"
										onClick={() => openSession(item.id)}
										className="flex w-full items-center gap-2.5 px-3 py-1.5 text-left hover:bg-accent"
									>
										<StatusIcon status={item.status} />
										<span className="min-w-0 flex-1">
											<span className="block truncate text-sm">{item.title || t("pet.untitled")}</span>
											<span className="block truncate text-xs text-muted-foreground">
												{basename(item.cwd)} · {t(`pet.status.${item.status}`)}
											</span>
										</span>
									</button>
									{/* Mounting an approval card attaches to the session. Hover stays read-only. */}
									{view === "panel" && item.status === "awaiting" && ApprovalCard && (
										<ApprovalCard sessionId={item.id} />
									)}
								</li>
							))}
						</ul>
					)}
				</div>
			)}
			{view === "menu" && (
				<div
					ref={above}
					style={panelStyle}
					data-overlay-hit
					role="menu"
					className="absolute inset-x-1 flex flex-col overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-md"
				>
					{host.gui.desktopWindows && (
						<MenuItem
							onSelect={() => {
								setView(undefined);
								if (placement === "desktop") overlay.showMain?.();
								updatePrefs({ placement: placement === "desktop" ? "window" : "desktop" });
							}}
						>
							{placement === "desktop" ? t("pet.moveToWindow") : t("pet.moveToDesktop")}
						</MenuItem>
					)}
					<MenuItem onSelect={() => updatePrefs({ scale: scales.find((x) => x > scale) ?? scales[0] })}>
						{t("pet.sizeIs", { size: t(sizeLabels[scales.find((x) => x === scale) ?? 1]) })}
					</MenuItem>
					<MenuItem
						onSelect={() => {
							setView(undefined);
							updatePrefs({ dnd: !dnd });
						}}
					>
						{dnd ? t("pet.dndOff") : t("pet.dndOn")}
					</MenuItem>
					{host.gui.openSettings && (
						<MenuItem
							onSelect={() => {
								setView(undefined);
								host.gui.openSettings?.("pet");
							}}
						>
							{t("pet.settings")}
						</MenuItem>
					)}
					{reminders.length > 0 && (
						<MenuItem
							onSelect={() => {
								setView(undefined);
								setReminders([]);
							}}
						>
							{t("pet.clearBubbles")}
						</MenuItem>
					)}
					<MenuItem
						onSelect={() => {
							setView(undefined);
							updatePrefs({ enabled: false });
						}}
					>
						{t("pet.hide")}
					</MenuItem>
				</div>
			)}
			{showBubble && bubble && (
				<div ref={above} style={panelStyle} data-overlay-hit className="absolute inset-x-1">
					<button
						type="button"
						onClick={() => {
							onClose(bubble.key);
							if (bubble.kind === "input") setView("panel");
							else if (bubble.sessionId) overlay.openSession(bubble.sessionId);
						}}
						className={cn(
							"w-full rounded-2xl border bg-popover py-2 pr-8 pl-3 text-left text-popover-foreground shadow-md hover:bg-accent",
							bubble.kind === "input" && "border-amber-400/70",
							bubble.kind === "error" && "border-destructive/50",
						)}
					>
						<span className="flex items-center gap-1.5 text-sm font-medium">
							<BubbleIcon kind={bubble.kind} />
							<span className="min-w-0 flex-1 truncate">{bubble.title}</span>
						</span>
						{(bubble.body || bubble.source) && (
							<span className="mt-0.5 block truncate text-xs text-muted-foreground">
								{[bubble.source, bubble.body].filter(Boolean).join(" · ")}
							</span>
						)}
					</button>
					<button
						type="button"
						onClick={() => onClose(bubble.key)}
						aria-label={t("pet.dismiss")}
						className="absolute top-1 right-1 rounded-full p-1.5 text-muted-foreground hover:bg-accent hover:text-foreground"
					>
						<X className="size-3" />
					</button>
					<span
						style={{ left: center === undefined ? "50%" : `clamp(16px, ${center - 4}px, 100% - 16px)` }}
						className={cn(
							"absolute size-3 -translate-x-1/2 rotate-45 bg-popover",
							below ? "-top-1.5 border-l border-t" : "-bottom-1.5 border-r border-b",
						)}
					/>
				</div>
			)}
			<button
				type="button"
				data-overlay-hit
				data-overlay-drag
				onClick={() => {
					setPoked(true);
					setView((was) => (was === "panel" || was === "menu" ? undefined : "panel"));
				}}
				onContextMenu={(event) => {
					event.preventDefault();
					setView((was) => (was === "menu" ? undefined : "menu"));
				}}
				aria-expanded={!!view}
				aria-label={`${t("pet.title")}: ${status}`}
				title={view === "peek" ? t("pet.pin") : view ? t("pet.dismiss") : canPeek ? undefined : status}
				className={cn(
					"group absolute flex -translate-x-1/2 touch-none cursor-grab items-center justify-center outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing",
					dock ? "border bg-popover/95 shadow-sm hover:bg-accent" : "rounded-full",
					dock === "left" && "rounded-r-2xl border-l-0",
					dock === "right" && "rounded-l-2xl border-r-0",
				)}
				style={{
					...(dock ? { width, height } : box),
					left: center ?? "50%",
					...(below ? { top: dock ? 0 : height - box.height } : { bottom: 0 }),
				}}
			>
				<SkinView
					skin={skin}
					state={dragging ? "drag" : poke ? "poke" : state}
					width={dock ? 30 : box.width}
					height={dock ? 30 : box.height}
					className={cn(
						"pointer-events-none drop-shadow-sm motion-safe:transition-transform",
						overlay.dragging
							? "motion-safe:-rotate-12"
							: "motion-safe:group-hover:scale-105 motion-safe:group-active:scale-95",
						dnd && "opacity-60",
					)}
				/>
				{dnd && !dock && (
					<span className="absolute bottom-1 left-1 flex size-5 items-center justify-center rounded-full bg-popover text-muted-foreground shadow">
						<Moon className="size-3" />
					</span>
				)}
				{(badge > 0 || (dock && !dnd && bubble)) && (
					<span
						className={cn(
							"absolute rounded-full shadow",
							dock
								? "top-0.5 right-1 size-2"
								: "top-1 right-1 flex h-5 min-w-5 items-center justify-center px-1.5 text-[11px] font-semibold",
							awaiting ? "bg-amber-400 text-amber-950" : "bg-primary text-primary-foreground",
						)}
					>
						{!dock && badge}
					</span>
				)}
			</button>
		</div>
	);
}

/** Mounted while the pet takes reminders; unmounting hands them back to system notifications. */
function ReminderChannel({
	reminders,
	onShow,
	onClose,
}: {
	reminders: GuiReminders;
	onShow(reminder: Reminder): void;
	onClose(key: string): void;
}) {
	reminders.useChannel({ show: onShow, close: onClose });
	return null;
}

function MenuItem({ onSelect, children }: { onSelect(): void; children: ReactNode }) {
	return (
		<button
			type="button"
			role="menuitem"
			onClick={onSelect}
			className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-sm hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
		>
			{children}
		</button>
	);
}

function BubbleIcon({ kind }: { kind: Reminder["kind"] }) {
	switch (kind) {
		case "input":
			return <CircleAlert className="size-3.5 shrink-0 text-amber-500" />;
		case "completed":
			return <CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />;
		case "error":
			return <XCircle className="size-3.5 shrink-0 text-destructive" />;
		default:
			return <Bell className="size-3.5 shrink-0 text-muted-foreground" />;
	}
}

function StatusIcon({ status }: { status: ActivitySession["status"] }) {
	switch (status) {
		case "awaiting":
			return <CircleAlert className="size-4 shrink-0 text-amber-500" />;
		case "running":
			return <Loader2 className="size-4 shrink-0 text-primary motion-safe:animate-spin" />;
		case "completed":
			return <CheckCircle2 className="size-4 shrink-0 text-emerald-500" />;
		case "error":
			return <XCircle className="size-4 shrink-0 text-destructive" />;
	}
}

const sizeLabels: Record<(typeof scales)[number], string> = {
	0.75: "pet.sizes.small",
	1: "pet.sizes.medium",
	1.25: "pet.sizes.large",
	1.5: "pet.sizes.xlarge",
};

function PetSettings({ host }: { host: GuiHost }) {
	const t: Text = host.gui.useT();
	const prefs = usePrefs();
	const { Switch, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } = host.ui;
	return (
		<div className="divide-y divide-foreground/[0.06] border-t border-foreground/[0.08]">
			<Row label={t("pet.show")} description={t("pet.showDescription")}>
				<Switch
					checked={prefs.enabled}
					onCheckedChange={(enabled) => updatePrefs({ enabled })}
					aria-label={t("pet.show")}
				/>
			</Row>
			{host.gui.desktopWindows && (
				<Row label={t("pet.placement")} description={t("pet.placementDescription")}>
					<Select
						value={prefs.placement}
						onValueChange={(value) => updatePrefs({ placement: value === "window" ? "window" : "desktop" })}
					>
						<SelectTrigger size="sm" className="min-w-32" aria-label={t("pet.placement")}>
							<SelectValue />
						</SelectTrigger>
						<SelectContent position="popper">
							<SelectItem value="desktop">{t("pet.placements.desktop")}</SelectItem>
							<SelectItem value="window">{t("pet.placements.window")}</SelectItem>
						</SelectContent>
					</Select>
				</Row>
			)}
			<Row label={t("pet.size")}>
				<Select value={String(prefs.scale)} onValueChange={(value) => updatePrefs({ scale: Number(value) })}>
					<SelectTrigger size="sm" className="min-w-32" aria-label={t("pet.size")}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent position="popper">
						{scales.map((scale) => (
							<SelectItem key={scale} value={String(scale)}>
								{t(sizeLabels[scale])}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</Row>
			<Row label={t("pet.dnd")} description={t("pet.dndDescription")}>
				<Switch checked={prefs.dnd} onCheckedChange={(dnd) => updatePrefs({ dnd })} aria-label={t("pet.dnd")} />
			</Row>
			<SkinSettings host={host} />
		</div>
	);
}

function Row({ label, description, children }: { label: string; description?: string; children: React.ReactNode }) {
	return (
		<div className="flex items-center justify-between gap-6 py-3.5">
			<div className="min-w-0">
				<div className="text-sm">{label}</div>
				{description && (
					<div className="mt-0.5 max-w-[56ch] text-[13px] leading-[1.45] text-muted-foreground">{description}</div>
				)}
			</div>
			<div className="flex shrink-0 items-center">{children}</div>
		</div>
	);
}
