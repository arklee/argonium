import type {
	GlobalPackageInfo,
	MethodParams,
	PackageManagerInfo,
	PackageOperation,
	PackagesStatus,
} from "@argonium/shared";
import { Check, Copy, ExternalLink, Loader2, MoreHorizontal, RefreshCw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { DownloadProgress } from "@/components/settings/parts";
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
import { copyClipboardText } from "@/lib/clipboard";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";

type Action = MethodParams<"packages.change">["action"];

export interface Packages {
	/** The backend declares "packages.manage". Without it, only extension switches are shown. */
	supported: boolean;
	status?: PackagesStatus;
	error?: string;
	loadError?: string;
	changeError?: { source: string; message: string };
	submitting?: string;
	busy: boolean;
	change(action: Action, source: string): Promise<boolean>;
	refresh(): void;
}

/** Every path and command belongs to the currently connected backend, including SSH and WSL. */
export function usePackages(): Packages {
	const connection = useApp((s) => s.connection);
	const [status, setStatus] = useState<PackagesStatus>();
	const [loadError, setLoadError] = useState<string>();
	const [changeError, setChangeError] = useState<Packages["changeError"]>();
	const [submitting, setSubmitting] = useState<string>();
	const [revision, setRevision] = useState(0);
	const generation = useRef(0);
	const retry = useRef<MethodParams<"packages.change"> | undefined>(undefined);
	const supported = connection?.status === "connected" && getClient().hasCapability("packages.manage");

	// biome-ignore lint/correctness/useExhaustiveDependencies: Re-read on explicit refresh and environment reconnect.
	useEffect(() => {
		const current = ++generation.current;
		setStatus(undefined);
		setLoadError(undefined);
		setChangeError(undefined);
		setSubmitting(undefined);
		if (!supported) return;
		const client = getClient();
		let sequence = 0;
		const refresh = async () => {
			const request = ++sequence;
			try {
				const next = await client.request("packages.list", {});
				if (current !== generation.current || request !== sequence) return;
				setStatus(next);
				setLoadError(undefined);
			} catch (error) {
				if (current === generation.current && request === sequence) setLoadError(String(error));
			}
		};
		void refresh();
		// The backend announces every progress step and the end of an operation.
		const unsubscribe = client.onGlobalEvent((event) => {
			if (event.type === "packages_changed") void refresh();
		});
		return () => {
			generation.current++;
			unsubscribe();
		};
	}, [connection, supported, revision]);

	const change = async (action: Action, source: string) => {
		const client = getClient();
		const current = generation.current;
		// Keep the ID on ambiguous transport errors so a retry cannot run the same mutation twice.
		setSubmitting(source);
		setChangeError(undefined);
		try {
			const previous = retry.current;
			const params =
				previous?.action === action && previous.source === source
					? previous
					: { requestId: crypto.randomUUID(), action, source };
			retry.current = params;
			const operation = await client.request("packages.change", params);
			if (current !== generation.current) return false;
			retry.current = undefined;
			// A progress event can arrive before the acknowledgement.
			setStatus((previous) =>
				previous && previous.operation?.id !== operation.id ? { ...previous, operation } : previous,
			);
			return true;
		} catch (error) {
			if (current === generation.current) {
				setChangeError({ source, message: String(error) });
				// A definitive backend rejection is safe to retry as a new operation.
				const code = typeof error === "object" && error && "code" in error ? String(error.code) : "";
				if (!["disconnected", "timeout"].includes(code)) retry.current = undefined;
			}
			return false;
		} finally {
			if (current === generation.current) setSubmitting(undefined);
		}
	};

	return {
		supported,
		status,
		error: changeError?.message ?? loadError,
		loadError,
		changeError,
		submitting,
		busy: submitting !== undefined || status?.operation?.state === "running",
		change,
		refresh: () => setRevision((r) => r + 1),
	};
}

/** npm package name of an `npm:` source (version suffix dropped), otherwise undefined. */
export function npmPackageName(source: string): string | undefined {
	if (!source.startsWith("npm:")) return undefined;
	const spec = source.slice(4);
	const at = spec.indexOf("@", spec.startsWith("@") ? 1 : 0);
	return at > 0 ? spec.slice(0, at) : spec;
}

/** Display name of a package source: the npm name, or the repository / directory. */
export function packageTitle(source: string): string {
	const npm = npmPackageName(source);
	if (npm) return npm;
	return source.replace(/^git:/, "").replace(/\.git$/, "");
}

/** Install a package by exact source (npm spec, Git URL or backend path), plus what the backend installs with. */
export function InstallFromSourceDialog({
	packages,
	open,
	onOpenChange,
}: {
	packages: Packages;
	open: boolean;
	onOpenChange(open: boolean): void;
}) {
	const { t } = useTranslation();
	const [source, setSource] = useState("");
	const { status, busy } = packages;
	const value = source.trim();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-lg">
				<DialogTitle>{t("settings.packages.fromSourceTitle")}</DialogTitle>
				<DialogDescription>{t("settings.packages.fromSourceDescription")}</DialogDescription>
				<form
					className="space-y-3"
					onSubmit={(event) => {
						event.preventDefault();
						if (!busy && status && value)
							void packages.change("install", value).then((ok) => {
								if (!ok) return;
								setSource("");
								onOpenChange(false);
							});
					}}
				>
					<Input
						value={source}
						autoFocus
						disabled={busy}
						className="font-mono text-xs"
						spellCheck={false}
						aria-label={t("settings.packages.source")}
						placeholder={t("settings.packages.placeholder")}
						onChange={(event) => setSource(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === "Enter" && event.nativeEvent.isComposing) event.preventDefault();
						}}
					/>
					<ul className="space-y-0.5 text-xs text-muted-foreground">
						<li>
							<code className="text-foreground/80">npm:name[@version]</code> — {t("settings.packages.exampleNpm")}
						</li>
						<li>
							<code className="text-foreground/80">git:github.com/user/repo[@ref]</code> —{" "}
							{t("settings.packages.exampleGit")}
						</li>
						<li>
							<code className="text-foreground/80">/path/on/backend</code> — {t("settings.packages.exampleLocal")}
						</li>
					</ul>
					<p className="text-xs text-muted-foreground">
						{t("settings.packages.requirements")}
						{status && (
							<>
								{" "}
								{[
									managerLabel(status.packageManager, t),
									...status.tools.map((tool) =>
										t(`settings.packages.${tool.available ? "toolReady" : "toolMissing"}`, { name: tool.name }),
									),
								].join(" · ")}
							</>
						)}
					</p>
					{packages.error && (
						<p role="alert" className="text-sm text-destructive">
							{packages.error}
						</p>
					)}
					<DialogFooter>
						<Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" disabled={busy || !status || !value}>
							{t("settings.packages.install")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** What installs npm packages on the backend, e.g. "npm" or "Bun 1.4.2 (managed by Argon)". */
function managerLabel(manager: PackageManagerInfo, t: (key: string, options?: object) => string): string {
	const name = manager.version ? `${manager.command ?? ""} ${manager.version}`.trim() : (manager.command ?? "");
	return t(`settings.packages.manager.${manager.kind}`, { name, version: manager.version ?? "" });
}

export function PackageNotice({ packages }: { packages: Packages }) {
	const { t } = useTranslation();
	if (!packages.supported) return <p className="text-xs text-muted-foreground">{t("settings.gallery.unavailable")}</p>;
	if (packages.loadError)
		return (
			<div role="alert" className="flex items-center gap-2 text-xs text-destructive">
				<span className="min-w-0 flex-1 break-words">
					{t("settings.gallery.statusError", { error: packages.loadError })}
				</span>
				<Button variant="outline" size="xs" disabled={!!packages.submitting} onClick={packages.refresh}>
					{t("settings.gallery.retry")}
				</Button>
			</div>
		);
	if (!packages.status)
		return (
			<p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
				<Loader2 className="size-3.5 animate-spin" />
				{t("settings.gallery.checking")}
			</p>
		);
	return null;
}

export function OperationCard({ operation }: { operation: PackageOperation }) {
	const { t } = useTranslation();
	return (
		<div
			role="status"
			className={cn(
				"space-y-1 rounded-lg border p-3 text-xs",
				operation.state === "failed" ? "border-destructive/40 bg-destructive/5" : "bg-muted/40",
			)}
		>
			<div className="flex items-center gap-1.5">
				{operation.state === "running" && <Loader2 className="size-3.5 shrink-0 animate-spin" />}
				{operation.state === "succeeded" && !operation.reloadError && (
					<Check className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-500" />
				)}
				<span className={operation.state === "failed" ? "text-destructive" : undefined}>
					{operation.state === "running" && operation.phase === "prepare"
						? t("settings.packages.preparingBun")
						: operation.state === "running" && operation.phase === "reload"
							? t("settings.packages.reloading")
							: t(`settings.packages.${operation.action}_${operation.state}`)}
				</span>
				<span className="min-w-0 truncate font-mono text-muted-foreground" title={operation.source}>
					{operation.source}
				</span>
			</div>
			{operation.state === "running" && operation.phase === "prepare" && (
				<DownloadProgress received={operation.download?.received} total={operation.download?.total} />
			)}
			{operation.error && <p className="whitespace-pre-wrap break-words text-destructive">{operation.error}</p>}
			{operation.reloadError && (
				<p className="whitespace-pre-wrap break-words text-destructive">
					{t("settings.packages.reloadFailed")} {operation.reloadError}
				</p>
			)}
			{!!operation.messages.length && (
				<details>
					<summary className="cursor-pointer text-muted-foreground">{t("settings.packages.details")}</summary>
					<pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-words">
						{operation.messages.join("\n")}
					</pre>
				</details>
			)}
		</div>
	);
}

/** What the package brings besides its extensions, e.g. "2 skills · 1 theme". */
function otherContents(item: GlobalPackageInfo, t: (key: string, options?: object) => string): string | undefined {
	const c = item.contents;
	if (!c) return undefined;
	const parts = (["skills", "prompts", "themes"] as const)
		.filter((key) => c[key] > 0)
		.map((key) => t(`settings.packages.contents.${key}`, { count: c[key] }));
	return parts.length ? parts.join(" · ") : undefined;
}

/** One installed package: update / uninstall it as a whole, switch its extensions one by one. */
export function PackageGroup({
	item,
	packages,
	disabled,
	children,
}: {
	item: GlobalPackageInfo;
	packages: Packages;
	disabled: boolean;
	children: ReactNode;
}) {
	const { t } = useTranslation();
	const [confirming, setConfirming] = useState(false);
	const others = otherContents(item, t);
	const empty = !children || (Array.isArray(children) && children.length === 0);
	return (
		<section className="mb-3 rounded-lg border px-4 last:mb-0">
			<div className="flex items-center gap-3 py-3">
				<div className="min-w-0 flex-1">
					<div className="flex items-center gap-2">
						<span className="truncate text-sm font-medium" title={item.source}>
							{packageTitle(item.source)}
						</span>
						<span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground uppercase">
							{t(`settings.packages.kind.${item.kind}`)}
						</span>
						{!item.installed && (
							<span className="shrink-0 rounded bg-destructive/10 px-1.5 py-0.5 text-[10px] text-destructive">
								{t("settings.packages.notInstalled")}
							</span>
						)}
					</div>
					{(others || item.kind === "local") && (
						<div className="truncate text-xs text-muted-foreground" title={item.path}>
							{item.kind === "local" ? item.path : t("settings.packages.alsoProvides", { list: others ?? "" })}
						</div>
					)}
				</div>
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<Button
							variant="ghost"
							size="icon-sm"
							disabled={disabled}
							aria-label={t("common.actionsFor", { name: packageTitle(item.source) })}
						>
							<MoreHorizontal />
						</Button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align="end" className="min-w-40">
						{item.kind !== "local" && (
							<DropdownMenuItem onSelect={() => void packages.change("update", item.source)}>
								<RefreshCw />
								{t("settings.packages.update")}
							</DropdownMenuItem>
						)}
						{npmPackageName(item.source) && (
							<DropdownMenuItem asChild>
								<a
									href={`https://www.npmjs.com/package/${npmPackageName(item.source)}`}
									target="_blank"
									rel="noopener noreferrer"
								>
									<ExternalLink />
									{t("settings.packages.openNpm")}
								</a>
							</DropdownMenuItem>
						)}
						{item.path && (
							<DropdownMenuItem onSelect={() => void copyClipboardText(item.path ?? "")}>
								<Copy />
								{t("settings.packages.copyPath")}
							</DropdownMenuItem>
						)}
						<DropdownMenuSeparator />
						<DropdownMenuItem variant="destructive" onSelect={() => setConfirming(true)}>
							<Trash2 />
							{t(item.kind === "local" ? "settings.packages.detach" : "settings.packages.uninstall")}
						</DropdownMenuItem>
					</DropdownMenuContent>
				</DropdownMenu>
			</div>
			{confirming && (
				<div role="alert" className="mb-3 space-y-2 rounded-md bg-muted/60 p-3">
					<p className="text-sm">
						{t(item.kind === "local" ? "settings.packages.confirmDetach" : "settings.packages.confirmUninstall", {
							source: item.source,
						})}
					</p>
					<p className="text-xs text-muted-foreground">
						{t(
							item.kind === "local" ? "settings.packages.detachDescription" : "settings.packages.uninstallDescription",
						)}
					</p>
					<div className="flex gap-2">
						<Button
							variant="destructive"
							size="sm"
							disabled={disabled}
							onClick={() => void packages.change("uninstall", item.source).then((ok) => ok && setConfirming(false))}
						>
							{t(item.kind === "local" ? "settings.packages.detach" : "settings.packages.uninstall")}
						</Button>
						<Button variant="ghost" size="sm" disabled={disabled} onClick={() => setConfirming(false)}>
							{t("settings.extensions.cancel")}
						</Button>
					</div>
				</div>
			)}
			{!empty && <div className="divide-y border-t">{children}</div>}
		</section>
	);
}
