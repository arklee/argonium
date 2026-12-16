import type { Interaction, TuiAction, TuiSettingItem, TuiView } from "@argonium/shared";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ChevronLeft, ChevronRight, Puzzle, Search, SquareTerminal, X } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { type ColorScheme, DEFAULT_DARK_SCHEME_ID } from "@/lib/color-schemes";
import { getActiveDarkScheme, useActiveDarkScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";

type TuiInteraction = Extract<Interaction, { kind: "tui" }>;
type Send = (action: TuiAction) => void;

/** How long the extension gets to close itself after Esc before the card dismisses it. */
const DISMISS_AFTER_MS = 300;
const FILTER_DEBOUNCE_MS = 150;
/** Values that read as the "on" side of a two-value setting, so it can be shown as a switch. */
const ON_VALUES = new Set(["on", "enabled", "enable", "true", "yes", "1", "开", "开启", "启用", "是"]);
const OFF_VALUES = new Set(["off", "disabled", "disable", "false", "no", "0", "关", "关闭", "停用", "否"]);

/**
 * An extension's TUI component (pi's ctx.ui.custom(), decisions D27). The backend drives the real
 * component and sends snapshots; this card shows settings and select lists as native controls and
 * anything else as a small terminal.
 */
export function TuiCard({ interaction, sessionId }: { interaction: TuiInteraction; sessionId: string }) {
	const { t } = useTranslation();
	const tuiAction = useApp((s) => s.tuiAction);
	const [busy, setBusy] = useState(false);
	const revision = useRef(interaction.revision);
	revision.current = interaction.revision;
	const dismissTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	useEffect(() => () => clearTimeout(dismissTimer.current), []);

	const send = useCallback<Send>(
		(action) => {
			const untracked = action.type === "keys" || action.type === "resize";
			if (!untracked) setBusy(true);
			void tuiAction(interaction.id, revision.current, action, sessionId).finally(() => {
				if (!untracked) setBusy(false);
			});
		},
		[interaction.id, sessionId, tuiAction],
	);

	// Esc first, so the extension runs its own close path; dismiss only if it does not close.
	const close = () => {
		send({ type: "back" });
		clearTimeout(dismissTimer.current);
		dismissTimer.current = setTimeout(() => send({ type: "dismiss" }), DISMISS_AFTER_MS);
	};

	const { view } = interaction;
	const semantic = view.mode !== "terminal";
	const breadcrumb = semantic ? view.breadcrumb : [];
	// The terminal view has no title of its own: keep the last one a semantic view had.
	const lastTitle = useRef<string>(undefined);
	if (semantic && view.title) lastTitle.current = view.title;
	const title = lastTitle.current || interaction.source || t("tui.untitled");
	const forced = view.mode === "terminal" && view.forced === true;

	const onKeyDown = (e: KeyboardEvent) => {
		if (!semantic || e.key !== "Escape" || e.nativeEvent.isComposing) return;
		e.preventDefault();
		if (breadcrumb.length > 0) send({ type: "back" });
		else close();
	};

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: Esc anywhere in the card goes back, like the TUI
		<div className="rounded-xl border bg-card p-3 shadow-sm" onKeyDown={onKeyDown}>
			<div className="mb-2 flex items-center gap-1.5 text-sm font-medium">
				{breadcrumb.length > 0 ? (
					<Button
						variant="ghost"
						size="icon-sm"
						className="-ml-1 size-6"
						title={t("tui.back")}
						disabled={busy}
						onClick={() => send({ type: "back" })}
					>
						<ChevronLeft className="size-4" />
					</Button>
				) : (
					<Puzzle className="size-4 shrink-0 text-muted-foreground" />
				)}
				{/* Root title first, then the opened submenus; the last one is the current view. */}
				<div className="flex min-w-0 flex-1 items-center gap-1">
					<span className={cn("truncate", breadcrumb.length > 0 && "text-muted-foreground")}>{title}</span>
					{breadcrumb.map((label, i) => (
						<span key={breadcrumb.slice(0, i + 1).join("\u0000")} className="flex min-w-0 items-center gap-1">
							<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
							<span className={cn("truncate", i < breadcrumb.length - 1 && "text-muted-foreground")}>{label}</span>
						</span>
					))}
				</div>
				{interaction.source && title !== interaction.source && (
					<span className="hidden truncate text-xs font-normal text-muted-foreground sm:inline">
						{interaction.source}
					</span>
				)}
				<Button
					variant="ghost"
					size="icon-sm"
					className={cn("size-6", forced && "bg-accent")}
					title={forced ? t("tui.showControls") : t("tui.showTerminal")}
					aria-pressed={forced}
					onClick={() => send({ type: "mode", mode: forced ? "auto" : "terminal" })}
				>
					<SquareTerminal className="size-4" />
				</Button>
				<Button variant="ghost" size="icon-sm" className="size-6" title={t("common.close")} onClick={close}>
					<X className="size-4" />
				</Button>
			</div>
			<TuiBody view={view} busy={busy} send={send} />
		</div>
	);
}

