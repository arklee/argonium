import type { ProviderCheckinResult, ProviderInfo, ProviderUsageWindow } from "@argonium/shared";
import { CalendarCheck, ChevronDown, ChevronUp, Loader2, MoreHorizontal, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlowPanel } from "@/components/settings/AuthFlowPanel";
import { PluginIcon } from "@/components/settings/PluginIcon";
import { Group, Loading } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { latestFlow, useSettings } from "@/stores/settings";

/** A plugin account is its own provider instance; its name combines the plugin and account label. */
export function pluginAccountName(provider: ProviderInfo): string {
	return provider.accountLabel ? `${provider.name} · ${provider.accountLabel}` : provider.name;
}

/** Plugin accounts in display order: by plugin, the base account before any extra ones. */
export function pluginAccountRows(providers: ProviderInfo[]): ProviderInfo[] {
	const plugins = providers.filter((provider) => provider.origin === "plugin");
	const byId = new Map(plugins.map((provider) => [provider.id, provider]));
	const baseOf = (provider: ProviderInfo) =>
		provider.baseProvider ? (byId.get(provider.baseProvider) ?? provider) : provider;
	return [...plugins].sort(
		(a, b) =>
			baseOf(a).name.localeCompare(baseOf(b).name, undefined, { sensitivity: "base" }) ||
			Number(Boolean(a.baseProvider)) - Number(Boolean(b.baseProvider)) ||
			(a.accountLabel ?? "").localeCompare(b.accountLabel ?? "", undefined, { sensitivity: "base", numeric: true }),
	);
}

function methodLabel(provider: ProviderInfo, method: ProviderInfo["methods"][number]): string {
	if (method.type === "api_key") {
		if (provider.origin === "plugin")
			return provider.stored ? t("settings.accounts.reconnect") : t("settings.accounts.connect");
		return provider.stored === "api_key" ? t("settings.accounts.replaceKey") : t("settings.accounts.addKey");
	}
	if (provider.stored === "oauth") return t("settings.accounts.signInAgain");
	return method.label ?? t("settings.accounts.signInWith", { name: method.name });
}

/** Installed plugins' accounts, each shown as an independent provider instance. */
export function PluginAccounts({ onBrowse }: { onBrowse(): void }) {
	const { t } = useTranslation();
	const providers = useSettings((s) => s.providers);
	const flows = useSettings((s) => s.flows);
	const pending = useSettings((s) => s.pendingAccounts);
	const [query, setQuery] = useState("");
	const [renaming, setRenaming] = useState<ProviderInfo>();
	const [adding, setAdding] = useState<ProviderInfo>();
	const [removing, setRemoving] = useState<ProviderInfo>();

	if (!providers) return <Loading />;
	const rows = pluginAccountRows(providers);
	if (!rows.length) {
		return (
			<div className="flex flex-col items-center gap-3 rounded-xl border px-4 py-10 text-center">
				<p className="text-sm text-muted-foreground">{t("settings.plugins.noProviders")}</p>
				<Button size="sm" onClick={onBrowse}>
					{t("settings.plugins.browse")}
				</Button>
			</div>
		);
	}
	const q = query.trim().toLowerCase();
	const results = rows.filter((p) => pluginAccountName(p).toLowerCase().includes(q) || p.id.toLowerCase().includes(q));

	// An account being added is not listed by providers.list until its sign-in succeeds.
	const bases = new Map(rows.filter((p) => !p.baseProvider).map((p) => [p.id, p]));
	const listed = new Set(rows.map((p) => p.id));
	const pendingRows = Object.entries(pending)
		.filter(([accountId, baseId]) => bases.has(baseId) && !listed.has(accountId))
		.map(([accountId, baseId]) => ({ accountId, base: bases.get(baseId)!, flow: latestFlow(flows, accountId) }))
		.filter((entry) => entry.flow && (entry.flow.status === "running" || entry.flow.status === "failed"));

	return (
		<>
			<Group title={t("settings.accounts.pluginTitle")}>
				<p className="py-2 text-xs leading-relaxed text-muted-foreground">{t("settings.accounts.pluginDescription")}</p>
				{(rows.length > 1 || query) && (
					<div className="py-3">
						<Input
							type="search"
							placeholder={t("settings.plugins.searchAccounts")}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
					</div>
				)}
				{results.length === 0 && (
					<p className="py-6 text-center text-sm text-muted-foreground">{t("models.noMatch")}</p>
				)}
				{results.map((provider) => (
					<PluginAccountRow
						key={provider.id}
						provider={provider}
						onRename={() => setRenaming(provider)}
						onAdd={() => setAdding(provider)}
						onRemove={() => setRemoving(provider)}
					/>
				))}
				{pendingRows.map((entry) => (
					<div key={entry.accountId} className="py-3">
						<div className="flex items-center gap-3">
							<PluginIcon iconUrl={entry.base.icon} displayName={entry.base.name} size={32} />
							<div className="min-w-0 flex-1">
								<div className="truncate text-sm font-medium">{entry.base.name}</div>
								<div className="text-xs text-muted-foreground">{t("settings.accounts.multi.adding")}</div>
							</div>
						</div>
						{entry.flow && <FlowPanel flow={entry.flow} />}
					</div>
				))}
			</Group>
			<AddPluginAccountDialog provider={adding} onClose={() => setAdding(undefined)} />
			<RenamePluginAccountDialog provider={renaming} onClose={() => setRenaming(undefined)} />
			<RemovePluginAccountDialog provider={removing} onClose={() => setRemoving(undefined)} />
		</>
	);
}

