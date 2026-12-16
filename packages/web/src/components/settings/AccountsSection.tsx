import type {
	AccountPool,
	AuthFlow,
	AuthType,
	ProviderCheckinResult,
	ProviderInfo,
	ProviderUsageWindow,
} from "@argonium/shared";
import {
	CalendarCheck,
	Check,
	ChevronDown,
	ChevronRight,
	ChevronUp,
	Loader2,
	MoreHorizontal,
	Plus,
	RefreshCw,
	Shuffle,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { AddProviderDialog } from "@/components/settings/AddProviderDialog";
import { FlowPanel } from "@/components/settings/AuthFlowPanel";
import { AuthJsonEditor, ModelsJsonEditor } from "@/components/settings/ModelsJsonEditor";
import { ProviderEditor } from "@/components/settings/ProviderEditor";
import { Group, Loading, Row } from "@/components/settings/parts";
import { Badge } from "@/components/ui/badge";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { latestFlow, useSettings } from "@/stores/settings";

export interface RowActions {
	edit(provider: ProviderInfo): void;
	addCustom(): void;
	editJson(file: "models" | "auth"): void;
	remove(provider: ProviderInfo): void;
	addAccount(provider: ProviderInfo): void;
	renameAccount(provider: ProviderInfo): void;
	removeAccount(provider: ProviderInfo): void;
}

/** A provider with the extra accounts added to it (`providers.multiAccount`). */
export interface ProviderTree {
	base: ProviderInfo;
	accounts: ProviderInfo[];
}

let catalogRefresh: Promise<void> | undefined;

/** Fetch the built-in model catalogs now (`models.refreshCatalog`) and report the outcome as a toast. */
function refreshModelCatalog(providers: ProviderInfo[]): Promise<void> {
	catalogRefresh ??= (async () => {
		const id = toast.loading(t("settings.accounts.refreshCatalog"));
		const nameOf = (pid: string) => providers.find((p) => p.id === pid)?.name ?? pid;
		const names = (ids: string[]) => ids.map(nameOf).join(", ");
		try {
			const { failed, reloginRequired } = await getClient().request("models.refreshCatalog", {});
			if (failed.length > 0) {
				const description =
					failed.length > 1 ? failed.map((f) => `${nameOf(f.providerId)}: ${f.error}`).join("\n") : failed[0]?.error;
				toast.error(
					t("settings.accounts.refreshCatalogPartial", { providers: names(failed.map((f) => f.providerId)) }),
					{ id, description },
				);
				if (reloginRequired.length > 0)
					toast.warning(t("settings.accounts.refreshCatalogRelogin", { providers: names(reloginRequired) }));
			} else if (reloginRequired.length > 0)
				toast.warning(t("settings.accounts.refreshCatalogRelogin", { providers: names(reloginRequired) }), { id });
			else toast.success(t("settings.accounts.refreshCatalogDone"), { id });
		} catch (e) {
			toast.error(t("settings.accounts.refreshCatalogFailed", { error: e instanceof Error ? e.message : String(e) }), {
				id,
			});
		} finally {
			catalogRefresh = undefined;
		}
	})();
	return catalogRefresh;
}

function useMultiAccount() {
	return useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("providers.multiAccount"),
	);
}

/** Group the provider list into providers and their extra accounts. */
export function buildProviderTrees(providers: ProviderInfo[]): ProviderTree[] {
	const ids = new Set(providers.map((p) => p.id));
	const trees = new Map<string, ProviderTree>();
	// An account whose base is not listed shows as a provider of its own.
	for (const p of providers)
		if (!p.baseProvider || !ids.has(p.baseProvider)) trees.set(p.id, { base: p, accounts: [] });
	for (const p of providers) if (p.baseProvider && ids.has(p.baseProvider)) trees.get(p.baseProvider)?.accounts.push(p);
	return [...trees.values()];
}

export function treeSignedIn(tree: ProviderTree): boolean {
	return tree.base.auth.configured || tree.accounts.some((p) => p.auth.configured);
}

export function isProviderShown(tree: ProviderTree, flows: Record<string, AuthFlow>): boolean {
	const hasActiveFlow = [tree.base, ...tree.accounts].some((p) => {
		const status = latestFlow(flows, p.id)?.status;
		return status === "running" || status === "failed";
	});
	return (
		treeSignedIn(tree) ||
		tree.base.origin === "custom" ||
		Boolean(tree.base.config) ||
		tree.accounts.length > 0 ||
		hasActiveFlow
	);
}