function TuiBody({ view, busy, send }: { view: TuiView; busy: boolean; send: Send }) {
	switch (view.mode) {
		case "settings":
			return (
				<SemanticFrame view={view} send={send}>
					<SettingsRows view={view} busy={busy} send={send} />
				</SemanticFrame>
			);
		case "select":
			return (
				<SemanticFrame view={view} send={send}>
					<SelectRows view={view} busy={busy} send={send} />
				</SemanticFrame>
			);
		case "terminal":
			return <TuiTerminal view={view} send={send} />;
	}
}

/** Text lines and the search box shared by the settings and select views. */
function SemanticFrame({
	view,
	send,
	children,
}: {
	view: Extract<TuiView, { mode: "settings" | "select" }>;
	send: Send;
	children: ReactNode;
}) {
	return (
		<>
			{view.text.length > 0 && (
				<p className="mb-2 text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
					{view.text.join("\n")}
				</p>
			)}
			{view.query !== undefined && <FilterInput query={view.query} send={send} />}
			<div className="max-h-96 overflow-y-auto">{children}</div>
		</>
	);
}

function FilterInput({ query, send }: { query: string; send: Send }) {
	const { t } = useTranslation();
	const [text, setText] = useState(query);
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
	const focused = useRef(false);
	useEffect(() => () => clearTimeout(timer.current), []);
	// Follow the backend's query (e.g. cleared by a submenu) unless the user is typing.
	useEffect(() => {
		if (!focused.current) setText(query);
	}, [query]);

	const schedule = (value: string) => {
		clearTimeout(timer.current);
		timer.current = setTimeout(() => send({ type: "filter", query: value }), FILTER_DEBOUNCE_MS);
	};

	return (
		<div className="relative mb-2">
			<Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-muted-foreground" />
			<Input
				value={text}
				placeholder={t("tui.filter")}
				className="h-8 pl-7 text-sm"
				onFocus={() => {
					focused.current = true;
				}}
				onBlur={() => {
					focused.current = false;
				}}
				onChange={(e) => {
					setText(e.target.value);
					// Wait for the IME to commit; compositionend sends the final text.
					if (!(e.nativeEvent as InputEvent).isComposing) schedule(e.target.value);
				}}
				onCompositionEnd={(e) => schedule(e.currentTarget.value)}
			/>
		</div>
	);
}