function PluginAccountRow({
	provider,
	onRename,
	onAdd,
	onRemove,
}: {
	provider: ProviderInfo;
	onRename(): void;
	onAdd(): void;
	onRemove(): void;
}) {
	const { t } = useTranslation();
	const flows = useSettings((s) => s.flows);
	const login = useSettings((s) => s.login);
	const logout = useSettings((s) => s.logout);
	const checkinProvider = useSettings((s) => s.checkinProvider);
	const accountState = useSettings((s) => s.providerAccounts[provider.id]);
	const capabilities = useApp((s) => (s.connection?.status === "connected" ? s.connection.capabilities : undefined));
	const canManage = capabilities?.includes("providers.multiAccount") === true;
	const canAccount = capabilities?.includes("providers.account") === true;
	const [busy, setBusy] = useState(false);
	const [detailsOpen, setDetailsOpen] = useState(false);

	const flow = latestFlow(flows, provider.id);
	const showFlow = flow && (flow.status === "running" || flow.status === "failed");
	const running = flow?.status === "running";
	const configured = provider.auth.configured;
	const features = canAccount && configured ? provider.accountFeatures : undefined;
	const hasUsage = features?.usage === true;
	const hasCheckin = features?.checkin === true;
	const extra = provider.baseProvider !== undefined;
	const canAdd = canManage && !extra && provider.multiAccount === true;
	const canRename = canManage;
	const hasMenu = canManage && (configured || canRename || (canAdd && !running));
	const latestCheckin = hasCheckin ? (accountState?.checkin ?? provider.lastCheckin?.result) : undefined;
	const subtitle = [
		configured ? t("settings.accounts.connected") : t("settings.accounts.notConnected"),
		configured && provider.modelCount > 0 ? t("settings.accounts.modelCount", { count: provider.modelCount }) : "",
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="py-3">
			<div className="flex items-center gap-3">
				<PluginIcon iconUrl={provider.icon} displayName={provider.name} size={32} />
				<div className="min-w-0 flex-1">
					<div className="truncate text-sm font-medium">{pluginAccountName(provider)}</div>
					<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
						{running && <Loader2 className="size-3 shrink-0 animate-spin" />}
						<span className="truncate">{running ? t("settings.accounts.signingIn") : subtitle}</span>
					</div>
					{latestCheckin && (
						<div
							className={cn(
								"mt-0.5 text-xs",
								["failed", "captcha", "action_required"].includes(latestCheckin.outcome)
									? "text-destructive"
									: "text-muted-foreground",
							)}
						>
							<span className="break-words">{checkinText(latestCheckin)}</span>
						</div>
					)}
					{accountState?.checkinError && !latestCheckin && (
						<div className="mt-0.5 text-xs text-destructive">{accountState.checkinError}</div>
					)}
				</div>
				<div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
					{!running && hasUsage && (
						<Button variant="ghost" size="xs" onClick={() => setDetailsOpen((open) => !open)}>
							{detailsOpen ? <ChevronUp /> : <ChevronDown />}
							{t("settings.accounts.account.details")}
						</Button>
					)}
					{!running && hasCheckin && (
						<Button
							variant="outline"
							size="xs"
							disabled={accountState?.checkingIn}
							onClick={() => {
								if (hasUsage) setDetailsOpen(true);
								void checkinProvider(provider.id);
							}}
						>
							{accountState?.checkingIn ? <Loader2 className="animate-spin" /> : <CalendarCheck />}
							{t("settings.accounts.account.checkin")}
						</Button>
					)}
					{!running &&
						!configured &&
						canManage &&
						provider.methods.map((method) => (
							<Button
								key={method.type}
								variant="outline"
								size="xs"
								onClick={() => void login(provider.id, method.type)}
							>
								{methodLabel(provider, method)}
							</Button>
						))}
					{busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
					{hasMenu && !running && (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button
									variant="ghost"
									size="icon-xs"
									aria-label={t("common.actionsFor", { name: pluginAccountName(provider) })}
								>
									<MoreHorizontal />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-44">
								{configured &&
									provider.methods.map((method) => (
										<DropdownMenuItem key={method.type} onSelect={() => void login(provider.id, method.type)}>
											{methodLabel(provider, method)}
										</DropdownMenuItem>
									))}
								{canAdd && (
									<DropdownMenuItem onSelect={onAdd}>
										<Plus />
										{t("settings.accounts.multi.add")}
									</DropdownMenuItem>
								)}
								{canRename && (
									<DropdownMenuItem onSelect={onRename}>{t("settings.accounts.multi.rename")}</DropdownMenuItem>
								)}
								{configured && (canRename || canAdd || provider.methods.length > 0) && <DropdownMenuSeparator />}
								{configured && (
									<DropdownMenuItem
										variant={extra ? "destructive" : undefined}
										onSelect={() => {
											if (extra) {
												onRemove();
												return;
											}
											setBusy(true);
											void logout(provider.id).finally(() => setBusy(false));
										}}
									>
										{extra ? t("settings.accounts.multi.remove") : t("common.signOut")}
									</DropdownMenuItem>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</div>
			</div>
			{detailsOpen && hasUsage && !showFlow && <AccountDetailsPanel providerId={provider.id} />}
			{showFlow && <FlowPanel flow={flow} />}
		</div>
	);
}

function AddPluginAccountDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const addAccount = useSettings((s) => s.addAccount);
	const [label, setLabel] = useState("");
	const [busy, setBusy] = useState(false);
	const close = () => {
		setLabel("");
		onClose();
	};
	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && close()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>{t("settings.accounts.multi.addTitle", { name: provider?.name ?? "" })}</DialogTitle>
				<DialogDescription>{t("settings.accounts.multi.addBody")}</DialogDescription>
				<form
					className="space-y-4"
					onSubmit={async (event) => {
						event.preventDefault();
						if (!provider) return;
						setBusy(true);
						await addAccount(provider.id, "api_key", label.trim() || undefined);
						setBusy(false);
						close();
					}}
				>
					<div className="space-y-1.5">
						<label htmlFor="plugin-account-label" className="text-sm font-medium">
							{t("settings.accounts.multi.label")}
						</label>
						<Input
							id="plugin-account-label"
							value={label}
							onChange={(event) => setLabel(event.target.value)}
							onKeyDown={(event) => {
								if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
							}}
							placeholder={t("settings.accounts.multi.labelPlaceholder")}
							className="h-8"
							autoFocus
						/>
					</div>
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={close}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" disabled={busy}>
							{busy && <Loader2 className="animate-spin" />}
							{t("settings.accounts.continue")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function RenamePluginAccountDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const renameAccount = useSettings((s) => s.renameAccount);
	const [label, setLabel] = useState<string>();
	const [busy, setBusy] = useState(false);
	const value = label ?? provider?.accountLabel ?? "";
	const close = () => {
		setLabel(undefined);
		onClose();
	};
	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && close()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>{t("settings.accounts.multi.rename")}</DialogTitle>
				<DialogDescription>{t("settings.accounts.multi.renameBody")}</DialogDescription>
				<form
					className="space-y-4"
					onSubmit={async (event) => {
						event.preventDefault();
						if (!provider) return;
						setBusy(true);
						await renameAccount(provider.id, value.trim());
						setBusy(false);
						close();
					}}
				>
					<Input
						value={value}
						onChange={(event) => setLabel(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
						}}
						placeholder={t("settings.accounts.multi.labelPlaceholder")}
						aria-label={t("settings.accounts.multi.label")}
						className="h-8"
						autoFocus
					/>
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={close}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" disabled={busy}>
							{busy && <Loader2 className="animate-spin" />}
							{t("common.save")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function RemovePluginAccountDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const logout = useSettings((s) => s.logout);
	const [busy, setBusy] = useState(false);
	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>
					{t("settings.accounts.multi.removeTitle", { name: provider ? pluginAccountName(provider) : "" })}
				</DialogTitle>
				<DialogDescription>{t("settings.accounts.multi.removeBody")}</DialogDescription>
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						disabled={busy}
						onClick={async () => {
							if (!provider) return;
							setBusy(true);
							await logout(provider.id);
							setBusy(false);
							onClose();
						}}
					>
						{busy && <Loader2 className="animate-spin" />}
						{t("settings.accounts.multi.remove")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function resetCountdown(iso: string, secs: number): string {
	const target = iso ? Date.parse(iso) : secs > 0 ? Date.now() + secs * 1000 : Number.NaN;
	if (!Number.isFinite(target) || target <= Date.now()) return "";
	const totalMinutes = Math.max(1, Math.round((target - Date.now()) / 60_000));
	const days = Math.floor(totalMinutes / 1440);
	const hours = Math.floor((totalMinutes % 1440) / 60);
	const minutes = totalMinutes % 60;
	if (days > 0) {
		return hours > 0
			? t("settings.accounts.account.resetsInDays", { days, hours })
			: t("settings.accounts.account.resetsInDaysOnly", { count: days });
	}
	if (hours > 0) return t("settings.accounts.account.resetsInHours", { hours, minutes });
	return t("settings.accounts.account.resetsInMinutes", { count: minutes });
}

const WINDOW_LABELS: Record<string, () => string> = {
	credits: () => t("settings.accounts.account.windows.credits"),
	"extra credits": () => t("settings.accounts.account.windows.extraCredits"),
	"total credits": () => t("settings.accounts.account.windows.totalCredits"),
	daily: () => t("settings.accounts.account.windows.daily"),
	"daily credits": () => t("settings.accounts.account.windows.dailyCredits"),
	weekly: () => t("settings.accounts.account.windows.weekly"),
	"weekly credits": () => t("settings.accounts.account.windows.weeklyCredits"),
	monthly: () => t("settings.accounts.account.windows.monthly"),
	"monthly credits": () => t("settings.accounts.account.windows.monthlyCredits"),
	session: () => t("settings.accounts.account.windows.session"),
	"free model tokens": () => t("settings.accounts.account.windows.freeModelTokens"),
};

function localizeWindowName(name: string): string {
	if (!name) return t("settings.accounts.account.windowFallback");
	const translate = WINDOW_LABELS[name.trim().toLowerCase()];
	return translate ? translate() : name;
}

function localizePlanName(plan: string): string {
	const normalized = plan.trim().toLowerCase();
	if (normalized === "free plan" || normalized === "free") return t("settings.accounts.account.freePlan");
	return plan;
}

function windowAmountText(w: ProviderUsageWindow): string {
	if (w.display) {
		if (w.used !== null && !w.display.includes("%")) {
			return `${w.display} · ${t("settings.accounts.account.usedPercent", { percent: Math.round(w.used) })}`;
		}
		return w.display;
	}
	if (w.used !== null) return t("settings.accounts.account.usedPercent", { percent: Math.round(w.used) });
	if (w.balance !== null) return t("settings.accounts.account.walletLeft", { balance: w.balance, unit: w.unit });
	return "";
}

export function checkinText(result: ProviderCheckinResult): string {
	const status = {
		claimed: t("settings.accounts.account.checkinClaimed"),
		done: t("settings.accounts.account.checkinDone"),
		ineligible: t("settings.accounts.account.checkinIneligible"),
		inactive: t("settings.accounts.account.checkinInactive"),
		captcha: t("settings.accounts.account.checkinCaptcha"),
		action_required: t("settings.accounts.account.checkinActionRequired"),
		failed: t("settings.accounts.account.checkinFailed"),
	}[result.outcome];
	const bonus = [
		result.credit > 0 ? t("settings.accounts.account.creditBonus", { credit: result.credit }) : "",
		result.streak > 0 ? t("settings.accounts.account.streak", { count: result.streak }) : "",
	]
		.filter(Boolean)
		.join(" · ");
	return [status, bonus && `(${bonus})`, result.message && `— ${result.message}`].filter(Boolean).join(" ");
}

function AccountDetailsPanel({ providerId }: { providerId: string }) {
	const { t } = useTranslation();
	const state = useSettings((s) => s.providerAccounts[providerId]);
	const loadAccountUsage = useSettings((s) => s.loadAccountUsage);

	useEffect(() => {
		if (!state?.usage && !state?.loading && !state?.error) {
			void loadAccountUsage(providerId);
		}
	}, [providerId, state?.usage, state?.loading, state?.error, loadAccountUsage]);

	const usage = state?.usage;
	const meta = usage
		? [
				usage.plan && t("settings.accounts.account.plan", { plan: localizePlanName(usage.plan) }),
				usage.user && t("settings.accounts.account.account", { user: usage.user }),
				usage.until &&
					(usage.renew === "auto"
						? t("settings.accounts.account.renewsOn", { date: usage.until.slice(0, 10) })
						: t("settings.accounts.account.endsOn", { date: usage.until.slice(0, 10) })),
				usage.balance && t("settings.accounts.account.balance", { balance: usage.balance }),
				usage.resets && usage.resets.count > 0
					? t("settings.accounts.account.resetsCount", { count: usage.resets.count })
					: "",
			].filter(Boolean)
		: [];
	const hasBody =
		usage && (meta.length > 0 || usage.windows.length > 0 || Boolean(usage.error) || usage.signIn === "expired");

	return (
		<div className="mt-3 space-y-2.5 rounded-lg bg-muted/50 p-3 text-xs">
			{state?.loading && !usage && (
				<p className="flex items-center gap-2 text-muted-foreground">
					<Loader2 className="size-3.5 animate-spin" />
					{t("settings.accounts.account.loading")}
				</p>
			)}
			{state?.error && <p className="whitespace-pre-wrap text-destructive">{state.error}</p>}
			{usage && (
				<div className="space-y-2.5">
					<div className="flex items-start justify-between gap-2">
						<div className="flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
							{meta.map((item) => (
								<span key={item}>{item}</span>
							))}
							{!hasBody && <span>{t("settings.accounts.account.empty")}</span>}
						</div>
						<Button
							variant="ghost"
							size="icon-xs"
							disabled={state?.loading}
							title={t("settings.accounts.account.refresh")}
							aria-label={t("settings.accounts.account.refresh")}
							onClick={() => void loadAccountUsage(providerId)}
						>
							<RefreshCw className={cn("size-3.5", state?.loading && "animate-spin")} />
						</Button>
					</div>
					{usage.signIn === "expired" && (
						<p className="text-destructive">{t("settings.accounts.account.sessionExpired")}</p>
					)}
					{usage.error && <p className="whitespace-pre-wrap text-destructive">{usage.error}</p>}
					{usage.windows.length > 0 && (
						<div className="space-y-2">
							{usage.windows.map((w, index) => {
								const amount = windowAmountText(w);
								const reset = resetCountdown(w.resetsAt, w.resetSecs);
								const pct = w.used === null ? null : Math.min(100, Math.max(0, w.used));
								return (
									// biome-ignore lint/suspicious/noArrayIndexKey: plugin windows have no unique id
									<div key={`${w.name}-${index}`} className="space-y-1">
										<div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
											<span className="font-medium text-foreground">{localizeWindowName(w.name)}</span>
											<span className="tabular-nums text-muted-foreground">
												{[amount, reset].filter(Boolean).join(" · ")}
											</span>
										</div>
										{pct !== null && (
											<div className="h-1.5 overflow-hidden rounded-full bg-muted">
												<div
													className={cn(
														"h-full origin-left rounded-full transition-transform",
														w.used !== null && w.used >= 95
															? "bg-destructive"
															: w.used !== null && w.used >= 80
																? "bg-amber-500"
																: "bg-primary",
													)}
													style={{ transform: `scaleX(${pct / 100})` }}
												/>
											</div>
										)}
									</div>
								);
							})}
						</div>
					)}
				</div>
			)}
		</div>
	);
}
