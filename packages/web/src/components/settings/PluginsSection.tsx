import type { PluginDetail, PluginMarketItem, PluginsStatus } from "@argonium/shared";
import {
	CheckCircle2,
	Download,
	ExternalLink,
	Loader2,
	MoreHorizontal,
	RefreshCw,
	Search,
	TriangleAlert,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { PluginAccounts } from "@/components/settings/PluginAccounts";
import { PluginIcon } from "@/components/settings/PluginIcon";
import { Group, Loading, Row, Segmented } from "@/components/settings/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { isNewerPluginVersion, pluginSearchState, splitPluginSpec } from "@/lib/plugin-update";
import { useSettings } from "@/stores/settings";

function RuntimeGroup({ status }: { status: PluginsStatus }) {
	const { t } = useTranslation();
	const enablePlugins = useSettings((s) => s.enablePlugins);
	const disablePlugins = useSettings((s) => s.disablePlugins);
	const [busy, setBusy] = useState(false);
	const description = status.enabled
		? t("settings.plugins.statusReady", { version: status.bunVersion })
		: t("settings.plugins.statusOff");

	return (
		<Group title={t("settings.plugins.runtime")}>
			<Row label={t("settings.plugins.enabledLabel")} description={description}>
				<Button
					variant={status.enabled ? "outline" : "default"}
					size="xs"
					disabled={busy}
					onClick={async () => {
						setBusy(true);
						await (status.enabled ? disablePlugins() : enablePlugins());
						setBusy(false);
					}}
				>
					{busy && <Loader2 className="animate-spin" />}
					{status.enabled ? t("settings.plugins.disable") : t("settings.plugins.enable")}
				</Button>
			</Row>
		</Group>
	);
}

function shortName(spec: string): string {
	return spec.replace(/^@magpie-community\/opencode-/, "").replace(/-auth(?:@.*)?$/, "");
}

function formatCompactCount(n?: number): string {
	if (!n || n <= 0) return "";
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
	if (n >= 1_000) return `${Math.round(n / 1_000)}k`;
	return String(n);
}

function formatDate(iso?: string, isZh = false): string {
	if (!iso) return "—";
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) return "—";
	if (isZh) return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日`;
	return d.toLocaleDateString();
}

function pickSummary(item: Pick<PluginMarketItem, "summaryZh" | "summaryEn" | "description">, isZh: boolean): string {
	if (isZh) return item.summaryZh || item.summaryEn || item.description || "";
	return item.summaryEn || item.summaryZh || item.description || "";
}

/** Installed managed plugins the last check found an update for. */
export function usePluginUpdateCount(): number {
	return useSettings((s) => {
		const byName = s.pluginUpdates?.byName;
		if (!byName || !s.plugins?.status?.enabled) return 0;
		return (s.plugins?.plugins ?? []).filter((p) => p.managed && byName[splitPluginSpec(p.spec).name]?.hasUpdate)
			.length;
	});
}

function Warning({ className }: { className?: string }) {
	const { t } = useTranslation();
	return (
		<div
			className={`flex gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-xs text-amber-800 dark:text-amber-300 ${className ?? ""}`}
		>
			<TriangleAlert className="size-4 shrink-0" />
			<p>{t("settings.plugins.warning")}</p>
		</div>
	);
}

/** Manage Magpie plugins and their independent accounts in one place. */
export function PluginsSection() {
	const { t } = useTranslation();
	const plugins = useSettings((s) => s.plugins);
	const pluginsTab = useSettings((s) => s.pluginsTab);
	const setPluginsTab = useSettings((s) => s.setPluginsTab);
	const updateCount = usePluginUpdateCount();
	if (!plugins) return <Loading />;
	const { status } = plugins;
	const errors = plugins.errors.length > 0 && (
		<pre className="mb-4 rounded-md bg-destructive/10 p-2 font-mono text-xs break-all whitespace-pre-wrap text-destructive">
			{plugins.errors.join("\n")}
		</pre>
	);
	if (!plugins.available || !status) {
		return (
			errors || <p className="py-8 text-center text-sm text-muted-foreground">{t("settings.plugins.unavailable")}</p>
		);
	}
	if (!status.enabled) {
		return (
			<>
				{errors}
				<Warning className="mb-6" />
				<RuntimeGroup status={status} />
			</>
		);
	}
	const tab = pluginsTab ?? (plugins.plugins.length > 0 ? "accounts" : "plugins");
	return (
		<>
			<Segmented
				ariaLabel={t("settings.plugins.title")}
				value={tab}
				onChange={setPluginsTab}
				options={[
					{ value: "accounts", label: t("settings.plugins.tabAccounts") },
					{
						value: "plugins",
						label: updateCount
							? t("settings.plugins.tabPluginsUpdates", { count: updateCount })
							: t("settings.plugins.tabPlugins"),
					},
				]}
			/>
			{errors}
			{tab === "accounts" ? (
				<PluginAccounts onBrowse={() => setPluginsTab("plugins")} />
			) : (
				<PluginManagement status={status} />
			)}
		</>
	);
}

/** The plugin catalogue and installed plugins. Rendered only while plugins are enabled. */
function PluginManagement({ status }: { status: PluginsStatus }) {
	const { t, i18n } = useTranslation();
	const isZh = i18n.language.toLowerCase().startsWith("zh");
	const plugins = useSettings((s) => s.plugins);
	const catalog = useSettings((s) => s.pluginCatalog);
	const updates = useSettings((s) => s.pluginUpdates);
	const checking = useSettings((s) => s.checkingPluginUpdates);
	const updatingAll = useSettings((s) => s.updatingAllPlugins);
	const refreshPluginUpdates = useSettings((s) => s.refreshPluginUpdates);
	const updateAllPlugins = useSettings((s) => s.updateAllPlugins);
	const loadPluginCatalog = useSettings((s) => s.loadPluginCatalog);
	const searchPlugins = useSettings((s) => s.searchPlugins);
	const updateCount = usePluginUpdateCount();

	const [query, setQuery] = useState("");
	const [results, setResults] = useState<PluginMarketItem[]>();
	const [searching, setSearching] = useState(false);
	const [selected, setSelected] = useState<PluginMarketItem>();
	const [removing, setRemoving] = useState<{ spec: string; name: string }>();

	useEffect(() => {
		void loadPluginCatalog();
	}, [loadPluginCatalog]);

	useEffect(() => {
		const q = query.trim();
		if (!q) {
			setResults(undefined);
			setSearching(false);
			return;
		}
		let cancelled = false;
		const timer = setTimeout(async () => {
			setSearching(true);
			const items = await searchPlugins(q);
			if (cancelled) return;
			setResults(items);
			setSearching(false);
		}, 300);
		return () => {
			cancelled = true;
			clearTimeout(timer);
		};
	}, [query, searchPlugins]);

	const installed = plugins?.plugins ?? [];
	const known = useMemo(() => {
		const m = new Map<string, PluginMarketItem>();
		for (const item of [...(catalog?.items ?? []), ...(results ?? [])]) m.set(item.name, item);
		return m;
	}, [catalog, results]);
	const shown = results ?? catalog?.items;
	const latest = (name: string, fallback = "") => updates?.byName[name]?.latestVersion || fallback;

	return (
		<>
			<Warning className="mb-4" />

			<Group
				title={t("settings.plugins.installed")}
				actions={
					installed.length > 0 && (
						<>
							<Button
								variant="ghost"
								size="xs"
								disabled={checking || updatingAll}
								onClick={async () => {
									const count = await refreshPluginUpdates(true);
									if (count !== undefined)
										toast.success(
											count > 0 ? t("settings.plugins.updatesFound", { count }) : t("settings.plugins.upToDate"),
										);
								}}
							>
								<RefreshCw className={checking ? "animate-spin" : undefined} />
								{checking ? t("settings.plugins.checkingUpdates") : t("settings.plugins.checkUpdates")}
							</Button>
							{updateCount > 0 && (
								<Button size="xs" disabled={updatingAll} onClick={() => void updateAllPlugins()}>
									{updatingAll && <Loader2 className="animate-spin" />}
									{t("settings.plugins.updateAll", { count: updateCount })}
								</Button>
							)}
						</>
					)
				}
			>
				{installed.length === 0 ? (
					<p className="py-4 text-sm text-muted-foreground">{t("settings.plugins.noInstalled")}</p>
				) : (
					installed.map((plugin) => {
						const { name, version } = splitPluginSpec(plugin.spec);
						const meta = known.get(name);
						const info = updates?.byName[name];
						const hasUpdate = Boolean(info?.hasUpdate);
						const displayName = meta?.displayName ?? shortName(name);
						const summary = meta ? pickSummary(meta, isZh) : name;
						const item: PluginMarketItem = meta ?? {
							name,
							version,
							displayName,
							community: name.startsWith("@magpie-community/"),
						};
						return (
							<div key={plugin.spec} className="flex items-center gap-3 py-2.5">
								<button
									type="button"
									className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left"
									onClick={() => setSelected(item)}
								>
									<PluginIcon icon={meta?.icon} iconUrl={meta?.iconUrl} displayName={displayName} size={34} />
									<div className="min-w-0 flex-1">
										<div className="flex flex-wrap items-center gap-1.5">
											<span className="truncate text-sm font-medium">{displayName}</span>
											{version && <span className="text-xs text-muted-foreground">v{version}</span>}
											{hasUpdate && info && (
												<Badge className="text-[10px]">
													{t("settings.plugins.updateAvailable", { version: info.latestVersion })}
												</Badge>
											)}
										</div>
										<div className="truncate text-xs text-muted-foreground" title={summary}>
											{summary}
										</div>
									</div>
								</button>
								{hasUpdate && plugin.managed && info && (
									<ChangeButton action="install" spec={`${name}@${info.latestVersion}`} disabled={updatingAll}>
										{t("settings.plugins.update")}
									</ChangeButton>
								)}
								{!plugin.managed && (
									<Badge variant="secondary" title={t("settings.plugins.manualDescription")}>
										{t("settings.plugins.manual")}
									</Badge>
								)}
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button variant="ghost" size="icon-xs" aria-label={t("common.actionsFor", { name: displayName })}>
											<MoreHorizontal />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="min-w-36">
										<DropdownMenuItem onSelect={() => setSelected(item)}>
											{t("settings.plugins.details")}
										</DropdownMenuItem>
										{plugin.managed && (
											<DropdownMenuItem
												variant="destructive"
												onSelect={() => setRemoving({ spec: plugin.spec, name: displayName })}
											>
												{t("settings.plugins.remove")}
											</DropdownMenuItem>
										)}
									</DropdownMenuContent>
								</DropdownMenu>
							</div>
						);
					})
				)}
			</Group>

			<Group title={t("settings.plugins.find")}>
				<div className="space-y-3 py-3">
					<div className="relative">
						<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
						<Input
							value={query}
							onChange={(e) => setQuery(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
							}}
							placeholder={t("settings.plugins.searchPlaceholder")}
							className="h-8 pl-8"
						/>
						{searching && (
							<Loader2 className="absolute top-1/2 right-2.5 size-4 -translate-y-1/2 animate-spin text-muted-foreground" />
						)}
					</div>
					{shown === undefined ? (
						<div className="flex items-center gap-2 py-2 text-sm text-muted-foreground">
							<Loader2 className="size-4 animate-spin" />
							{t("settings.plugins.loadingCatalog")}
						</div>
					) : shown.length === 0 ? (
						<p className="py-2 text-sm text-muted-foreground">{t("settings.plugins.noResults")}</p>
					) : (
						<div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
							{shown.map((item) => {
								const version = latest(item.name, item.version);
								const state = pluginSearchState(installed, item.name, version);
								const summary = pickSummary(item, isZh) || item.name;
								const weekly = formatCompactCount(item.weekly);
								return (
									<button
										key={item.name}
										type="button"
										onClick={() => setSelected(item)}
										className="flex flex-col gap-2 rounded-lg border p-3 text-left transition-colors hover:border-foreground/30 hover:bg-muted/30"
									>
										<div className="flex w-full items-center gap-2.5">
											<PluginIcon icon={item.icon} iconUrl={item.iconUrl} displayName={item.displayName} size={32} />
											<div className="min-w-0 flex-1">
												<div className="truncate text-sm font-medium">{item.displayName ?? shortName(item.name)}</div>
												<div className="flex items-center gap-2 overflow-hidden text-[11px] whitespace-nowrap text-muted-foreground">
													{item.community && (
														<span className="inline-flex items-center gap-0.5 text-emerald-600 dark:text-emerald-500">
															<CheckCircle2 className="size-3" />
															{t("settings.plugins.communityBadge")}
														</span>
													)}
													{weekly && (
														<span className="inline-flex items-center gap-0.5">
															<Download className="size-3" />
															{t("settings.plugins.weeklyDownloads", { value: weekly })}
														</span>
													)}
												</div>
											</div>
											{state !== "install" && (
												<Badge variant={state === "update" ? "default" : "secondary"} className="shrink-0">
													{state === "update" ? t("settings.plugins.update") : t("settings.plugins.installed")}
												</Badge>
											)}
										</div>
										<p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground" title={summary}>
											{summary}
										</p>
									</button>
								);
							})}
						</div>
					)}
				</div>
			</Group>

			<RuntimeGroup status={status} />

			{selected && (
				<PluginDetailDialog
					item={selected}
					installedSpec={installed.find((p) => splitPluginSpec(p.spec).name === selected.name)?.spec}
					managed={installed.find((p) => splitPluginSpec(p.spec).name === selected.name)?.managed ?? true}
					latestVersion={latest(selected.name)}
					isZh={isZh}
					onClose={() => setSelected(undefined)}
					onRemove={(spec, name) => setRemoving({ spec, name })}
				/>
			)}
			<RemovePluginDialog plugin={removing} onClose={() => setRemoving(undefined)} />
		</>
	);
}

function ChangeButton({
	action,
	spec,
	variant = "default",
	size = "xs",
	disabled,
	onDone,
	children,
}: {
	action: "install" | "remove";
	spec: string;
	variant?: "default" | "outline" | "destructive";
	size?: "xs" | "default";
	disabled?: boolean;
	onDone?: () => void;
	children: React.ReactNode;
}) {
	const changePlugin = useSettings((s) => s.changePlugin);
	const [busy, setBusy] = useState(false);
	return (
		<Button
			variant={variant}
			size={size}
			disabled={busy || disabled}
			onClick={async (e) => {
				e.stopPropagation();
				setBusy(true);
				const ok = await changePlugin(action, spec);
				setBusy(false);
				if (ok) onDone?.();
			}}
		>
			{busy && <Loader2 className="animate-spin" />}
			{children}
		</Button>
	);
}

function RemovePluginDialog({ plugin, onClose }: { plugin?: { spec: string; name: string }; onClose(): void }) {
	const { t } = useTranslation();
	return (
		<Dialog open={plugin !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>{t("settings.plugins.removeTitle", { name: plugin?.name ?? "" })}</DialogTitle>
				<DialogDescription>{t("settings.plugins.removeBody")}</DialogDescription>
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					{plugin && (
						<ChangeButton action="remove" spec={plugin.spec} variant="destructive" size="default" onDone={onClose}>
							{t("settings.plugins.remove")}
						</ChangeButton>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function PluginDetailDialog({
	item,
	installedSpec,
	managed,
	latestVersion,
	isZh,
	onClose,
	onRemove,
}: {
	item: PluginMarketItem;
	installedSpec?: string;
	managed: boolean;
	latestVersion: string;
	isZh: boolean;
	onClose(): void;
	onRemove(spec: string, name: string): void;
}) {
	const { t } = useTranslation();
	const getPluginDetail = useSettings((s) => s.getPluginDetail);
	const [detail, setDetail] = useState<PluginDetail>();
	const [loading, setLoading] = useState(true);
	useEffect(() => {
		let cancelled = false;
		void getPluginDetail(item.name).then((res) => {
			if (cancelled) return;
			setDetail(res);
			setLoading(false);
		});
		return () => {
			cancelled = true;
		};
	}, [item.name, getPluginDetail]);

	const merged: PluginDetail = detail ? { ...item, ...detail } : item;
	const version = detail?.version || latestVersion || item.version;
	const installedVersion = installedSpec ? splitPluginSpec(installedSpec).version : "";
	const hasUpdate = managed && isNewerPluginVersion(version, installedVersion);
	const name = merged.displayName ?? shortName(merged.name);
	const summary = pickSummary(merged, isZh);
	const weekly = formatCompactCount(merged.weekly);
	const npmUrl = `https://www.npmjs.com/package/${encodeURIComponent(merged.name)}`;
	const sourceUrl = merged.repository || merged.homepage;
	const spec = `${item.name}@${version}`;
	const facts = [
		{
			label: t("settings.plugins.detailVersion"),
			value: hasUpdate ? `v${installedVersion} → v${version}` : version ? `v${version}` : "—",
		},
		{
			label: t("settings.plugins.detailWeekly"),
			value: weekly ? t("settings.plugins.weeklyDownloads", { value: weekly }) : "—",
		},
		{ label: t("settings.plugins.detailLicense"), value: merged.license || "—" },
		{ label: t("settings.plugins.detailUpdated"), value: formatDate(merged.modified, isZh) },
	];

	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex max-h-[85vh] flex-col gap-4 sm:max-w-xl">
				<div className="flex min-w-0 items-center gap-3 pr-6">
					<PluginIcon icon={merged.icon} iconUrl={merged.iconUrl} displayName={merged.displayName} size={44} />
					<div className="min-w-0">
						<DialogTitle className="truncate">{name}</DialogTitle>
						<DialogDescription className="truncate text-xs">
							{merged.community ? `${t("settings.plugins.communityBadge")} · ` : ""}
							<span className="font-mono">{merged.name}</span>
						</DialogDescription>
					</div>
				</div>

				<div className="min-h-0 flex-1 space-y-4 overflow-y-auto">
					{summary && <p className="text-sm leading-relaxed text-foreground/90">{summary}</p>}
					<div className="grid grid-cols-2 gap-3 rounded-lg border bg-muted/40 p-3 sm:grid-cols-4">
						{facts.map((fact) => (
							<div key={fact.label}>
								<div className="text-[11px] text-muted-foreground">{fact.label}</div>
								<div className="mt-0.5 text-xs font-medium">{fact.value}</div>
							</div>
						))}
						{merged.providers && merged.providers.length > 0 && (
							<div className="col-span-2 border-t pt-2 sm:col-span-4">
								<div className="text-[11px] text-muted-foreground">{t("settings.plugins.detailProviders")}</div>
								<div className="mt-0.5 font-mono text-xs">{merged.providers.join(", ")}</div>
							</div>
						)}
					</div>
					<div className="flex flex-wrap gap-2">
						<a
							href={npmUrl}
							target="_blank"
							rel="noreferrer"
							className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
						>
							npm
							<ExternalLink className="size-3" />
						</a>
						{sourceUrl && (
							<a
								href={sourceUrl}
								target="_blank"
								rel="noreferrer"
								className="inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
							>
								{t("settings.plugins.detailSource")}
								<ExternalLink className="size-3" />
							</a>
						)}
					</div>
					{loading ? (
						<div className="flex items-center gap-2 text-xs text-muted-foreground">
							<Loader2 className="size-3.5 animate-spin" />
							{t("settings.plugins.detailLoading")}
						</div>
					) : (
						merged.readme && (
							<div className="border-t pt-3">
								<div className="mb-1.5 text-xs font-medium text-muted-foreground">
									{t("settings.plugins.detailReadme")}
								</div>
								<pre className="font-sans text-xs leading-relaxed break-words whitespace-pre-wrap text-foreground/80">
									{merged.readme}
								</pre>
							</div>
						)
					)}
				</div>

				{(!installedSpec || hasUpdate) && <Warning />}
				<DialogFooter>
					{installedSpec ? (
						managed ? (
							<>
								<Button variant="ghost" onClick={() => onRemove(installedSpec, name)}>
									{t("settings.plugins.remove")}
								</Button>
								{hasUpdate && (
									<ChangeButton action="install" spec={spec} size="default" onDone={onClose}>
										{t("settings.plugins.updateTo", { version })}
									</ChangeButton>
								)}
							</>
						) : (
							<Badge variant="secondary">{t("settings.plugins.manual")}</Badge>
						)
					) : (
						<>
							<Button variant="ghost" onClick={onClose}>
								{t("common.cancel")}
							</Button>
							<ChangeButton action="install" spec={spec} size="default" disabled={loading || !version} onDone={onClose}>
								{t("settings.plugins.install")}
							</ChangeButton>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
