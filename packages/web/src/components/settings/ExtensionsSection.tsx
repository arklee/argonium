import type { ExtensionInfo, ExtensionsStatus } from "@argonium/shared";
import { Compass, Plus, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { PackageGallery } from "@/components/settings/PackageGallery";
import {
	InstallFromSourceDialog,
	OperationCard,
	PackageGroup,
	PackageNotice,
	usePackages,
} from "@/components/settings/PackagesSection";
import { Group, Loading, Row, Segmented } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useExtensionUiTrusted, useSetExtensionUiTrusted } from "@/slots/trust";
import { getClient, useApp } from "@/stores/app";

type Tab = "installed" | "discover" | "builtin";

export function ExtensionsSection() {
	const { t } = useTranslation();
	const descriptions: Record<string, string> = t("settings.extensions.builtinDescriptions", { returnObjects: true });
	const connection = useApp((s) => s.connection);
	const [tab, setTab] = useState<Tab>("installed");
	const [sourceOpen, setSourceOpen] = useState(false);
	const [status, setStatus] = useState<ExtensionsStatus>();
	const [error, setError] = useState<string>();
	const [changing, setChanging] = useState(false);
	const [revision, setRevision] = useState(0);
	const packages = usePackages();
	const yieldedBuiltins = useApp((s) =>
		s.activeSessionId ? s.sessionStates[s.activeSessionId]?.yieldedBuiltins : undefined,
	);
	const busy = changing || packages.busy;
	const gallery = connection?.status === "connected" && getClient().hasCapability("packages.search");

	// biome-ignore lint/correctness/useExhaustiveDependencies: Explicit refreshes must restart the request and cancel stale responses.
	useEffect(() => {
		if (connection?.status !== "connected") return;
		const client = getClient();
		let active = true;
		let sequence = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const refresh = async () => {
			const request = ++sequence;
			clearTimeout(timer);
			try {
				// Older backends ignore includeHidden; extensions they hid then simply stay out of the list.
				const next = await client.request("extensions.list", { includeHidden: true });
				if (!active || request !== sequence) return;
				setStatus(next);
				setError(undefined);
				if (next.pendingSessions.length) timer = setTimeout(() => void refresh(), 2000);
			} catch (error) {
				if (active && request === sequence) setError(String(error));
			}
		};
		void refresh();
		const unsubscribe = client.onGlobalEvent((event) => {
			if (event.type === "extensions_changed") void refresh();
		});
		return () => {
			active = false;
			clearTimeout(timer);
			unsubscribe();
		};
	}, [connection, revision]);

	// A finished install / uninstall changes which extensions exist.
	const operationDone = packages.status?.operation && packages.status.operation.state !== "running";
	const operationId = packages.status?.operation?.id;
	// biome-ignore lint/correctness/useExhaustiveDependencies: Re-read once per finished operation.
	useEffect(() => {
		if (operationDone) setRevision((r) => r + 1);
	}, [operationDone, operationId]);

	const change = async (action: () => Promise<unknown>) => {
		setChanging(true);
		try {
			await action();
		} catch (error) {
			toast.error(String(error));
		} finally {
			setChanging(false);
			setRevision((r) => r + 1);
		}
	};

	/** Inside a package (`root`: where it is installed), show the file relative to it. */
	const row = (item: ExtensionInfo, root?: string) => (
		<div key={item.id} className="py-3">
			<div className="flex items-center gap-3">
				<div className="min-w-0 flex-1">
					<div className="text-sm">{item.name}</div>
					{item.builtin && Object.hasOwn(descriptions, item.name) && (
						<div className="mt-0.5 text-xs text-muted-foreground">{descriptions[item.name]}</div>
					)}
					{item.builtin && item.enabled && yieldedBuiltins?.includes(item.id) && (
						<div className="mt-0.5 text-xs text-muted-foreground">{t("settings.extensions.yielded")}</div>
					)}
					{!item.builtin && (
						<div className="truncate font-mono text-xs text-muted-foreground" title={item.path}>
							{relativeTo(item.path, root)}
						</div>
					)}
				</div>
				<Switch
					checked={item.enabled}
					disabled={busy}
					aria-label={t("settings.extensions.enable", { name: item.name })}
					onCheckedChange={(enabled) =>
						void change(() => getClient().request("extensions.setEnabled", { id: item.id, enabled }))
					}
				/>
			</div>
		</div>
	);

	const items = status?.items ?? [];
	const builtins = items.filter((i) => i.builtin);
	const packageItems = packages.status?.items ?? [];
	const packageSources = new Set(packageItems.map((p) => p.source));
	const users = items.filter((i) => !i.builtin);
	const standalone = users.filter((i) => !i.package || !packageSources.has(i.package));
	const installedCount = packageItems.length + standalone.length;

	return (
		<div>
			<Segmented<Tab>
				ariaLabel={t("settings.extensions.title")}
				value={tab}
				onChange={setTab}
				options={[
					{
						value: "installed",
						label: status
							? t("settings.extensions.tabInstalledCount", { count: installedCount })
							: t("settings.extensions.tabInstalled"),
					},
					...(gallery ? [{ value: "discover" as const, label: t("settings.extensions.tabDiscover") }] : []),
					{ value: "builtin", label: t("settings.extensions.tabBuiltin") },
				]}
			/>
			{(tab === "discover" || packages.supported) && (
				<div className="mb-4 space-y-2 empty:hidden">
					<PackageNotice packages={packages} />
					{packages.changeError && (
						<p role="alert" className="break-words text-sm text-destructive">
							{packages.changeError.source}: {packages.changeError.message}
						</p>
					)}
				</div>
			)}
			{packages.status?.operation && !packages.changeError && !packages.submitting && (
				<div className="mb-4">
					<OperationCard operation={packages.status.operation} />
				</div>
			)}
			{error && (
				<p role="alert" className="mb-4 text-sm text-destructive">
					{error}
				</p>
			)}
			{!!status?.pendingSessions.length && (
				<div role="status" className="mb-4 flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-xs">
					<span className="min-w-0 flex-1 text-muted-foreground">
						{t("settings.extensions.pending", { count: status.pendingSessions.length })}
					</span>
					<Button
						variant="outline"
						size="xs"
						disabled={busy}
						onClick={() => void change(() => getClient().request("extensions.reload", {}))}
					>
						<RefreshCw />
						{t("settings.extensions.reload")}
					</Button>
				</div>
			)}
			{tab === "discover" && gallery && <PackageGallery packages={packages} />}
			{tab !== "discover" && !status && !error && <Loading />}
			{status && tab === "builtin" && (
				<>
					<Group>{builtins.map((i) => row(i))}</Group>
					<p className="text-xs text-muted-foreground">{t("settings.extensions.protected")}</p>
				</>
			)}
			{status && tab === "installed" && (
				<>
					<div className="mb-3 flex items-center gap-2">
						<p className="min-w-0 flex-1 text-xs text-muted-foreground">{t("settings.extensions.scope")}</p>
						{packages.supported && (
							<Button variant="outline" size="sm" disabled={busy} onClick={() => setSourceOpen(true)}>
								<Plus />
								{t("settings.extensions.fromSource")}
							</Button>
						)}
						<Button
							variant="ghost"
							size="icon-sm"
							disabled={busy}
							title={t("settings.extensions.reload")}
							aria-label={t("settings.extensions.reload")}
							onClick={() => {
								packages.refresh();
								void change(() => getClient().request("extensions.reload", {}));
							}}
						>
							<RefreshCw className={changing ? "animate-spin" : undefined} />
						</Button>
					</div>
					{status.warnings.map((warning) => (
						<p key={warning} className="mb-2 text-xs text-destructive">
							{warning}
						</p>
					))}
					{installedCount === 0 ? (
						<div className="flex flex-col items-center gap-3 rounded-lg border border-dashed py-10 text-center">
							<p className="text-sm text-muted-foreground">{t("settings.extensions.empty")}</p>
							{gallery && (
								<Button size="sm" onClick={() => setTab("discover")}>
									<Compass />
									{t("settings.extensions.browse")}
								</Button>
							)}
						</div>
					) : (
						<>
							{packageItems.map((item) => (
								<PackageGroup key={item.source} item={item} packages={packages} disabled={busy}>
									{users.filter((i) => i.package === item.source).map((i) => row(i, item.path))}
								</PackageGroup>
							))}
							{standalone.length > 0 && (
								<div className="mt-6">
									<Group title={t("settings.extensions.standalone")}>{standalone.map((i) => row(i))}</Group>
									<p className="-mt-4 mb-6 text-xs text-muted-foreground">
										{t("settings.extensions.standaloneDescription")}
									</p>
								</div>
							)}
						</>
					)}
					<div className="mt-6">
						<ExtensionUiTrust />
					</div>
					{packages.supported && (
						<InstallFromSourceDialog packages={packages} open={sourceOpen} onOpenChange={setSourceOpen} />
					)}
				</>
			)}
		</div>
	);
}

/** An extension's path inside its package, when the backend reports where the package lives. */
function relativeTo(path: string, root: string | undefined): string {
	if (root && path.startsWith(root)) return path.slice(root.length).replace(/^[\\/]/, "") || path;
	return path;
}

/** Whether extension UI runs in the app for this connection (decisions D28 S6). */
function ExtensionUiTrust() {
	const { t } = useTranslation();
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("ui.extensions.client"),
	);
	const trusted = useExtensionUiTrusted();
	const setTrusted = useSetExtensionUiTrusted();
	if (!supported) return null;
	return (
		<Group>
			<Row label={t("settings.extensions.uiTrust")} description={t("settings.extensions.uiTrustDescription")}>
				<Switch checked={trusted} onCheckedChange={setTrusted} aria-label={t("settings.extensions.uiTrust")} />
			</Row>
		</Group>
	);
}