/**
 * The dialogs a provider list / detail page opens (endpoint editor, JSON editors, removal, accounts),
 * shared by Providers and magpie plugins.
 */
export function useProviderDialogs(): { actions: RowActions; dialogs: ReactNode } {
	// `provider: undefined`: adding a new one. The key remounts the form for each opening.
	const [editing, setEditing] = useState<{ provider?: ProviderInfo; key: number }>();
	const [jsonEditor, setJsonEditor] = useState<"models" | "auth">();
	const [removing, setRemoving] = useState<ProviderInfo>();
	const [accountDialog, setAccountDialog] = useState<{ kind: "add" | "rename" | "remove"; provider: ProviderInfo }>();
	const actions: RowActions = {
		edit: (provider) => setEditing({ provider, key: Date.now() }),
		addCustom: () => setEditing({ key: Date.now() }),
		editJson: setJsonEditor,
		remove: setRemoving,
		addAccount: (provider) => setAccountDialog({ kind: "add", provider }),
		renameAccount: (provider) => setAccountDialog({ kind: "rename", provider }),
		removeAccount: (provider) => setAccountDialog({ kind: "remove", provider }),
	};
	const dialogs = (
		<>
			{editing && (
				<ProviderEditor
					key={editing.key}
					provider={editing.provider}
					open
					onOpenChange={(open) => !open && setEditing(undefined)}
					onEditJson={() => {
						setEditing(undefined);
						setJsonEditor("models");
					}}
				/>
			)}
			<ModelsJsonEditor open={jsonEditor === "models"} onOpenChange={(open) => !open && setJsonEditor(undefined)} />
			<AuthJsonEditor open={jsonEditor === "auth"} onOpenChange={(open) => !open && setJsonEditor(undefined)} />
			<RemoveDialog provider={removing} onClose={() => setRemoving(undefined)} />
			<AddAccountDialog
				provider={accountDialog?.kind === "add" ? accountDialog.provider : undefined}
				onClose={() => setAccountDialog(undefined)}
			/>
			<RenameAccountDialog
				provider={accountDialog?.kind === "rename" ? accountDialog.provider : undefined}
				onClose={() => setAccountDialog(undefined)}
			/>
			<RemoveAccountDialog
				provider={accountDialog?.kind === "remove" ? accountDialog.provider : undefined}
				onClose={() => setAccountDialog(undefined)}
			/>
		</>
	);
	return { actions, dialogs };
}

/**
 * Built-in providers and custom endpoints (plugin providers live under magpie plugins): the ones set
 * up as one row each, the rest behind "Add provider". A row opens the provider's page.
 */
