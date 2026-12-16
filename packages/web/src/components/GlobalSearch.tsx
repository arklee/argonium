import type { SearchMatch } from "@argonium/shared";
import { Search } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { FileIcon } from "@/components/FileIcon";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { FileNavigation } from "@/gui/adapters/file-navigation";
import { basename } from "@/lib/format";
import { getClient, useApp } from "@/stores/app";

export function useCanGlobalSearch() {
	return useApp((s) => s.connection?.status === "connected" && s.connection.capabilities.includes("fs.search"));
}

export function GlobalSearch({
	files,
	open,
	onOpenChange,
}: {
	files: FileNavigation;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const { t } = useTranslation();
	const can = useCanGlobalSearch();
	const [query, setQuery] = useState("");
	const [caseSensitive, setCaseSensitive] = useState(false);
	const [regex, setRegex] = useState(false);
	const [matches, setMatches] = useState<SearchMatch[]>([]);
	const [truncated, setTruncated] = useState(false);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		setError(undefined);
		if (!open || !can || !query.trim()) {
			setMatches([]);
			setTruncated(false);
			setLoading(false);
			return;
		}
		let cancelled = false;
		setLoading(true);
		const timer = setTimeout(() => {
			if (files.signal.aborted) {
				setLoading(false);
				return;
			}
			getClient()
				.request("fs.search", { root: files.cwd, query, caseSensitive, regex, limit: 200 })
				.then((res) => {
					if (cancelled || files.signal.aborted) return;
					setMatches(res.matches);
					setTruncated(res.truncated);
				})
				.catch((e) => {
					if (cancelled || files.signal.aborted) return;
					setMatches([]);
					setTruncated(false);
					setError(e instanceof Error ? e.message : String(e));
				})
				.finally(() => {
					if (!cancelled) setLoading(false);
				});
		}, 200);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [open, can, files, query, caseSensitive, regex]);

	const grouped = useMemo(() => {
		const map = new Map<string, SearchMatch[]>();
		for (const m of matches) {
			const list = map.get(m.path);
			if (list) list.push(m);
			else map.set(m.path, [m]);
		}
		return [...map.entries()];
	}, [matches]);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex max-h-[80vh] flex-col gap-0 overflow-hidden p-0 sm:max-w-2xl">
				<DialogTitle className="sr-only">{t("search.title")}</DialogTitle>
				<div className="flex items-center gap-1.5 border-b px-3 py-2">
					<Search className="size-4 shrink-0 text-muted-foreground" />
					<Input
						autoFocus
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						placeholder={t("search.placeholder")}
						className="h-7 border-0 px-1 shadow-none focus-visible:ring-0"
					/>
					<Button
						variant={caseSensitive ? "secondary" : "ghost"}
						size="icon-xs"
						className="h-6 w-6 font-mono text-[11px]"
						title={t("search.caseSensitive")}
						aria-pressed={caseSensitive}
						onClick={() => setCaseSensitive((v) => !v)}
					>
						Aa
					</Button>
					<Button
						variant={regex ? "secondary" : "ghost"}
						size="icon-xs"
						className="h-6 w-6 font-mono text-[11px]"
						title={t("search.regex")}
						aria-pressed={regex}
						onClick={() => setRegex((v) => !v)}
					>
						.*
					</Button>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto p-2">
					{error ? (
						<p className="px-2 py-4 text-center text-sm text-destructive">{error}</p>
					) : loading ? (
						<p className="px-2 py-4 text-center text-sm text-muted-foreground">{t("common.loading")}</p>
					) : !query.trim() ? (
						<p className="px-2 py-4 text-center text-sm text-muted-foreground">{t("search.placeholder")}</p>
					) : grouped.length === 0 ? (
						<p className="px-2 py-4 text-center text-sm text-muted-foreground">{t("search.noResults")}</p>
					) : (
						<div className="space-y-2">
							<p className="px-2 text-xs text-muted-foreground">
								{truncated
									? t("search.truncated", { count: matches.length })
									: t("search.matchCount", { count: matches.length, files: String(grouped.length) })}
							</p>
							{grouped.map(([filePath, list]) => (
								<div key={filePath} className="space-y-0.5">
									<div className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground">
										<FileIcon name={basename(filePath)} className="size-3.5 shrink-0" />
										<span className="truncate" title={filePath}>
											{filePath}
										</span>
									</div>
									{list.map((m) => (
										<button
											key={`${m.path}:${m.line}:${m.column}`}
											type="button"
											onClick={() => {
												if (files.open({ target: `${m.path}:${m.line}:${m.column}` })) onOpenChange(false);
											}}
											className="flex w-full items-baseline gap-2 rounded px-3 py-1 text-left font-mono text-xs hover:bg-muted"
										>
											<span className="w-10 shrink-0 text-right text-muted-foreground">{m.line}</span>
											<span className="min-w-0 flex-1 truncate">{m.text.trim()}</span>
										</button>
									))}
								</div>
							))}
						</div>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
