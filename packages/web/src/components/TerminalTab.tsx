import type { TerminalInfo } from "@argonium/shared";
import { FitAddon } from "@xterm/addon-fit";
import { SearchAddon } from "@xterm/addon-search";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { ArrowDown, ArrowUp, MessageSquarePlus, Plus, RotateCw, Search, X } from "lucide-react";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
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
import { useComposer } from "@/lib/composer-insert";
import { mac } from "@/lib/shortcuts";
import { terminalFileLinks } from "@/lib/terminal-links";
import { followTerminal, type TerminalSession, watchTerminals } from "@/lib/terminal-session";
import { getActiveScheme } from "@/lib/theme";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useTerminalWorkspace } from "@/stores/terminal-workspace";

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

/**
 * The terminal tab of the side panel (decisions D26): shells on the backend machine owned by the
 * session cwd, shared by every session and client with that cwd. Several per cwd, switched with a
 * second row of tabs; after a backend restart only their output is left.
 */
export function TerminalTab({ cwd }: { cwd: string }) {
	const { t } = useTranslation();
	const active = useTerminalWorkspace((s) => s.byCwd[cwd]?.terminal);
	const [session, setSession] = useState<TerminalSession>();
	const [terminals, setTerminals] = useState<TerminalInfo[]>();
	const [error, setError] = useState<string>();
	const [editingId, setEditingId] = useState<string>();
	const [editingTitle, setEditingTitle] = useState("");
	const [oscTitles, setOscTitles] = useState<Record<string, string>>({});
	const [searchOpenFor, setSearchOpenFor] = useState<string>();
	const notify = useEffectEvent((error: unknown, creating?: boolean) => {
		const message = errorText(error);
		toast.error(creating ? t("terminal.createFailed", { error: message }) : message);
	});

	useLayoutEffect(() => {
		let bound: TerminalSession | undefined;
		// Observe A → B → A synchronously, even when React batches it into one render. Sessions
		// sharing this cwd keep the same binding and screen.
		function sync() {
			const { activeSessionId, sessionStates, connection, environment } = useApp.getState();
			const activeCwd = activeSessionId ? sessionStates[activeSessionId]?.cwd : undefined;
			const next =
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
			setOscTitles({});
			setSearchOpenFor(undefined);
		}
		const stop = useApp.subscribe(sync);
		sync();
		return () => {
			stop();
			bound?.dispose();
		};
	}, [cwd]);

	if (!session || session.cwd !== cwd) return null;
	const { create, close, select, connection } = session;
	const canRename = connection.status === "connected" && connection.capabilities.includes("terminal.rename");
	const commitRename = (terminalId: string) => {
		const next = editingTitle.trim();
		setEditingId(undefined);
		const current = terminals?.find((x) => x.terminalId === terminalId);
		if (current && next !== current.title) session.rename(terminalId, next);
	};

	const shown = terminals?.find((x) => x.terminalId === active) ?? terminals?.at(-1);

	return (
		<div className="flex min-h-0 flex-1 flex-col">
			<div className="flex h-9 shrink-0 items-stretch border-b">
				<div className="flex min-w-0 flex-1 items-stretch overflow-x-auto [scrollbar-width:none]" role="tablist">
					{terminals?.map((x, i) => {
						const selected = x.terminalId === shown?.terminalId;
						const osc = oscTitles[x.terminalId];
						const title = x.title || osc || t("terminal.untitled", { index: i + 1 });
						const isEditing = editingId === x.terminalId;
						return (
							<div
								key={x.terminalId}
								className={cn(
									"group flex max-w-48 shrink-0 items-center border-r text-sm text-muted-foreground hover:text-foreground",
									selected && "bg-muted/60 text-foreground",
									x.status === "exited" && "italic",
								)}
							>
								{isEditing ? (
									<Input
										autoFocus
										value={editingTitle}
										onChange={(e) => setEditingTitle(e.target.value)}
										onBlur={() => void commitRename(x.terminalId)}
										onKeyDown={(e) => {
											if (e.key === "Enter" && !e.nativeEvent.isComposing) {
												e.preventDefault();
												void commitRename(x.terminalId);
											} else if (e.key === "Escape") {
												e.preventDefault();
												setEditingId(undefined);
											}
										}}
										className="mx-1.5 h-6 w-28 px-1.5 text-xs"
									/>
								) : (
									<button
										type="button"
										role="tab"
										aria-selected={selected}
										title={
											x.status === "exited"
												? `${title} (${t("terminal.exited")})`
												: canRename
													? `${title} (${t("terminal.renameHint")})`
													: title
										}
										onClick={() => select(x.terminalId)}
										onDoubleClick={() => {
											if (!canRename) return;
											setEditingId(x.terminalId);
											setEditingTitle(x.title || osc || "");
										}}
										onAuxClick={(e) => {
											if (e.button === 1) void close(x.terminalId);
										}}
										className="flex h-full min-w-0 items-center gap-1.5 pr-1 pl-2.5"
									>
										<span
											className={cn(
												"size-1.5 shrink-0 rounded-full",
												x.status === "running" ? "bg-emerald-500" : "bg-muted-foreground/40",
											)}
										/>
										<span className="truncate">{title}</span>
									</button>
								)}
								<button
									type="button"
									aria-label={t("terminal.close", { title })}
									title={t("terminal.close", { title })}
									onClick={() => void close(x.terminalId)}
									className={cn(
										"mr-1 rounded p-0.5 opacity-0 group-hover:opacity-100 hover:bg-muted focus-visible:opacity-100",
										selected && "opacity-100",
									)}
								>
									<X className="size-3.5" />
								</button>
							</div>
						);
					})}
				</div>
				{shown && (
					<Button
						variant="ghost"
						size="icon-xs"
						className="my-auto ml-1"
						aria-label={t("terminal.search")}
						title={t("terminal.search")}
						onClick={() => setSearchOpenFor((cur) => (cur === shown.terminalId ? undefined : shown.terminalId))}
					>
						<Search />
					</Button>
				)}
				<Button
					variant="ghost"
					size="icon-xs"
					className="my-auto mr-1.5 ml-1"
					aria-label={t("terminal.new")}
					title={t("terminal.new")}
					onClick={() => void create()}
				>
					<Plus />
				</Button>
			</div>
			{error ? (
				<p className="px-4 py-6 text-center text-sm text-destructive">{error}</p>
			) : !terminals ? (
				<p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
			) : terminals.length === 0 ? (
				<p className="px-4 py-6 text-center text-sm text-muted-foreground">{t("terminal.none")}</p>
			) : (
				// Every terminal stays mounted so switching keeps its screen; only the shown one is visible.
				terminals.map((x) => (
					<TerminalView
						key={x.terminalId}
						session={session}
						info={x}
						hidden={x.terminalId !== shown?.terminalId}
						searchOpen={searchOpenFor === x.terminalId}
						onOpenSearch={() => setSearchOpenFor(x.terminalId)}
						onCloseSearch={() => setSearchOpenFor(undefined)}
						onTitleChange={(title) =>
							setOscTitles((prev) => (prev[x.terminalId] === title ? prev : { ...prev, [x.terminalId]: title }))
						}
						onRestart={() => void create()}
					/>
				))
			)}
		</div>
	);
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
function TerminalView({
	session,
	info,
	hidden,
	searchOpen,
	onOpenSearch,
	onCloseSearch,
	onTitleChange,
	onRestart,
}: {
	session: TerminalSession;
	info: TerminalInfo;
	hidden: boolean;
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
	const filesRef = useRef(files);
	filesRef.current = files;

	// Create the xterm instance once per terminal.
	useEffect(() => {
		const element = host.current;
		if (!element) return;
		const instance = new Terminal({
			fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--code-font").trim() || "monospace",
			fontSize: 12.5,
			cursorBlink: true,
			scrollback: 5000,
			allowProposedApi: false,
			theme: readTheme(),
		});
		const fitAddon = new FitAddon();
		const searchAddon = new SearchAddon();
		const webLinksAddon = new WebLinksAddon();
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
			if (e.type !== "keydown" || e.altKey) return true;
			const key = e.key.toLowerCase();
			const mod = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && e.shiftKey && !e.metaKey;
			// Ctrl+C with a selection copies (as in Windows Terminal); without one it still sends SIGINT.
			if (key === "c" && instance.hasSelection() && (mod || (!mac && e.ctrlKey && !e.metaKey))) {
				e.preventDefault();
				void navigator.clipboard.writeText(instance.getSelection());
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
		const themeObserver = new MutationObserver(() => {
			instance.options.theme = readTheme();
		});
		themeObserver.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class", "style", "data-scheme"],
		});
		return () => {
			input.dispose();
			select.dispose();
			titleSub.dispose();
			linkProvider.dispose();
			themeObserver.disconnect();
			instance.dispose();
			term.current = undefined;
			fit.current = undefined;
			search.current = undefined;
		};
	}, [cwd, info.terminalId, client, current]);

	// Hidden screens retain their cursor; a new screen after reconnect gets a full replay.
	useEffect(() => {
		if (hidden) return;
		return followTerminal(session, info.terminalId, seq.current, {
			write(data, next, reset) {
				if (reset) term.current?.reset();
				if (data) term.current?.write(data);
				seq.current = next;
			},
			failed: (error) => term.current?.write(`\r\n\x1b[31m${errorText(error)}\x1b[0m\r\n`),
		});
	}, [session, hidden, info.terminalId]);

	// Fit to the panel and tell the backend the size.
	useEffect(() => {
		const element = host.current;
		if (!element || hidden) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let last = "";
		const resize = () => {
			const instance = term.current;
			if (!instance || element.clientWidth === 0) return;
			fit.current?.fit();
			const size = `${instance.cols}x${instance.rows}`;
			if (size === last || !runningRef.current) return;
			last = size;
			clearTimeout(timer);
			timer = setTimeout(() => {
				if (!current()) return;
				void client
					.request("terminal.resize", { terminalId: info.terminalId, cols: instance.cols, rows: instance.rows })
					.catch(() => {});
			}, 100);
		};
		const observer = new ResizeObserver(resize);
		observer.observe(element);
		resize();
		term.current?.focus();
		return () => {
			observer.disconnect();
			clearTimeout(timer);
		};
	}, [hidden, info.terminalId, client, current]);

	useEffect(() => {
		if (searchOpen && !hidden) {
			requestAnimationFrame(() => searchInput.current?.focus());
		}
	}, [searchOpen, hidden]);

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
	const pasteFromClipboard = () => {
		if (!runningRef.current) return;
		void navigator.clipboard.readText().then((text) => {
			if (text && current()) term.current?.paste(text);
		});
	};
	return (
		<div className={cn("relative flex min-h-0 flex-1 flex-col", hidden && "hidden")}>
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
							if (selection) void navigator.clipboard.writeText(selection);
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
