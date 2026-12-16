import type { FoundFile } from "@argonium/shared";
import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileIcon } from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { type FileNavigation, useFileNavigation, useRecentFiles } from "@/gui/adapters/file-navigation";
import { shortcutLabels } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { canQuickOpen, closeQuickOpen, findFiles, showQuickOpen, useQuickOpenRequest } from "@/stores/quick-open";

/** `foo.ts:12`, `foo.ts:12:3`, `foo.ts#L12` → query `foo.ts` plus the anchor to append when opening. */
export function splitAnchor(input: string): { query: string; anchor: string } {
	const match = /^(.*?)(?::(\d+)(?::(\d+))?|#L(\d+))\s*$/.exec(input.trim());
	if (!match?.[1]) return { query: input.trim(), anchor: "" };
	const line = match[2] ?? match[4];
	return { query: match[1], anchor: `:${line}${match[3] ? `:${match[3]}` : ""}` };
}

function basename(path: string) {
	return path.split(/[\\/]/).pop() ?? path;
}

function Highlighted({ text, matches }: { text: string; matches: number[] }) {
	if (matches.length === 0) return <>{text}</>;
	const set = new Set(matches);
	const parts: { text: string; hit: boolean }[] = [];
	for (let i = 0; i < text.length; i++) {
		const hit = set.has(i);
		const last = parts[parts.length - 1];
		if (last && last.hit === hit) last.text += text[i];
		else parts.push({ text: text[i]!, hit });
	}
	return (
		<>
			{parts.map((part, i) =>
				part.hit ? (
					// biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
					<mark key={i} className="bg-transparent font-semibold text-primary">
						{part.text}
					</mark>
				) : (
					// biome-ignore lint/suspicious/noArrayIndexKey: static split of one string
					<span key={i}>{part.text}</span>
				),
			)}
		</>
	);
}

interface Row {
	key: string;
	target: string;
	relativeTo?: string;
	literal?: boolean;
	name: string;
	dir: string;
	nameMatches: number[];
	dirMatches: number[];
}

export function QuickOpenButton() {
	const { t } = useTranslation();
	const files = useFileNavigation();
	const can = useApp(canQuickOpen);
	if (!can || !files) return null;
	const label = t("quickOpen.open", { shortcut: shortcutLabels.quickOpen });
	return (
		<Button variant="ghost" size="icon-xs" aria-label={label} title={label} onClick={() => showQuickOpen(files)}>
			<Search />
		</Button>
	);
}

export function QuickOpen({ cwd }: { cwd: string }) {
	const { target, nonce } = useQuickOpenRequest();
	return target?.cwd === cwd ? <QuickOpenDialog key={nonce} files={target} /> : null;
}

function QuickOpenDialog({ files }: { files: FileNavigation }) {
	const { t } = useTranslation();
	const { cwd } = files;
	const [input, setInput] = useState("");
	const [result, setResult] = useState<{ query: string; files: FoundFile[]; error?: string }>();
	const [selected, setSelected] = useState(0);
	const list = useRef<HTMLDivElement>(null);
	const openTabs = useRecentFiles(files);

	const { query, anchor } = splitAnchor(input);

	useEffect(() => {
		if (!query) return;
		let cancelled = false;
		const timer = setTimeout(() => {
			findFiles(files, query).then(
				(found) => {
					if (!cancelled && !files.signal.aborted) setResult({ query, files: found });
				},
				(err: unknown) => {
					if (!cancelled && !files.signal.aborted)
						setResult({ query, files: [], error: err instanceof Error ? err.message : String(err) });
				},
			);
		}, 80);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [files, query]);

	const rows = useMemo<Row[]>(() => {
		if (query) {
			if (result?.query !== query) return [];
			return result.files.map((f) => {
				const cut = f.relative.lastIndexOf("/");
				return {
					key: f.path,
					target: f.path,
					literal: true,
					name: f.name,
					dir: cut < 0 ? "" : f.relative.slice(0, cut),
					nameMatches: f.nameMatches,
					dirMatches: f.dirMatches,
				};
			});
		}
		// Empty query: the files already open in the side panel, most recent tab last → first.
		const seen = new Set<string>();
		const recent: Row[] = [];
		for (const file of [...openTabs].reverse()) {
			const { path } = file;
			if (seen.has(path)) continue;
			seen.add(path);
			const name = basename(path);
			const prefix = cwd.endsWith("/") ? cwd : `${cwd}/`;
			const rel = path.startsWith(prefix) ? path.slice(prefix.length) : path;
			const cut = rel.length - name.length - 1;
			recent.push({
				key: path,
				target: file.target,
				literal: file.literal,
				relativeTo: file.relativeTo,
				name,
				dir: cut > 0 ? rel.slice(0, cut) : "",
				nameMatches: [],
				dirMatches: [],
			});
		}
		return recent;
	}, [query, result, openTabs, cwd]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: reset the selection whenever the list changes
	useEffect(() => setSelected(0), [rows]);

	useEffect(() => {
		list.current?.querySelector(`[data-index="${selected}"]`)?.scrollIntoView({ block: "nearest" });
	}, [selected]);

	function choose(row: Row | undefined) {
		if (!row) return;
		if (files.open({ target: row.target + anchor, literal: !anchor && row.literal, relativeTo: row.relativeTo }))
			closeQuickOpen();
	}

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) closeQuickOpen();
			}}
		>
			<DialogContent
				showCloseButton={false}
				aria-describedby={undefined}
				className="top-[15%] translate-y-0 gap-0 overflow-hidden p-0 sm:max-w-xl"
			>
				<DialogTitle className="sr-only">{t("quickOpen.title")}</DialogTitle>
				<div className="flex items-center gap-2 border-b px-3">
					<Search className="size-4 shrink-0 text-muted-foreground" />
					<input
						autoFocus
						value={input}
						onChange={(e) => {
							if (splitAnchor(e.target.value).query !== query) setResult(undefined);
							setInput(e.target.value);
						}}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "ArrowDown" || (e.ctrlKey && e.key === "n")) {
								e.preventDefault();
								setSelected((i) => Math.min(i + 1, rows.length - 1));
							} else if (e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
								e.preventDefault();
								setSelected((i) => Math.max(i - 1, 0));
							} else if (e.key === "Enter") {
								e.preventDefault();
								choose(rows[selected]);
							}
						}}
						placeholder={t("quickOpen.placeholder")}
						role="combobox"
						aria-expanded
						aria-controls="quick-open-list"
						aria-activedescendant={rows[selected] ? `quick-open-${selected}` : undefined}
						className="h-11 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
					/>
				</div>
				<div ref={list} id="quick-open-list" role="listbox" className="max-h-[min(24rem,60vh)] overflow-y-auto p-1">
					{!query && rows.length > 0 && (
						<div className="px-2 pt-1 pb-1 text-muted-foreground text-xs">{t("quickOpen.recent")}</div>
					)}
					{rows.map((row, i) => (
						<div
							key={row.key}
							id={`quick-open-${i}`}
							data-index={i}
							role="option"
							aria-selected={i === selected}
							tabIndex={-1}
							onMouseMove={() => setSelected(i)}
							onMouseDown={(e) => e.preventDefault()}
							onClick={() => choose(row)}
							onKeyDown={() => {}}
							className={cn(
								"flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5",
								i === selected && "bg-accent text-accent-foreground",
							)}
						>
							<FileIcon name={row.name} className="size-4 shrink-0" />
							<span className="shrink-0 truncate">
								<Highlighted text={row.name} matches={row.nameMatches} />
							</span>
							{row.dir && (
								<span className="min-w-0 truncate text-muted-foreground text-xs" title={row.dir}>
									<Highlighted text={row.dir} matches={row.dirMatches} />
								</span>
							)}
						</div>
					))}
					{query && result?.query === query && rows.length === 0 && (
						<div className="px-2 py-6 text-center text-muted-foreground text-sm">
							{result.error ? t("quickOpen.error", { error: result.error }) : t("quickOpen.empty")}
						</div>
					)}
					{!query && rows.length === 0 && (
						<div className="px-2 py-6 text-center text-muted-foreground text-sm">{t("quickOpen.hint")}</div>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