function SettingsRows({
	view,
	busy,
	send,
}: {
	view: Extract<TuiView, { mode: "settings" }>;
	busy: boolean;
	send: Send;
}) {
	const { t } = useTranslation();
	if (view.items.length === 0) return <p className="py-2 text-sm text-muted-foreground">{t("tui.empty")}</p>;
	return (
		<div className="divide-y">
			{view.items.map((item) => {
				const label = (
					<div className="min-w-0 flex-1">
						<div className="truncate text-sm">{item.label}</div>
						{item.description && (
							<div className="text-xs whitespace-pre-wrap text-muted-foreground [overflow-wrap:anywhere]">
								{item.description}
							</div>
						)}
					</div>
				);
				// Submenus and action rows (a single value: Enter makes the extension act) are clickable rows.
				const action = !item.hasSubmenu && item.values?.length === 1;
				if (item.hasSubmenu || action) {
					return (
						<button
							key={item.id}
							type="button"
							disabled={busy}
							className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-2 text-left transition-colors hover:bg-accent disabled:opacity-60"
							onClick={() => send({ type: item.hasSubmenu ? "open" : "activate", id: item.id })}
						>
							{label}
							{item.value && <span className="max-w-[50%] truncate text-xs text-muted-foreground">{item.value}</span>}
							{item.hasSubmenu && <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />}
						</button>
					);
				}
				return (
					<div key={item.id} className="flex items-center gap-3 py-2">
						{label}
						<SettingControl item={item} busy={busy} send={send} />
					</div>
				);
			})}
		</div>
	);
}

function switchSides(values: string[]): { on: string; off: string } | undefined {
	if (values.length !== 2) return undefined;
	const [a = "", b = ""] = values;
	const on = (v: string) => ON_VALUES.has(v.trim().toLowerCase());
	const off = (v: string) => OFF_VALUES.has(v.trim().toLowerCase());
	if (on(a) && off(b)) return { on: a, off: b };
	if (on(b) && off(a)) return { on: b, off: a };
	return undefined;
}

