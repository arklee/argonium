import type { PiPackageDetail, PiPackageResourceType, PiPackageSort, PiPackageSummary } from "@argonium/shared";
import { Check, Download, ExternalLink, Loader2, Search, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/components/Markdown";
import { npmPackageName, OperationCard, PackageNotice, type Packages } from "@/components/settings/PackagesSection";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { getClient } from "@/stores/app";

const PAGE_SIZE = 50;
const SORTS: PiPackageSort[] = ["downloads", "recent", "name"];
const AVATAR_COLORS = ["#2563eb", "#7c3aed", "#059669", "#d97706", "#dc2626", "#0891b2", "#4f46e5", "#db2777"];

/** The public pi package gallery (npm packages with the `pi-package` keyword), searched on the backend. */
export function PackageGallery({ packages }: { packages: Packages }) {
	const { t } = useTranslation();
	const [query, setQuery] = useState("");
	const [items, setItems] = useState<PiPackageSummary[]>();
	const [total, setTotal] = useState(0);
	const [sort, setSort] = useState<PiPackageSort>("downloads");
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string>();
	const [selected, setSelected] = useState<PiPackageSummary>();
	const generation = useRef(0);

	const load = async (q: string, offset: number) => {
		const current = ++generation.current;
		setLoading(true);
		setError(undefined);
		try {
			const result = await getClient().request("packages.search", {
				query: q || undefined,
				offset,
				limit: PAGE_SIZE,
				sort,
			});
			if (current !== generation.current) return;
			setTotal(result.total);
			setItems((previous) => (offset === 0 ? result.items : [...(previous ?? []), ...result.items]));
		} catch (error) {
			if (current === generation.current) setError(String(error));
		} finally {
			if (current === generation.current) setLoading(false);
		}
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: Restart the search when the query or a filter changes.
	useEffect(() => {
		const timer = setTimeout(() => void load(query.trim(), 0), query ? 300 : 0);
		return () => clearTimeout(timer);
	}, [query, sort]);

	const installed = new Set(
		(packages.status?.items ?? []).map((p) => npmPackageName(p.source)).filter((n): n is string => !!n),
	);
	const install = (name: string) => packages.change("install", `npm:${name}`);
	const operation = packages.status?.operation;
	const running = packages.submitting ?? (operation?.state === "running" ? operation.source : undefined);
	const feedback = (name: string, detail = false) => {
		const source = `npm:${name}`;
		if (packages.changeError?.source === source)
			return (
				<p role="alert" className="break-words text-xs text-destructive">
					{packages.changeError.message}
				</p>
			);
		if (packages.submitting || operation?.action !== "install" || operation.source !== source) return null;
		if (detail) return <OperationCard operation={operation} />;
		const failure =
			operation.state === "failed"
				? [t("settings.packages.install_failed"), operation.error].filter(Boolean).join(": ")
				: operation.reloadError && t("settings.packages.reloadFailed");
		return (
			failure && (
				<p role="alert" className="line-clamp-3 break-words text-xs text-destructive" title={failure}>
					{failure}
				</p>
			)
		);
	};

	return (
		<div>
			<div className="mb-4 flex flex-wrap gap-2">
				<div className="relative min-w-56 flex-1">
					<Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
					<Input
						value={query}
						autoFocus
						type="search"
						className="h-9 pl-9"
						placeholder={t("settings.gallery.searchPlaceholder")}
						aria-label={t("settings.gallery.searchPlaceholder")}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
						}}
					/>
					{loading && (
						<Loader2 className="absolute top-1/2 right-3 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
					)}
				</div>
				<Select value={sort} onValueChange={(value) => setSort(value as PiPackageSort)}>
					<SelectTrigger className="h-9 w-auto min-w-36" aria-label={t("settings.gallery.sortLabel")}>
						<SelectValue />
					</SelectTrigger>
					<SelectContent position="popper" align="end">
						{SORTS.map((value) => (
							<SelectItem key={value} value={value}>
								{t(`settings.gallery.sort.${value}`)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>
			{error && (
				<div role="alert" className="mb-4 flex items-center gap-2 text-sm text-destructive">
					<span className="min-w-0 flex-1">{t("settings.gallery.error", { error })}</span>
					<Button variant="outline" size="xs" onClick={() => void load(query.trim(), 0)}>
						{t("settings.gallery.retry")}
					</Button>
				</div>
			)}
			{items && (
				<p className="mb-2 text-xs text-muted-foreground">
					{query.trim()
						? t("settings.gallery.resultCount", { count: total })
						: t("settings.gallery.popular", { count: total })}
				</p>
			)}
			{items === undefined && !error ? (
				<GallerySkeleton />
			) : items && items.length === 0 ? (
				<p className="py-10 text-center text-sm text-muted-foreground">{t("settings.gallery.noResults")}</p>
			) : (
				<div className="grid grid-cols-1 gap-2 md:grid-cols-2">
					{items?.map((item) => (
						<PackageCard
							key={item.name}
							item={item}
							feedback={feedback(item.name)}
							installed={installed.has(item.name)}
							installing={running === `npm:${item.name}`}
							disabled={packages.busy || !packages.status}
							onOpen={() => setSelected(item)}
							onInstall={() => void install(item.name)}
						/>
					))}
				</div>
			)}
			{items && items.length < total && (
				<div className="mt-4 flex justify-center">
					<Button variant="outline" size="sm" disabled={loading} onClick={() => void load(query.trim(), items.length)}>
						{loading && <Loader2 className="animate-spin" />}
						{t("settings.gallery.loadMore")}
					</Button>
				</div>
			)}
			{selected && (
				<PackageDetailDialog
					item={selected}
					feedback={
						<>
							<PackageNotice packages={packages} />
							{feedback(selected.name, true)}
						</>
					}
					installed={installed.has(selected.name)}
					installing={running === `npm:${selected.name}`}
					disabled={packages.busy || !packages.status}
					onInstall={() => void install(selected.name)}
					onClose={() => setSelected(undefined)}
				/>
			)}
		</div>
	);
}

function PackageCard({
	feedback,
	item,
	installed,
	installing,
	disabled,
	onOpen,
	onInstall,
}: {
	feedback: React.ReactNode;
	item: PiPackageSummary;
	installed: boolean;
	installing: boolean;
	disabled: boolean;
	onOpen(): void;
	onInstall(): void;
}) {
	const { t } = useTranslation();
	return (
		// biome-ignore lint/a11y/useSemanticElements: The card holds its own Install button, so it cannot be a <button>.
		<div
			role="button"
			tabIndex={0}
			onClick={onOpen}
			onKeyDown={(event) => {
				if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
					event.preventDefault();
					onOpen();
				}
			}}
			className="group flex cursor-pointer flex-col gap-2 rounded-lg border p-3 text-left transition-colors outline-none hover:border-foreground/25 hover:bg-muted/30 focus-visible:ring-2 focus-visible:ring-ring"
		>
			<div className="flex items-start gap-2.5">
				<PackageAvatar name={item.name} />
				<div className="min-w-0 flex-1">
					<div className="truncate text-sm font-medium" title={item.name}>
						{item.name}
					</div>
					<Meta item={item} />
				</div>
				<InstallButton
					size="xs"
					installed={installed}
					installing={installing}
					disabled={disabled}
					onInstall={(event) => {
						event.stopPropagation();
						onInstall();
					}}
				/>
			</div>
			{item.description && (
				<p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground" title={item.description}>
					{item.description}
				</p>
			)}
			{!!item.types?.length && <TypeBadges types={item.types} />}
			{feedback}
			{!item.description && !item.types?.length && (
				<p className="text-xs text-muted-foreground/70 italic">{t("settings.gallery.noDescription")}</p>
			)}
		</div>
	);
}

function InstallButton({
	installed,
	installing,
	disabled,
	size,
	onInstall,
}: {
	installed: boolean;
	installing: boolean;
	disabled: boolean;
	size: "xs" | "default";
	onInstall(event: React.MouseEvent): void;
}) {
	const { t } = useTranslation();
	if (installed)
		return (
			<Badge variant="secondary" className="shrink-0 gap-1">
				<Check className="size-3" />
				{t("settings.gallery.installed")}
			</Badge>
		);
	return (
		<Button size={size} variant="outline" className="shrink-0" disabled={disabled} onClick={onInstall}>
			{installing && <Loader2 className="animate-spin" />}
			{installing ? t("settings.gallery.installing") : t("settings.packages.install")}
		</Button>
	);
}

/** "by alice · 12k/mo · 3 days ago" */
function Meta({ item }: { item: PiPackageSummary }) {
	const { t, i18n } = useTranslation();
	const parts = [
		item.author && t("settings.gallery.by", { author: item.author }),
		item.monthlyDownloads ? t("settings.gallery.monthly", { value: compact(item.monthlyDownloads) }) : undefined,
		item.updated && relativeTime(item.updated, i18n.language),
	].filter(Boolean);
	return <div className="truncate text-[11px] text-muted-foreground">{parts.join(" · ")}</div>;
}

function TypeBadges({ types }: { types: PiPackageResourceType[] }) {
	const { t } = useTranslation();
	return (
		<div className="flex flex-wrap gap-1">
			{types.map((type) => (
				<span key={type} className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
					{t(`settings.gallery.type.${type}`)}
				</span>
			))}
		</div>
	);
}

function PackageAvatar({ name, size = 32 }: { name: string; size?: number }) {
	const base = name.replace(/^@[^/]+\//, "").replace(/^pi-/, "");
	let hash = 0;
	for (let i = 0; i < name.length; i++) hash = (hash * 31 + name.charCodeAt(i)) >>> 0;
	return (
		<div
			aria-hidden
			style={{ width: size, height: size, backgroundColor: AVATAR_COLORS[hash % AVATAR_COLORS.length] }}
			className="flex shrink-0 items-center justify-center rounded-lg text-xs font-semibold text-white uppercase select-none"
		>
			{base.slice(0, 2) || "?"}
		</div>
	);
}

function GallerySkeleton() {
	return (
		<div className="grid grid-cols-1 gap-2 md:grid-cols-2">
			{Array.from({ length: 6 }, (_, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: Static placeholders.
				<div key={i} className="h-[92px] animate-pulse rounded-lg border bg-muted/40" />
			))}
		</div>
	);
}

function PackageDetailDialog({
	feedback,
	item,
	installed,
	installing,
	disabled,
	onInstall,
	onClose,
}: {
	feedback: React.ReactNode;
	item: PiPackageSummary;
	installed: boolean;
	installing: boolean;
	disabled: boolean;
	onInstall(): void;
	onClose(): void;
}) {
	const { t, i18n } = useTranslation();
	const [detail, setDetail] = useState<PiPackageDetail>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		let active = true;
		getClient()
			.request("packages.detail", { name: item.name })
			.then((next) => active && setDetail(next))
			.catch((error) => active && setError(String(error)));
		return () => {
			active = false;
		};
	}, [item.name]);

	const merged: PiPackageDetail = { ...item, ...detail };
	const types = merged.types;
	const facts = [
		{ label: t("settings.gallery.version"), value: `v${merged.version}` },
		{
			label: t("settings.gallery.downloads"),
			value: merged.monthlyDownloads ? t("settings.gallery.monthly", { value: compact(merged.monthlyDownloads) }) : "—",
		},
		{ label: t("settings.gallery.license"), value: merged.license || "—" },
		{ label: t("settings.gallery.updated"), value: merged.updated ? relativeTime(merged.updated, i18n.language) : "—" },
	];
	const links = [
		{ label: "npm", href: `https://www.npmjs.com/package/${merged.name}` },
		{ label: "pi.dev", href: `https://pi.dev/packages/${merged.name}` },
		merged.repository && { label: t("settings.gallery.repository"), href: merged.repository },
		merged.homepage &&
			merged.homepage !== merged.repository && { label: t("settings.gallery.homepage"), href: merged.homepage },
	].filter((l): l is { label: string; href: string } => !!l && /^https?:\/\//.test(l.href));

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-2xl">
				<div className="flex min-w-0 items-center gap-3 pr-6">
					<PackageAvatar name={merged.name} size={44} />
					<div className="min-w-0">
						<DialogTitle className="truncate font-mono text-base">{merged.name}</DialogTitle>
						<DialogDescription className="truncate text-xs">
							{merged.author ? t("settings.gallery.by", { author: merged.author }) : `npm:${merged.name}`}
						</DialogDescription>
					</div>
				</div>
				<div className="-mx-6 min-h-0 flex-1 space-y-4 overflow-y-auto px-6">
					{merged.description && <p className="text-sm leading-relaxed">{merged.description}</p>}
					{merged.image && (
						<img
							src={merged.image}
							alt=""
							className="max-h-72 w-full rounded-lg border bg-muted object-contain"
							onError={(event) => {
								event.currentTarget.style.display = "none";
							}}
						/>
					)}
					<div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3 sm:grid-cols-4">
						{facts.map((fact) => (
							<div key={fact.label} className="min-w-0">
								<div className="text-[11px] text-muted-foreground">{fact.label}</div>
								<div className="mt-0.5 truncate text-xs font-medium">{fact.value}</div>
							</div>
						))}
						{!!types?.length && (
							<div className="col-span-2 border-t pt-2 sm:col-span-4">
								<div className="mb-1 text-[11px] text-muted-foreground">{t("settings.gallery.provides")}</div>
								<TypeBadges types={types} />
							</div>
						)}
					</div>
					<div className="flex flex-wrap gap-2">
						{links.map((link) => (
							<a
								key={link.label}
								href={link.href}
								target="_blank"
								rel="noopener noreferrer"
								className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								{link.label}
								<ExternalLink className="size-3" />
							</a>
						))}
					</div>
					<div className="border-t pt-3">
						{error ? (
							<p className="text-xs text-destructive">{error}</p>
						) : !detail ? (
							<div className="flex items-center gap-2 text-xs text-muted-foreground">
								<Loader2 className="size-3.5 animate-spin" />
								{t("settings.gallery.loadingReadme")}
							</div>
						) : detail.readme ? (
							<div className="text-sm">
								<Markdown text={detail.readme} />
							</div>
						) : (
							<p className="text-xs text-muted-foreground">{t("settings.gallery.noReadme")}</p>
						)}
					</div>
				</div>
				<div className="max-h-36 shrink-0 space-y-2 overflow-y-auto empty:hidden">{feedback}</div>
				{!installed && (
					<p className="flex items-start gap-1.5 text-xs text-muted-foreground">
						<TriangleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-500" />
						{t("settings.gallery.warning")}
					</p>
				)}
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						{t("common.close")}
					</Button>
					{installed ? (
						<Button disabled>
							<Check />
							{t("settings.gallery.installed")}
						</Button>
					) : (
						<Button disabled={disabled} onClick={onInstall}>
							{installing ? <Loader2 className="animate-spin" /> : <Download />}
							{installing ? t("settings.gallery.installing") : t("settings.packages.install")}
						</Button>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function compact(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
	if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
	return String(n);
}

function relativeTime(iso: string, locale: string): string {
	const time = new Date(iso).getTime();
	if (Number.isNaN(time)) return "";
	const seconds = (time - Date.now()) / 1000;
	const units: [Intl.RelativeTimeFormatUnit, number][] = [
		["year", 31_536_000],
		["month", 2_592_000],
		["week", 604_800],
		["day", 86_400],
		["hour", 3_600],
		["minute", 60],
	];
	const format = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
	for (const [unit, size] of units)
		if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
	return format.format(0, "minute");
}
