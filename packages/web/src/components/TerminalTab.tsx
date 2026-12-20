import type { TerminalInfo } from "@argonium/shared";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ArrowDown, ArrowUp, MessageSquarePlus, Pencil, RotateCw, Search, Square, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useStore } from "zustand";
import { Button } from "@/components/ui/button";
import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { Input } from "@/components/ui/input";
import { useFileNavigation } from "@/gui/adapters/file-navigation";
import { newTerminal } from "@/gui/adapters/panel-commands";
import { copyClipboardText } from "@/lib/clipboard";
import { useComposer } from "@/lib/composer-insert";
import { openWebLink } from "@/lib/external-links";
import { DEFAULT_SIZE } from "@/lib/fonts";
import { mac } from "@/lib/shortcuts";
import { terminalFileLinks } from "@/lib/terminal-links";
import { followTerminal, type TerminalSession, watchTerminals } from "@/lib/terminal-session";
import { getActiveScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import type { TerminalLaunch } from "@/stores/terminal-workspace";

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/** Only attach the terminal the user opened. List updates supply status, never navigation. */
export function TerminalTab({ cwd }: { cwd: string }) {
	const tab = useSidePanel((s) => s.tabs.find((page) => page.key === s.selected));
	return tab?.terminal ? <TerminalContent key={tab.key} cwd={cwd} launch={tab.terminal} tabKey={tab.key} /> : null;
}

function TerminalContent({ cwd, launch, tabKey }: { cwd: string; launch: TerminalLaunch; tabKey: string }) {
	const { t } = useTranslation();
	const { terminalId: active, error: launchError, index, initialTitle } = useStore(launch);
	const owner = useApp((s) => s.activeSessionId);
	const [session, setSession] = useState<TerminalSession>();
	const [terminals, setTerminals] = useState<TerminalInfo[]>();
	const [error, setError] = useState<string>();
	const [editingId, setEditingId] = useState<string>();
	const [editingTitle, setEditingTitle] = useState("");
	const [oscTitle, setOscTitle] = useState("");
	const [searchOpenFor, setSearchOpenFor] = useState<string>();
	const notify = useEffectEvent((error: unknown) => {
		toast.error(errorText(error));
	});

	useLayoutEffect(() => {
		let bound: TerminalSession | undefined;
		// Revoke this screen synchronously, including A → B → A in one render.
		function sync() {
			const { activeSessionId, sessionStates, connection, environment } = useApp.getState();
			const activeCwd = activeSessionId ? sessionStates[activeSessionId]?.cwd : undefined;
			const next =
				activeSessionId === owner &&
				active &&
				activeCwd === cwd &&
				connection?.status === "connected" &&
				connection.environment.id === environment?.id &&
				connection.capabilities.includes("terminal")
					? connection
					: undefined;
			if (bound?.connection === next) return;
			bound?.dispose();
			bound = next
				? watchTerminals(getClient(), cwd, {
						update(list) {
							launch.setState({ missing: !list.some((info) => info.terminalId === active) });
							setTerminals(list);
							setError(undefined);
						},
						failed: (error) => setError(errorText(error)),
						notify,
					})
				: undefined;
			setSession(bound);
			setTerminals(undefined);
			setError(undefined);
			setEditingId(undefined);
			setOscTitle("");
			setSearchOpenFor(undefined);
		}
		const stop = useApp.subscribe(sync);
		sync();
		return () => {
			stop();
			bound?.dispose();
		};
	}, [cwd, owner, active, launch]);

	const shown = terminals?.find((item) => item.terminalId === active);
	useEffect(() => {
		if (!shown) return;
		const title = shown.title === initialTitle ? undefined : shown.title;
		if (launch.getState().title !== title) launch.setState({ title });
	}, [shown, launch, initialTitle]);
	if (launchError || error) return <p className="p-4 text-sm text-destructive">{launchError || error}</p>;
	if (!session || !terminals || !active)
		return <p className="p-4 text-sm text-muted-foreground">{t("common.loading")}</p>;
	if (!shown) return <p className="p-4 text-sm text-muted-foreground">{t("terminal.none")}</p>;
	const title = (shown.title !== initialTitle && shown.title) || t("terminal.untitled", { index });
	const commitRename = () => {
		setEditingId(undefined);
		if (editingTitle.trim() !== shown.title) session.rename(active, editingTitle.trim());
	};
	const terminate = async () => {
		if (!session.current() || !window.confirm(t("sidePanel.confirmTerminate", { title }))) return;
		try {
			await session.client.request("terminal.close", { terminalId: active });
			launch.forget();
			if (session.current()) useSidePanel.getState().closeTab(tabKey, true);
		} catch (e) {
			toast.error(errorText(e));
		}
	};
	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-8 items-center gap-1 border-b px-2 text-xs text-muted-foreground">
				<span
					className={cn(
						"size-1.5 shrink-0 rounded-full",
						shown.status === "running" ? "bg-emerald-500" : "bg-muted-foreground/40",
					)}
				/>
				{editingId ? (
					<Input
						autoFocus
						className="h-6 flex-1"
						value={editingTitle}
						onChange={(e) => setEditingTitle(e.target.value)}
						onBlur={commitRename}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Escape") {
								e.preventDefault();
								setEditingId(undefined);
							}
							if (e.key === "Enter") {
								e.preventDefault();
								commitRename();
							}
						}}
					/>
				) : (
					<span className="flex-1 truncate font-mono" title={cwd}>
						{oscTitle || cwd}
					</span>
				)}
				{session.connection.status === "connected" && session.connection.capabilities.includes("terminal.rename") && (
					<Button
						size="icon-xs"
						variant="ghost"
						title={t("terminal.renameHint")}
						onClick={() => {
							setEditingId(active);
							setEditingTitle(shown.title || "");
						}}
					>
						<Pencil />
					</Button>
				)}
				<Button
					size="icon-xs"
					variant="ghost"
					title={t("terminal.search")}
					onClick={() => setSearchOpenFor(searchOpenFor ? undefined : active)}
				>
					<Search />
				</Button>
				<Button size="icon-xs" variant="ghost" title={t("sidePanel.terminate")} onClick={() => void terminate()}>
					<Square />
				</Button>
			</div>
			<TerminalView
				key={active}
				session={session}
				info={shown}
				launch={launch}
				searchOpen={searchOpenFor === active}
				onOpenSearch={() => setSearchOpenFor(active)}
				onCloseSearch={() => setSearchOpenFor(undefined)}
				onTitleChange={setOscTitle}
				onRestart={() => void newTerminal(cwd)}
			/>
		</div>
	);
}