function SettingControl({ item, busy, send }: { item: TuiSettingItem; busy: boolean; send: Send }) {
	const values = item.values ?? [];
	if (values.length === 0) {
		return <span className="max-w-[50%] truncate text-xs text-muted-foreground">{item.value}</span>;
	}
	const sides = switchSides(values);
	if (sides) {
		return (
			<Switch
				checked={item.value === sides.on}
				disabled={busy}
				aria-label={item.label}
				onCheckedChange={(checked) => send({ type: "set", id: item.id, value: checked ? sides.on : sides.off })}
			/>
		);
	}
	if (values.length <= 3 && values.every((v) => v.length <= 12)) {
		return (
			<div className="flex shrink-0 rounded-md border p-0.5">
				{values.map((value) => (
					<button
						key={value}
						type="button"
						disabled={busy}
						aria-pressed={value === item.value}
						className={cn(
							"rounded px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:text-foreground disabled:opacity-60",
							value === item.value && "bg-accent text-foreground",
						)}
						onClick={() => value !== item.value && send({ type: "set", id: item.id, value })}
					>
						{value}
					</button>
				))}
			</div>
		);
	}
	return (
		<Select
			value={item.value}
			disabled={busy}
			onValueChange={(value) => value !== item.value && send({ type: "set", id: item.id, value })}
		>
			<SelectTrigger size="sm" className="h-7 max-w-[50%] text-xs" aria-label={item.label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent position="popper" align="end">
				{values.map((value) => (
					<SelectItem key={value} value={value}>
						{value}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

function SelectRows({ view, busy, send }: { view: Extract<TuiView, { mode: "select" }>; busy: boolean; send: Send }) {
	const { t } = useTranslation();
	if (view.options.length === 0) return <p className="py-2 text-sm text-muted-foreground">{t("tui.empty")}</p>;
	return (
		<div className="flex flex-col gap-0.5">
			{view.options.map((option, index) => (
				<button
					// biome-ignore lint/suspicious/noArrayIndexKey: options are positional; `pick` sends the index
					key={index}
					type="button"
					disabled={busy}
					className={cn(
						"rounded-md px-2 py-1.5 text-left transition-colors hover:bg-accent disabled:opacity-60",
						index === view.selected && "bg-accent/60",
					)}
					onClick={() => send({ type: "pick", index })}
				>
					<div className="truncate text-sm">{option.label}</div>
					{option.description && (
						<div className="text-xs whitespace-pre-wrap text-muted-foreground">{option.description}</div>
					)}
				</button>
			))}
		</div>
	);
}

const MAX_TERMINAL_ROWS = 30;
const MIN_COLUMNS = 40;
const MAX_COLUMNS = 200;

/** pi's dark theme produced the ANSI colors, so this view stays dark in both app themes. */
const TERMINAL_THEME = {
	background: "#1e1e1e",
	foreground: "#d4d4d4",
	cursor: "#1e1e1e",
	selectionBackground: "#264f78",
};

function readTuiTerminalTheme(scheme: ColorScheme) {
	if (scheme.id !== DEFAULT_DARK_SCHEME_ID && scheme.terminal) {
		return { ...scheme.terminal, cursor: scheme.terminal.background };
	}
	return TERMINAL_THEME;
}

/** Components the backend cannot map to controls: their rendered lines, with keys sent back as typed. */
function TuiTerminal({ view, send }: { view: Extract<TuiView, { mode: "terminal" }>; send: Send }) {
	const { t } = useTranslation();
	const darkScheme = useActiveDarkScheme();
	const terminalTheme = readTuiTerminalTheme(darkScheme);
	const host = useRef<HTMLDivElement>(null);
	const term = useRef<Terminal>(undefined);
	const sendRef = useRef(send);
	sendRef.current = send;
	const columnsRef = useRef(view.columns);
	columnsRef.current = view.columns;

	useEffect(() => {
		const element = host.current;
		if (!element) return;
		const instance = new Terminal({
			fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--code-font").trim() || "monospace",
			fontSize: 12.5,
			cursorBlink: false,
			// Not 0: xterm 6 throws on line feeds after a resize when there is no scrollback.
			scrollback: MAX_TERMINAL_ROWS,
			allowProposedApi: false,
			theme: readTuiTerminalTheme(getActiveDarkScheme()),
			cols: columnsRef.current,
			rows: 4,
		});
		const fitAddon = new FitAddon();
		instance.loadAddon(fitAddon);
		instance.open(element);
		term.current = instance;
		const input = instance.onData((data) => sendRef.current({ type: "keys", data }));
		// The backend renders at the width the card has room for.
		let timer: ReturnType<typeof setTimeout> | undefined;
		const observer = new ResizeObserver(() => {
			clearTimeout(timer);
			timer = setTimeout(() => {
				const proposed = fitAddon.proposeDimensions()?.cols;
				if (!proposed) return;
				const columns = Math.max(MIN_COLUMNS, Math.min(MAX_COLUMNS, proposed));
				if (columns !== columnsRef.current) sendRef.current({ type: "resize", columns });
			}, 100);
		});
		observer.observe(element);
		instance.focus();
		return () => {
			clearTimeout(timer);
			observer.disconnect();
			input.dispose();
			instance.dispose();
			term.current = undefined;
		};
	}, []);

	useEffect(() => {
		if (term.current) term.current.options.theme = terminalTheme;
	}, [terminalTheme]);

	// Every snapshot redraws the whole screen.
	useEffect(() => {
		const instance = term.current;
		if (!instance) return;
		const rows = Math.max(1, Math.min(MAX_TERMINAL_ROWS, view.lines.length));
		const visible = view.lines.slice(-rows);
		try {
			// A fresh screen each time: no cursor or wrap state carried over from the previous frame.
			instance.reset();
			if (instance.cols !== view.columns || instance.rows !== rows) instance.resize(view.columns, rows);
			instance.write(`\x1b[?25l${visible.join("\r\n")}`);
		} catch (error) {
			// A rendering glitch must not take the chat down with it; the next snapshot redraws.
			console.warn("tui terminal redraw failed", error);
		}
	}, [view.lines, view.columns]);

	return (
		<>
			<div ref={host} className="overflow-hidden rounded-md p-2" style={{ background: terminalTheme.background }} />
			<p className="mt-1.5 text-xs text-muted-foreground">{t("tui.terminalHint")}</p>
		</>
	);
}