export function AccountsSection({ onPlugins }: { onPlugins?: () => void } = {}) {
	const { t } = useTranslation();
	const providers = useSettings((s) => s.providers);
	const flows = useSettings((s) => s.flows);
	const setSection = useSettings((s) => s.setSection);
	const openPlugins = onPlugins ?? (() => setSection("plugins"));
	const { actions, dialogs } = useProviderDialogs();
	const [adding, setAdding] = useState(false);
	const rawEditor = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("config.text"),
	);
	const canRefreshCatalog = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("models.catalogRefresh"),
	);
	if (!providers) return <Loading />;

	const trees = buildProviderTrees(providers).filter((tree) => tree.base.origin !== "plugin");
	const shown = trees.filter((tree) => isProviderShown(tree, flows));
	const available = trees.filter((tree) => !isProviderShown(tree, flows)).map((tree) => tree.base);
	const hasPluginProviders = providers.some((p) => p.origin === "plugin");

	return (
		<>
			<Group
				title={t("settings.accounts.connected")}
				actions={
					<>
						<Button variant="outline" size="xs" onClick={() => setAdding(true)}>
							<Plus />
							{t("settings.accounts.addProvider")}
						</Button>
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button variant="ghost" size="icon-xs" aria-label={t("settings.accounts.more")}>
									<MoreHorizontal />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-52">
								<DropdownMenuItem onSelect={actions.addCustom}>{t("settings.accounts.addCustom")}</DropdownMenuItem>
								{canRefreshCatalog && (
									<DropdownMenuItem onSelect={() => void refreshModelCatalog(providers)}>
										{t("settings.accounts.refreshCatalog")}
									</DropdownMenuItem>
								)}
								{rawEditor && (
									<>
										<DropdownMenuSeparator />
										<DropdownMenuItem onSelect={() => actions.editJson("models")}>
											{t("settings.accounts.editFile", { file: "models.json" })}
										</DropdownMenuItem>
										<DropdownMenuItem onSelect={() => actions.editJson("auth")}>
											{t("settings.accounts.editFile", { file: "auth.json" })}
										</DropdownMenuItem>
									</>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					</>
				}
			>
				{shown.length === 0 ? (
					<div className="flex flex-col items-center gap-3 py-10 text-center">
						<p className="text-sm text-muted-foreground">{t("settings.accounts.empty")}</p>
						<Button size="sm" onClick={() => setAdding(true)}>
							<Plus />
							{t("settings.accounts.addProvider")}
						</Button>
					</div>
				) : (
					shown.map((tree) => <ProviderItem key={tree.base.id} tree={tree} actions={actions} />)
				)}
			</Group>
			{hasPluginProviders && (
				<button
					type="button"
					onClick={openPlugins}
					className="flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
				>
					{t("settings.accounts.pluginProvidersHint")}
					<ChevronRight className="size-3.5" />
				</button>
			)}
			<AddProviderDialog
				open={adding}
				onOpenChange={setAdding}
				providers={available}
				onEditEndpoint={(provider) => {
					setAdding(false);
					actions.edit(provider);
				}}
				onCustom={() => {
					setAdding(false);
					actions.addCustom();
				}}
				onPlugins={() => {
					setAdding(false);
					openPlugins();
				}}
			/>
			{dialogs}
		</>
	);
}

/**
 * One provider in a list: a flat row when it has a single account, or an expanded header + account
 * list when multiple accounts (or a new account sign-in) are present.
 */
export function ProviderItem({ tree, actions }: { tree: ProviderTree; actions: RowActions }) {
	const { t } = useTranslation();
	const flows = useSettings((s) => s.flows);
	const pending = useSettings((s) => s.pendingAccounts);
	const multiAccount = useMultiAccount();
	const poolSupported = usePoolSupport();
	const [poolOpen, setPoolOpen] = useState(false);
	const { base, accounts } = tree;
	const hasAccounts = accounts.length > 0;

	// The sign-in of an account that is not listed (yet, or no longer: it failed) shows under its base.
	const listed = new Set(accounts.map((p) => p.id));
	const orphanFlows = Object.entries(pending)
		.filter(([accountId, baseId]) => baseId === base.id && !listed.has(accountId))
		.flatMap(([accountId]) => latestFlow(flows, accountId) ?? [])
		.filter((flow) => flow.status === "running" || flow.status === "failed");

	if (!hasAccounts && orphanFlows.length === 0) {
		return <SingleProviderRow provider={base} actions={actions} />;
	}

	const signedIn = treeSignedIn(tree);
	const members = [base, ...accounts];
	const summary = [
		t("settings.accounts.accountCount", {
			count: members.length,
			signedIn: members.filter((p) => p.auth.configured).length,
		}),
		signedIn && base.modelCount > 0 ? t("settings.accounts.modelCount", { count: base.modelCount }) : "",
	]
		.filter(Boolean)
		.join(" · ");

	const canAdd = multiAccount && base.multiAccount === true;
	const showPool = poolSupported && hasAccounts;
	const poolLabel = base.pool?.enabled
		? t("settings.accounts.poolSummary", {
				strategy:
					base.pool.strategy === "quota" ? t("settings.accounts.pool.quota") : t("settings.accounts.pool.rotate"),
			})
		: t("settings.accounts.pool.title");

	return (
		<div>
			<div className="flex flex-wrap items-center gap-x-3 gap-y-2 pt-3 pb-2">
				<span className={cn("size-2 shrink-0 rounded-full", signedIn ? "bg-emerald-500" : "bg-muted-foreground/30")} />
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="truncate text-sm font-medium">{base.name}</span>
						<OriginBadge provider={base} />
					</div>
					<div className="truncate text-xs text-muted-foreground">{summary}</div>
				</div>
				<div className="ml-auto flex shrink-0 items-center gap-1">
					{showPool && (
						<Button variant={base.pool?.enabled ? "secondary" : "ghost"} size="xs" onClick={() => setPoolOpen(true)}>
							<Shuffle />
							{poolLabel}
						</Button>
					)}
					{canAdd && (
						<Button variant="ghost" size="xs" onClick={() => actions.addAccount(base)}>
							<Plus />
							{t("settings.accounts.multi.addShort")}
						</Button>
					)}
					{base.origin !== "plugin" && <EndpointMenu provider={base} actions={actions} />}
				</div>
			</div>
			<div className="mb-3 ml-4 divide-y rounded-lg border bg-muted/20 px-3">
				<AccountRow provider={base} base={base} hasAccounts actions={actions} />
				{accounts.map((account) => (
					<AccountRow key={account.id} provider={account} base={base} hasAccounts actions={actions} />
				))}
				{orphanFlows.map((flow) => (
					<div key={flow.flowId} className="pb-3">
						<FlowPanel flow={flow} />
					</div>
				))}
			</div>
			{showPool && <PoolDialog tree={tree} open={poolOpen} onOpenChange={setPoolOpen} />}
		</div>
	);
}

/** Flat row for a provider with a single account: status, direct actions, and one unified menu. */
function SingleProviderRow({ provider, actions }: { provider: ProviderInfo; actions: RowActions }) {
	const { t } = useTranslation();
	const flows = useSettings((s) => s.flows);
	const login = useSettings((s) => s.login);
	const logout = useSettings((s) => s.logout);
	const checkinProvider = useSettings((s) => s.checkinProvider);
	const accountState = useSettings((s) => s.providerAccounts[provider.id]);
	const multiAccount = useMultiAccount();
	const supportsAccount = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("providers.account"),
	);
	const [busy, setBusy] = useState(false);
	const [detailsOpen, setDetailsOpen] = useState(false);

	const flow = latestFlow(flows, provider.id);
	const showFlow = flow && (flow.status === "running" || flow.status === "failed");
	const running = flow?.status === "running";
	const configured = provider.auth.configured;
	const features = supportsAccount && configured ? provider.accountFeatures : undefined;
	const hasUsage = features?.usage === true;
	const hasCheckin = features?.checkin === true;
	const showAccountPanel = Boolean(features && detailsOpen);
	const latestCheckin = hasCheckin
		? accountState?.checkin
			? { result: accountState.checkin, source: "manual" as const }
			: provider.lastCheckin
		: undefined;

	const canAdd = multiAccount && provider.multiAccount === true;
	const canRename = multiAccount && provider.multiAccount === true;
	const menuMethods = configured ? provider.methods : [];
	const hasEndpoint = provider.origin !== "plugin";
	const custom = provider.origin === "custom";
	const hasGroup1 = menuMethods.length > 0 || canAdd || canRename;
	const hasGroup3 = Boolean(provider.stored);
	const hasMenu = hasGroup1 || hasEndpoint || hasGroup3;

	const subtitle = [
		statusText(provider),
		configured && provider.modelCount > 0 ? t("settings.accounts.modelCount", { count: provider.modelCount }) : "",
	]
		.filter(Boolean)
		.join(" · ");

	return (
		<div className="py-3">
			<div className="flex items-center gap-3">
				<span
					className={cn("size-2 shrink-0 rounded-full", configured ? "bg-emerald-500" : "bg-muted-foreground/30")}
				/>
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="truncate text-sm font-medium">{provider.name}</span>
						<OriginBadge provider={provider} />
						{provider.accountLabel && (
							<span className="truncate text-xs text-muted-foreground">· {provider.accountLabel}</span>
						)}
					</div>
					<div className="flex items-center gap-1.5 text-xs text-muted-foreground">
						{running && <Loader2 className="size-3 shrink-0 animate-spin" />}
						<span className="truncate">{running ? t("settings.accounts.signingIn") : subtitle}</span>
					</div>
					{latestCheckin && (
						<div
							className={cn(
								"mt-0.5 flex items-center gap-1.5 text-xs",
								latestCheckin.result.outcome === "failed" || latestCheckin.result.outcome === "captcha"
									? "text-destructive"
									: "text-muted-foreground",
							)}
						>
							{latestCheckin.source === "auto" && (
								<Badge variant="outline" className="h-4 px-1 text-[10px]">
									{t("settings.accounts.account.autoCheckinSource")}
								</Badge>
							)}
							<span className="truncate">{checkinText(latestCheckin.result)}</span>
						</div>
					)}
					{accountState?.checkinError && !latestCheckin && (
						<div className="mt-0.5 truncate text-xs text-destructive">{accountState.checkinError}</div>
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
					{!configured && custom && (
						<Button variant="outline" size="xs" onClick={() => actions.edit(provider)}>
							{t("settings.accounts.editProvider")}
						</Button>
					)}
					{!configured && provider.methods.length === 0 && !custom && (
						<span className="text-xs text-muted-foreground">{t("settings.accounts.setupEnvironment")}</span>
					)}
					{busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
					{hasMenu && !running && (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button variant="ghost" size="icon-xs" aria-label={t("common.actionsFor", { name: provider.name })}>
									<MoreHorizontal />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-44">
								{menuMethods.map((method) => (
									<DropdownMenuItem key={method.type} onSelect={() => void login(provider.id, method.type)}>
										{methodLabel(provider, method)}
									</DropdownMenuItem>
								))}
								{canAdd && (
									<DropdownMenuItem onSelect={() => actions.addAccount(provider)}>
										{t("settings.accounts.multi.add")}
									</DropdownMenuItem>
								)}
								{canRename && (
									<DropdownMenuItem onSelect={() => actions.renameAccount(provider)}>
										{t("settings.accounts.multi.rename")}
									</DropdownMenuItem>
								)}
								{hasGroup1 && (hasEndpoint || hasGroup3) && <DropdownMenuSeparator />}
								{hasEndpoint && (
									<DropdownMenuItem onSelect={() => actions.edit(provider)}>
										{custom ? t("settings.accounts.editProvider") : t("settings.accounts.editEndpoint")}
									</DropdownMenuItem>
								)}
								{hasEndpoint && (custom || provider.config) && !provider.fixed && (
									<DropdownMenuItem variant="destructive" onSelect={() => actions.remove(provider)}>
										{custom ? t("settings.accounts.deleteProvider") : t("settings.accounts.resetEndpoint")}
									</DropdownMenuItem>
								)}
								{hasEndpoint && hasGroup3 && <DropdownMenuSeparator />}
								{provider.stored && (
									<DropdownMenuItem
										onSelect={async () => {
											setBusy(true);
											setDetailsOpen(false);
											await logout(provider.id);
											setBusy(false);
										}}
									>
										{provider.origin === "plugin"
											? t("settings.accounts.disconnect")
											: provider.stored === "oauth"
												? t("common.signOut")
												: t("settings.accounts.removeKey")}
									</DropdownMenuItem>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</div>
			</div>
			{showAccountPanel && !showFlow && <AccountDetailsPanel providerId={provider.id} />}
			{showFlow && <FlowPanel flow={flow} />}
		</div>
	);
}

function OriginBadge({ provider }: { provider: ProviderInfo }) {
	const { t } = useTranslation();
	if (provider.origin === "custom") return <Badge variant="secondary">{t("settings.accounts.custom")}</Badge>;
	if (provider.origin !== "builtin") return null;
	const hasBaseUrl = Boolean(provider.config?.baseUrl);
	const customModels = provider.config?.models ?? [];
	if (!hasBaseUrl && customModels.length === 0) return null;
	return (
		<>
			{hasBaseUrl && (
				<Badge variant="outline" title={provider.config?.baseUrl}>
					{t("settings.accounts.customEndpoint")}
				</Badge>
			)}
			{customModels.length > 0 && (
				<Badge variant="outline" title={customModels.map((m) => m.id).join(", ")}>
					{t("settings.accounts.customModelCount", { count: customModels.length })}
				</Badge>
			)}
		</>
	);
}

/** Endpoint changes for a built-in or custom provider (plugin providers are defined by their plugin). */
function EndpointMenu({ provider, actions }: { provider: ProviderInfo; actions: RowActions }) {
	const { t } = useTranslation();
	if (provider.origin === "plugin") return null;
	const custom = provider.origin === "custom";
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="xs">
					{t("settings.accounts.endpoint")}
					<ChevronDown />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end" className="min-w-44">
				<DropdownMenuItem onSelect={() => actions.edit(provider)}>
					{custom ? t("settings.accounts.editProvider") : t("settings.accounts.editEndpoint")}
				</DropdownMenuItem>
				{(custom || provider.config) && !provider.fixed && (
					<DropdownMenuItem variant="destructive" onSelect={() => actions.remove(provider)}>
						{custom ? t("settings.accounts.deleteProvider") : t("settings.accounts.resetEndpoint")}
					</DropdownMenuItem>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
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

/** One account of a provider (the provider itself is its default account). */
function AccountRow({
	provider,
	base,
	hasAccounts,
	actions,
}: {
	provider: ProviderInfo;
	base: ProviderInfo;
	hasAccounts: boolean;
	actions: RowActions;
}) {
	const { t } = useTranslation();
	const flows = useSettings((s) => s.flows);
	const login = useSettings((s) => s.login);
	const logout = useSettings((s) => s.logout);
	const checkinProvider = useSettings((s) => s.checkinProvider);
	const accountState = useSettings((s) => s.providerAccounts[provider.id]);
	const multiAccount = useMultiAccount();
	const supportsAccount = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("providers.account"),
	);
	const [busy, setBusy] = useState(false);
	const [detailsOpen, setDetailsOpen] = useState(false);
	const extra = provider.baseProvider !== undefined;
	const flow = latestFlow(flows, provider.id);
	const showFlow = flow && (flow.status === "running" || flow.status === "failed");
	const running = flow?.status === "running";
	const configured = provider.auth.configured;
	const features = supportsAccount && configured ? provider.accountFeatures : undefined;
	const hasUsage = features?.usage === true;
	const hasCheckin = features?.checkin === true;
	const showAccountPanel = Boolean(features && detailsOpen);
	const latestCheckin = hasCheckin
		? accountState?.checkin
			? { result: accountState.checkin, source: "manual" as const }
			: provider.lastCheckin
		: undefined;
	const canAdd = multiAccount && !extra && base.multiAccount === true;
	const canRename = multiAccount && (extra || hasAccounts || canAdd);
	const name =
		provider.accountLabel || (extra ? t("settings.accounts.multi.unnamed") : t("settings.accounts.multi.default"));
	// Signed in: re-sign-in / replace key go to the menu. Signed out: the ways to sign in are the row's buttons.
	const menuMethods = configured ? provider.methods : [];
	const hasMenu = menuMethods.length > 0 || Boolean(provider.stored) || canRename || (extra && multiAccount);

	return (
		<div className="py-3">
			<div className="flex items-center gap-3">
				<span
					className={cn("size-2 shrink-0 rounded-full", configured ? "bg-emerald-500" : "bg-muted-foreground/30")}
				/>
				<div className="min-w-0 flex-1">
					<div className="truncate text-sm font-medium">{name}</div>
					<div className="text-xs text-muted-foreground">{statusText(provider)}</div>
					{latestCheckin && (
						<div
							className={cn(
								"mt-0.5 flex items-center gap-1.5 text-xs",
								latestCheckin.result.outcome === "failed" || latestCheckin.result.outcome === "captcha"
									? "text-destructive"
									: "text-muted-foreground",
							)}
						>
							{latestCheckin.source === "auto" && (
								<Badge variant="outline" className="h-4 px-1 text-[10px]">
									{t("settings.accounts.account.autoCheckinSource")}
								</Badge>
							)}
							<span className="truncate">{checkinText(latestCheckin.result)}</span>
						</div>
					)}
					{accountState?.checkinError && !latestCheckin && (
						<div className="mt-0.5 truncate text-xs text-destructive">{accountState.checkinError}</div>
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
					{!configured && provider.origin === "custom" && !extra && (
						<Button variant="outline" size="xs" onClick={() => actions.edit(provider)}>
							{t("settings.accounts.editProvider")}
						</Button>
					)}
					{!configured && provider.methods.length === 0 && provider.origin !== "custom" && (
						<span className="text-xs text-muted-foreground">{t("settings.accounts.setupEnvironment")}</span>
					)}
					{busy && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
					{hasMenu && !running && (
						<DropdownMenu>
							<DropdownMenuTrigger asChild>
								<Button variant="ghost" size="icon-xs" aria-label={t("common.actionsFor", { name })}>
									<MoreHorizontal />
								</Button>
							</DropdownMenuTrigger>
							<DropdownMenuContent align="end" className="min-w-44">
								{menuMethods.map((method) => (
									<DropdownMenuItem key={method.type} onSelect={() => void login(provider.id, method.type)}>
										{methodLabel(provider, method)}
									</DropdownMenuItem>
								))}
								{provider.stored && (
									<DropdownMenuItem
										onSelect={async () => {
											setBusy(true);
											setDetailsOpen(false);
											await logout(provider.id);
											setBusy(false);
										}}
									>
										{provider.origin === "plugin"
											? t("settings.accounts.disconnect")
											: provider.stored === "oauth"
												? t("common.signOut")
												: t("settings.accounts.removeKey")}
									</DropdownMenuItem>
								)}
								{(menuMethods.length > 0 || provider.stored) && (canRename || extra) && <DropdownMenuSeparator />}
								{canRename && (
									<DropdownMenuItem onSelect={() => actions.renameAccount(provider)}>
										{t("settings.accounts.multi.rename")}
									</DropdownMenuItem>
								)}
								{extra && multiAccount && (
									<DropdownMenuItem variant="destructive" onSelect={() => actions.removeAccount(provider)}>
										{t("settings.accounts.multi.remove")}
									</DropdownMenuItem>
								)}
							</DropdownMenuContent>
						</DropdownMenu>
					)}
				</div>
			</div>
			{showAccountPanel && !showFlow && <AccountDetailsPanel providerId={provider.id} />}
			{showFlow && <FlowPanel flow={flow} />}
		</div>
	);
}

function statusText(provider: ProviderInfo): string {
	if (!provider.auth.configured)
		return provider.origin === "custom" ? t("settings.accounts.noKeyCustom") : t("settings.accounts.notConnected");
	if (provider.stored === "oauth") return t("settings.accounts.signedIn");
	if (provider.stored === "api_key")
		return provider.origin === "plugin" ? t("settings.accounts.connected") : t("settings.accounts.keySaved");
	if (provider.config?.apiKey) return t("settings.accounts.keyInModelsJson");
	return provider.auth.label
		? t("settings.accounts.from", { name: provider.auth.label })
		: t("settings.accounts.environment");
}

function RemoveDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const custom = provider?.origin === "custom";
	return (
		<Dialog
			open={provider !== undefined}
			onOpenChange={(open) => {
				if (!open) {
					setError(undefined);
					onClose();
				}
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>
					{custom
						? t("settings.accounts.confirmDelete", { name: provider?.name ?? "" })
						: t("settings.accounts.confirmReset", { name: provider?.name ?? "" })}
				</DialogTitle>
				<DialogDescription>
					{custom ? t("settings.accounts.confirmDeleteBody") : t("settings.accounts.confirmResetBody")}
				</DialogDescription>
				{error && <p className="text-xs whitespace-pre-wrap text-destructive">{error}</p>}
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
							try {
								await getClient().request("providers.remove", { id: provider.id });
								onClose();
							} catch (e) {
								setError(e instanceof Error ? e.message : String(e));
							} finally {
								setBusy(false);
							}
						}}
					>
						{busy && <Loader2 className="animate-spin" />}
						{custom ? t("settings.accounts.deleteProvider") : t("settings.accounts.resetEndpoint")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/** Name the new account and pick how it signs in; the sign-in then shows under the provider. */
function AddAccountDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const addAccount = useSettings((s) => s.addAccount);
	const [label, setLabel] = useState("");
	const [method, setMethod] = useState<AuthType>();
	const [busy, setBusy] = useState(false);
	const methods = provider?.methods ?? [];
	const chosen = method ?? (methods.length === 1 ? methods[0]?.type : undefined);
	const close = () => {
		setLabel("");
		setMethod(undefined);
		onClose();
	};
	const submit = async () => {
		if (!provider || !chosen) return;
		setBusy(true);
		await addAccount(provider.id, chosen, label.trim() || undefined);
		setBusy(false);
		close();
	};
	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && close()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>{t("settings.accounts.multi.addTitle", { name: provider?.name ?? "" })}</DialogTitle>
				<DialogDescription>{t("settings.accounts.multi.addBody")}</DialogDescription>
				<form
					className="space-y-4"
					onSubmit={(e) => {
						e.preventDefault();
						void submit();
					}}
				>
					<div className="space-y-1.5">
						<label htmlFor="account-label" className="text-sm font-medium">
							{t("settings.accounts.multi.label")}
						</label>
						<Input
							id="account-label"
							value={label}
							onChange={(e) => setLabel(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
							}}
							placeholder={t("settings.accounts.multi.labelPlaceholder")}
							className="h-8"
							autoFocus
						/>
					</div>
					{methods.length > 1 && (
						<div className="space-y-1.5">
							<p className="text-sm font-medium">{t("settings.accounts.multi.method")}</p>
							<div className="space-y-1">
								{methods.map((m) => (
									<button
										key={m.type}
										type="button"
										onClick={() => setMethod(m.type)}
										className={cn(
											"flex w-full items-center gap-2 rounded-md border px-3 py-2 text-left text-sm hover:bg-muted",
											chosen === m.type && "border-primary bg-muted",
										)}
									>
										<span className="flex-1">
											{m.type === "api_key"
												? t("settings.accounts.addKey")
												: (m.label ?? t("settings.accounts.signInWith", { name: m.name }))}
										</span>
										{chosen === m.type && <Check className="size-4" />}
									</button>
								))}
							</div>
						</div>
					)}
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={close}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" disabled={!chosen || busy}>
							{busy && <Loader2 className="animate-spin" />}
							{t("settings.accounts.continue")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function RenameAccountDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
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
					onSubmit={async (e) => {
						e.preventDefault();
						if (!provider) return;
						setBusy(true);
						await renameAccount(provider.id, value.trim());
						setBusy(false);
						close();
					}}
				>
					<Input
						value={value}
						onChange={(e) => setLabel(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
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

function RemoveAccountDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const removeAccount = useSettings((s) => s.removeAccount);
	const [busy, setBusy] = useState(false);
	const name = provider?.accountLabel || t("settings.accounts.multi.unnamed");
	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>{t("settings.accounts.multi.removeTitle", { name })}</DialogTitle>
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
							const removed = await removeAccount(provider.id);
							setBusy(false);
							if (removed) onClose();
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

function usePoolSupport() {
	return useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("providers.accountPool"),
	);
}

const accountName = (p: ProviderInfo, base: ProviderInfo) =>
	p.accountLabel || (p.id === base.id ? t("settings.accounts.multi.default") : t("settings.accounts.multi.unnamed"));

/** A provider's account pool (decisions D31): new sessions on it pick one of its accounts. */
function PoolDialog({
	tree,
	open,
	onOpenChange,
}: {
	tree: ProviderTree;
	open: boolean;
	onOpenChange(open: boolean): void;
}) {
	const { t } = useTranslation();
	const setPool = useSettings((s) => s.setPool);
	const { base } = tree;
	const quotaAvailable = base.origin === "plugin" && Boolean(base.accountFeatures?.usage);
	const pool: AccountPool = base.pool ?? { enabled: false, strategy: quotaAvailable ? "quota" : "rotate", exclude: [] };
	const members = [base, ...tree.accounts];
	const included = members.filter((p) => !pool.exclude.includes(p.id) && p.auth.configured);
	const update = (patch: Partial<AccountPool>) => void setPool(base.id, { ...pool, ...patch });
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle>{t("settings.accounts.pool.dialogTitle", { name: base.name })}</DialogTitle>
				<DialogDescription>{t("settings.accounts.pool.description")}</DialogDescription>
				<div className="divide-y rounded-lg border px-4">
					<Row label={t("settings.accounts.pool.enable")}>
						<Switch
							checked={pool.enabled}
							onCheckedChange={(enabled) => update({ enabled })}
							aria-label={t("settings.accounts.pool.enable")}
						/>
					</Row>
					{pool.enabled && (
						<Row
							label={t("settings.accounts.pool.strategy")}
							description={
								pool.strategy === "quota" && quotaAvailable
									? t("settings.accounts.pool.quotaHint")
									: t("settings.accounts.pool.rotateHint")
							}
						>
							<Select
								value={pool.strategy}
								onValueChange={(strategy) => update({ strategy: strategy as AccountPool["strategy"] })}
							>
								<SelectTrigger size="sm" className="w-40" aria-label={t("settings.accounts.pool.strategy")}>
									<SelectValue />
								</SelectTrigger>
								<SelectContent position="popper" align="end">
									<SelectItem value="quota" disabled={!quotaAvailable}>
										{t("settings.accounts.pool.quota")}
									</SelectItem>
									<SelectItem value="rotate">{t("settings.accounts.pool.rotate")}</SelectItem>
								</SelectContent>
							</Select>
						</Row>
					)}
					{pool.enabled && (
						<div className="space-y-1 py-3">
							<div className="mb-1.5 text-sm">{t("settings.accounts.pool.members")}</div>
							{members.map((p) => {
								const checked = !pool.exclude.includes(p.id);
								return (
									<label key={p.id} className="flex cursor-pointer items-center gap-2 py-0.5 text-sm">
										<input
											type="checkbox"
											className="size-3.5 accent-primary"
											checked={checked}
											disabled={!p.auth.configured}
											onChange={(e) =>
												update({
													exclude: e.target.checked
														? pool.exclude.filter((id) => id !== p.id)
														: [...pool.exclude, p.id],
												})
											}
										/>
										<span className={cn("truncate", !p.auth.configured && "text-muted-foreground")}>
											{accountName(p, base)}
										</span>
										{!p.auth.configured && (
											<span className="text-xs text-muted-foreground">{t("settings.accounts.pool.signedOut")}</span>
										)}
									</label>
								);
							})}
							{included.length < 2 && (
								<p className="pt-1 text-xs text-amber-600 dark:text-amber-500">{t("settings.accounts.pool.tooFew")}</p>
							)}
						</div>
					)}
				</div>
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
														"h-full rounded-full transition-all",
														w.used !== null && w.used >= 95
															? "bg-destructive"
															: w.used !== null && w.used >= 80
																? "bg-amber-500"
																: "bg-primary",
													)}
													style={{ width: `${pct}%` }}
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