function readTerminalFont() {
	const style = getComputedStyle(document.documentElement);
	return {
		fontFamily: style.getPropertyValue("--code-font").trim() || "monospace",
		fontSize: Number.parseFloat(style.getPropertyValue("--code-font-size")) || DEFAULT_SIZE.code,
	};
}

function readTheme() {
	const terminal = getActiveScheme().terminal;
	if (terminal) return { ...terminal };
	const styles = getComputedStyle(document.documentElement);
	const color = (name: string) => styles.getPropertyValue(name).trim();
	const dark = document.documentElement.classList.contains("dark");
	return {
		background: color("--background") || (dark ? "#0a0a0a" : "#ffffff"),
		foreground: color("--foreground") || (dark ? "#fafafa" : "#0a0a0a"),
		cursor: color("--foreground") || (dark ? "#fafafa" : "#0a0a0a"),
		selectionBackground: dark ? "#ffffff40" : "#00000030",
	};
}

/** One terminal's screen: an xterm.js view kept in step with the backend by `seq`. */
// Keep a scrolled-back viewport within the retained PTY history. A screen at the bottom keeps following.
const viewports = new WeakMap<TerminalLaunch, number>();
function TerminalView({
	session,
	info,
	launch,
	searchOpen,
	onOpenSearch,
	onCloseSearch,
	onTitleChange,
	onRestart,
}: {
	session: TerminalSession;
	info: TerminalInfo;
	launch: TerminalLaunch;
	searchOpen: boolean;
	onOpenSearch: () => void;
	onCloseSearch: () => void;
	onTitleChange: (title: string) => void;
	onRestart: () => void;
}) {
	const { t } = useTranslation();
	const { cwd, client, current } = session;
	const composer = useComposer(cwd);
	const seq = useRef<number>(undefined);
	const host = useRef<HTMLDivElement>(null);
	const term = useRef<Terminal>(undefined);
	const fit = useRef<FitAddon>(undefined);
	const search = useRef<SearchAddon>(undefined);
	const searchInput = useRef<HTMLInputElement>(null);
	const [selection, setSelection] = useState("");
	const [searchQuery, setSearchQuery] = useState("");
	const [caseSensitive, setCaseSensitive] = useState(false);
	const [useRegex, setUseRegex] = useState(false);
	const running = info.status === "running";
	const runningRef = useRef(running);
	runningRef.current = running;
	const onOpenSearchRef = useRef(onOpenSearch);
	onOpenSearchRef.current = onOpenSearch;
	const onTitleChangeRef = useRef(onTitleChange);
	onTitleChangeRef.current = onTitleChange;
	const files = useFileNavigation(cwd);
	// OSC 8 can display an unrelated label. Preserve xterm’s confirmation for these links.
	const confirmLink = useEffectEvent((url: string) => {
		if (window.confirm(`${t("markdown.openExternalLink")}\n\n${url}`)) void openWebLink(url);
	});
	const filesRef = useRef(files);
	filesRef.current = files;

	// Create the xterm instance once per terminal.
	useEffect(() => {
		const element = host.current;
		if (!element) return;
		const instance = new Terminal({
			...readTerminalFont(),
			cursorBlink: true,
			scrollback: 5000,
			allowProposedApi: false,
			linkHandler: { activate: (_, url) => confirmLink(url) },
			theme: readTheme(),
		});
		const fitAddon = new FitAddon();
		const searchAddon = new SearchAddon();
		const webLinksAddon = new WebLinksAddon((_, url) => void openWebLink(url));
		instance.loadAddon(fitAddon);
		instance.loadAddon(searchAddon);
		instance.loadAddon(webLinksAddon);
		instance.open(element);
		term.current = instance;
		seq.current = undefined;
		fit.current = fitAddon;
		search.current = searchAddon;

		const linkProvider = instance.registerLinkProvider({
			provideLinks(bufferLineNumber, callback) {
				const navigation = filesRef.current;
				const line = instance.buffer.active.getLine(bufferLineNumber - 1)?.translateToString(true);
				if (navigation?.cwd !== cwd || !line) {
					callback(undefined);
					return;
				}
				callback(terminalFileLinks(line, bufferLineNumber, navigation));
			},
		});

		// macOS uses ⌘ for these; elsewhere plain Ctrl+K / Ctrl+F belong to the shell (readline, vim), so require Shift.
		// Returning false only stops xterm from encoding the key, so handled keys also preventDefault (⌘F, Ctrl+Shift+C).
		instance.attachCustomKeyEventHandler((e) => {
			if (e.type !== "keydown" || e.altKey || e.isComposing || e.keyCode === 229) return true;
			const key = e.key.toLowerCase();
			const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey && !e.metaKey;
			// Ctrl+C with a selection copies (as in Windows Terminal); without one it still sends SIGINT.
			if (key === "c" && instance.hasSelection() && (mod || (!mac && e.ctrlKey && !e.metaKey))) {
				e.preventDefault();
				void copyClipboardText(instance.getSelection());
				return false;
			}
			if (!mod) return true;
			// Let the browser fire its paste event: xterm handles it with bracketed paste, so a multi-line paste
			// is not executed line by line.
			if (key === "v") return false;
			if (key === "k") {
				e.preventDefault();
				instance.clear();
				return false;
			}
			if (key === "f") {
				e.preventDefault();
				onOpenSearchRef.current();
				return false;
			}
			return true;
		});

		const titleSub = instance.onTitleChange((title) => {
			onTitleChangeRef.current(title.trim());
		});
		const input = instance.onData((data) => {
			if (!runningRef.current || !current()) return;
			void client.request("terminal.write", { terminalId: info.terminalId, data }).catch(() => {
				// The terminal exited or the connection dropped; the exit event or reconnect updates the view.
			});
		});
		const select = instance.onSelectionChange(() => setSelection(instance.getSelection()));
		return () => {
			const { viewportY, baseY } = instance.buffer.active;
			if (viewportY < baseY) viewports.set(launch, viewportY);
			else viewports.delete(launch);
			input.dispose();
			select.dispose();
			titleSub.dispose();
			linkProvider.dispose();
			instance.dispose();
			term.current = undefined;
			fit.current = undefined;
			search.current = undefined;
		};
	}, [cwd, info.terminalId, client, current, launch]);

	// Reattach only the selected tab. The PTY and its output buffer live at the gateway.
	useEffect(() => {
		let line = viewports.get(launch);
		return followTerminal(session, info.terminalId, seq.current, {
			write(data, next, reset) {
				if (reset) term.current?.reset();
				const restore = line;
				line = undefined;
				const screen = term.current;
				if (data && screen)
					screen.write(data, () => {
						if (restore !== undefined && term.current === screen) screen.scrollToLine(restore);
					});
				seq.current = next;
			},
			failed: (error) => term.current?.write(`\r\n\x1b[31m${errorText(error)}\x1b[0m\r\n`),
		});
	}, [session, launch, info.terminalId]);

	// Fit to the panel and tell the backend the size.
	useEffect(() => {
		const element = host.current;
		if (!element) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let last = "";
		const resize = () => {
			const instance = term.current;
			if (!instance || !element.clientWidth || !element.clientHeight) return;
			fit.current?.fit();
			const size = `${instance.cols}x${instance.rows}`;
			if (size === last || !runningRef.current) return;
			last = size;
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (!current() || !runningRef.current || term.current !== instance) return;
				void client
					.request("terminal.resize", { terminalId: info.terminalId, cols: instance.cols, rows: instance.rows })
					.catch(() => {});
			}, 100);
		};
		const appearance = new MutationObserver(() => {
			const instance = term.current;
			if (!instance) return;
			instance.options.theme = readTheme();
			const font = readTerminalFont();
			if (font.fontFamily === instance.options.fontFamily && font.fontSize === instance.options.fontSize) return;
			instance.options = font;
			resize();
		});
		appearance.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class", "style", "data-scheme"],
		});
		const observer = new ResizeObserver(resize);
		observer.observe(element);
		window.addEventListener("resize", resize);
		resize();
		if (document.activeElement === document.body) term.current?.focus();
		return () => {
			appearance.disconnect();
			observer.disconnect();
			window.removeEventListener("resize", resize);
			clearTimeout(timer);
		};
	}, [info.terminalId, client, current]);

	useEffect(() => {
		if (searchOpen) {
			requestAnimationFrame(() => searchInput.current?.focus());
		}
	}, [searchOpen]);

	useEffect(() => {
		if (!searchOpen || !searchQuery) {
			search.current?.clearDecorations();
			return;
		}
		search.current?.findNext(searchQuery, { caseSensitive, regex: useRegex, incremental: true });
	}, [searchOpen, searchQuery, caseSensitive, useRegex]);

	const sendSelection = () => {
		const text = selection.replace(/\s+$/, "");
		if (!text || !current()) return;
		if (!composer?.insert(`\n\`\`\`text\n${text}\n\`\`\`\n`)) return;
		term.current?.clearSelection();
	};

	const sendRecentOutput = () => {
		const buf = term.current?.buffer.active;
		if (!buf) return;
		const lines: string[] = [];
		for (let i = buf.length - 1; i >= 0 && lines.length < 50; i--) {
			const text = buf.getLine(i)?.translateToString(true) ?? "";
			if (lines.length === 0 && !text.trim()) continue;
			lines.push(text);
		}
		const out = lines.reverse().join("\n").replace(/\s+$/, "");
		if (out && current()) composer?.insert(`\n\`\`\`text\n${out}\n\`\`\`\n`);
	};

	// xterm's paste() applies bracketed paste and newline normalisation, then sends the text through onData,
	// so a multi-line paste is not executed line by line.
	const pasteFromClipboard = async () => {
		const instance = term.current;
		if (!instance || !runningRef.current || !current()) return;
		const active = () => term.current === instance && runningRef.current && current();
		let text: string;
		try {
			text = await navigator.clipboard.readText();
		} catch {
			if (active()) {
				instance.focus();
				toast.error(t("terminal.pasteFailed", { shortcut: mac ? "⌘V" : "Ctrl+Shift+V" }));
			}
			return;
		}
		if (text && active()) instance.paste(text);
	};
	return (
		<div className="relative flex min-h-0 flex-1 flex-col">
			{(info.status === "exited" || info.restored) && (
				<div className="flex shrink-0 items-center justify-between gap-2 border-b px-3 py-1 text-xs text-muted-foreground">
					<span>
						{info.restored
							? t("terminal.restored")
							: t("terminal.exitedWith", { code: info.exitCode === undefined ? "?" : String(info.exitCode) })}
					</span>
					<Button variant="ghost" size="xs" className="h-5 gap-1 px-1.5 text-xs" onClick={onRestart}>
						<RotateCw className="size-3" />
						{t("terminal.restart")}
					</Button>
				</div>
			)}
			{searchOpen && (
				<div className="flex shrink-0 items-center gap-1 border-b bg-muted/40 px-2 py-1">
					<Input
						ref={searchInput}
						value={searchQuery}
						onChange={(e) => setSearchQuery(e.target.value)}
						placeholder={t("terminal.searchPlaceholder")}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing) {
								e.preventDefault();
								if (e.shiftKey) search.current?.findPrevious(searchQuery, { caseSensitive, regex: useRegex });
								else search.current?.findNext(searchQuery, { caseSensitive, regex: useRegex });
							} else if (e.key === "Escape") {
								e.preventDefault();
								onCloseSearch();
								term.current?.focus();
							}
						}}
						className="h-6 min-w-0 flex-1 px-2 text-xs"
					/>
					<Button
						variant={caseSensitive ? "secondary" : "ghost"}
						size="icon-xs"
						className="h-6 w-6 font-mono text-[11px]"
						title={t("terminal.searchCase")}
						aria-pressed={caseSensitive}
						onClick={() => setCaseSensitive((v) => !v)}
					>
						Aa
					</Button>
					<Button
						variant={useRegex ? "secondary" : "ghost"}
						size="icon-xs"
						className="h-6 w-6 font-mono text-[11px]"
						title={t("terminal.searchRegex")}
						aria-pressed={useRegex}
						onClick={() => setUseRegex((v) => !v)}
					>
						.*
					</Button>
					<Button
						variant="ghost"
						size="icon-xs"
						className="h-6 w-6"
						title={t("terminal.searchPrev")}
						onClick={() => search.current?.findPrevious(searchQuery, { caseSensitive, regex: useRegex })}
					>
						<ArrowUp className="size-3.5" />
					</Button>
					<Button
						variant="ghost"
						size="icon-xs"
						className="h-6 w-6"
						title={t("terminal.searchNext")}
						onClick={() => search.current?.findNext(searchQuery, { caseSensitive, regex: useRegex })}
					>
						<ArrowDown className="size-3.5" />
					</Button>
					<Button
						variant="ghost"
						size="icon-xs"
						className="h-6 w-6"
						onClick={() => {
							onCloseSearch();
							term.current?.focus();
						}}
					>
						<X className="size-3.5" />
					</Button>
				</div>
			)}
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<div ref={host} className="min-h-0 flex-1 overflow-hidden py-1 pl-2" />
				</ContextMenuTrigger>
				<ContextMenuContent>
					<ContextMenuItem
						disabled={!selection}
						onSelect={() => {
							if (selection) void copyClipboardText(selection);
						}}
					>
						{t("terminal.copy")}
					</ContextMenuItem>
					<ContextMenuItem disabled={!running} onSelect={pasteFromClipboard}>
						{t("terminal.paste")}
					</ContextMenuItem>
					<ContextMenuItem onSelect={() => term.current?.selectAll()}>{t("terminal.selectAll")}</ContextMenuItem>
					<ContextMenuItem onSelect={() => term.current?.clear()}>{t("terminal.clear")}</ContextMenuItem>
					<ContextMenuSeparator />
					<ContextMenuItem disabled={!composer || !selection.trim()} onSelect={sendSelection}>
						{t("terminal.sendSelection")}
					</ContextMenuItem>
					<ContextMenuItem disabled={!composer} onSelect={sendRecentOutput}>
						{t("terminal.sendRecentOutput")}
					</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
			{composer && selection.trim() && (
				<Button
					variant="secondary"
					size="xs"
					className="absolute right-3 bottom-3 shadow-sm"
					onMouseDown={(e) => e.preventDefault()}
					onClick={sendSelection}
				>
					<MessageSquarePlus />
					{t("terminal.sendSelection")}
				</Button>
			)}
		</div>
	);
}
