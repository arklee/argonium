/**
 * Everything the window shows about the active SSH / WSL runtime comes from one place: the
 * `DesktopRemoteStatus` main diagnoses (docs/remote-lifecycle.md, decisions D52). Blocking problems
 * render as `RemoteStatusCard` in the middle of the window; the top banner and the environment menu
 * use the same remedies through `useDesktop().fix`. Nothing here decides what is wrong.
 */
import type {
	DesktopFixConsent,
	DesktopFixStep,
	DesktopReleaseSource,
	DesktopRemedy,
	DesktopRemoteStatus,
	DesktopRuntimeInfo,
} from "@argonium/shared";
import {
	Check,
	ChevronRight,
	Circle,
	Copy,
	Download,
	FileText,
	Laptop,
	LoaderCircle,
	RefreshCw,
	RotateCw,
	ShieldAlert,
	Wrench,
	X,
} from "lucide-react";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { IdentityChange } from "@/components/ConnectionFailed";
import { EnvironmentSwitcher } from "@/components/EnvironmentSwitcher";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { t as translate } from "@/i18n";
import { copyClipboardText } from "@/lib/clipboard";
import { formatBytes } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useActiveConnection, useDesktop } from "@/stores/desktop";

/** Same rule as main's `remedyInstalls`: the steps a remedy will go through, for the progress list. */
function remedyInstalls(remedy: DesktopRemedy, runtime: DesktopRuntimeInfo | undefined): boolean {
	if (remedy === "install" || remedy === "repair") return true;
	if (remedy !== "update_restart" && remedy !== "force_restart") return false;
	return !!runtime?.available && runtime.installedVersion !== runtime.available.version;
}

export function plannedSteps(
	remedy: DesktopRemedy,
	runtime: DesktopRuntimeInfo | undefined,
	download: boolean,
): DesktopFixStep[] {
	const install: DesktopFixStep[] = [...(download ? ["downloading" as const] : []), "uploading", "installing"];
	const installs = remedyInstalls(remedy, runtime);
	switch (remedy) {
		case "install":
			return ["probing", ...install, "starting", "connecting"];
		case "update_restart":
			return ["probing", ...(installs ? install : []), "stopping", "starting", "connecting"];
		case "restart":
			return ["probing", "stopping", "starting", "connecting"];
		case "force_restart":
			return ["probing", ...(installs ? install : []), "force_stopping", "starting", "connecting"];
		case "repair":
			return ["probing", "force_stopping", ...install, "starting", "connecting"];
		default:
			return [];
	}
}

/** Which consents a remedy needs; the button that runs it is the user's one confirmation. */
export function consentFor(
	remedy: DesktopRemedy,
	status: DesktopRemoteStatus | undefined,
	runtime?: DesktopRuntimeInfo,
): DesktopFixConsent {
	const needsDownload =
		status?.remedy === remedy || !status?.remedy
			? !!status?.download
			: remedyInstalls(remedy, runtime) && !!runtime?.available;
	return {
		...(needsDownload ? { download: true } : {}),
		...(remedy === "update_restart" || remedy === "restart" || remedy === "force_restart" || remedy === "repair"
			? { interrupt: true }
			: {}),
		...(remedy === "force_restart" || remedy === "repair" ? { force: true } : {}),
	};
}

export function remedyLabel(remedy: DesktopRemedy, status?: DesktopRemoteStatus): string {
	if (remedy === "install" && status?.download) return translate("remote.action.downloadInstall");
	return translate(`remote.action.${remedy}`);
}

function RemedyIcon({ remedy }: { remedy: DesktopRemedy }) {
	switch (remedy) {
		case "install":
		case "update_restart":
		case "update_app":
			return <Download />;
		case "repair":
			return <Wrench />;
		case "retry":
			return <RefreshCw />;
		default:
			return <RotateCw />;
	}
}

/** GitHub / CNB, shown wherever a remedy is about to download the runtime. */
export function DownloadSource({ disabled }: { disabled?: boolean }) {
	const { t } = useTranslation();
	const source = useDesktop((s) => s.update?.source);
	const setUpdatePreferences = useDesktop((s) => s.setUpdatePreferences);
	if (!source) return null;
	return (
		<Select
			value={source}
			disabled={disabled}
			onValueChange={(next) => void setUpdatePreferences({ source: next as DesktopReleaseSource })}
		>
			<SelectTrigger size="sm" className="w-40" aria-label={t("settings.general.updates.source")}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent position="popper">
				<SelectItem value="github">{t("settings.general.updates.sourceGithub")}</SelectItem>
				<SelectItem value="cnb">{t("settings.general.updates.sourceCnb")}</SelectItem>
			</SelectContent>
		</Select>
	);
}

/** The one sentence under the title: what is wrong and what the primary action will do. */
function explanation(status: DesktopRemoteStatus, runtime: DesktopRuntimeInfo | undefined, name: string): string {
	const version = runtime?.available?.version ?? "";
	const running = status.versions.running ?? status.versions.installed ?? "?";
	const size = status.download ? formatBytes(status.download.size) : "";
	switch (status.issue) {
		case "not_installed":
			return status.download
				? translate("remote.explain.notInstalledDownload", { name, version, size })
				: translate("remote.explain.notInstalled", { name, version });
		case "incompatible":
			return status.upgrade === "desktop"
				? translate("remote.explain.incompatibleDesktop", { name })
				: translate(status.download ? "remote.explain.incompatibleDownload" : "remote.explain.incompatible", {
						name,
						running,
						version,
						size,
					});
		case "stuck":
			return translate(
				status.failure === "stop_unconfirmed" ? "remote.explain.stopUnconfirmed" : "remote.explain.stuck",
				{
					name,
				},
			);
		case "broken":
			return translate("remote.explain.broken", { name, version: runtime?.installedVersion ?? version });
		case "unsupported":
			return translate("remote.explain.unsupported", { name });
		default:
			return "";
	}
}

function StepList({ steps, status }: { steps: DesktopFixStep[]; status: DesktopRemoteStatus }) {
	const { t } = useTranslation();
	const install = useDesktop((s) => s.install);
	const current = status.progress?.step ?? status.failed?.step;
	let index = current ? steps.indexOf(current) : -1;
	// A cached package reports "downloading" for an instant even when the list has no download step.
	if (index < 0 && current === "downloading") index = steps.indexOf("uploading");
	const failed = !status.progress && status.failed;
	return (
		<ol className="space-y-1.5 text-sm" aria-live="polite">
			{steps.map((step, i) => {
				const done = i < index;
				const active = i === index;
				const bytes =
					active && (step === "downloading" || step === "uploading") && install?.phase === step && install.total
						? `${formatBytes(install.done ?? 0)} / ${formatBytes(install.total)}`
						: undefined;
				return (
					<li key={step} className={cn("flex items-center gap-2", !done && !active && "text-muted-foreground")}>
						{done ? (
							<Check className="size-3.5 shrink-0 text-emerald-600" />
						) : active && failed ? (
							<X className="size-3.5 shrink-0 text-destructive" />
						) : active ? (
							<LoaderCircle className="size-3.5 shrink-0 animate-spin" />
						) : (
							<Circle className="size-3.5 shrink-0 opacity-40" />
						)}
						<span className="min-w-0 flex-1">{t(`remote.step.${step}`)}</span>
						{bytes && <span className="text-xs tabular-nums text-muted-foreground">{bytes}</span>}
					</li>
				);
			})}
		</ol>
	);
}

/** Read-only tail of the remote backend log. */
export function RemoteLogDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { t } = useTranslation();
	const remoteLog = useDesktop((s) => s.remoteLog);
	const [text, setText] = useState<string | undefined>();
	const [error, setError] = useState<string | undefined>();
	useEffect(() => {
		if (!open) return;
		let canceled = false;
		setText(undefined);
		setError(undefined);
		remoteLog().then(
			(value) => !canceled && setText(value),
			(reason: unknown) => !canceled && setError(reason instanceof Error ? reason.message : String(reason)),
		);
		return () => {
			canceled = true;
		};
	}, [open, remoteLog]);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-3xl">
				<DialogHeader>
					<DialogTitle>{t("remote.log.title")}</DialogTitle>
					<DialogDescription>{t("remote.log.description")}</DialogDescription>
				</DialogHeader>
				{error ? (
					<p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>
				) : text === undefined ? (
					<p className="flex items-center gap-2 text-sm text-muted-foreground">
						<LoaderCircle className="size-3.5 animate-spin" />
						{t("remote.log.loading")}
					</p>
				) : (
					<pre className="max-h-[60vh] overflow-auto rounded-md bg-muted p-3 font-mono text-xs whitespace-pre-wrap">
						{text.trim() || t("remote.log.empty")}
					</pre>
				)}
			</DialogContent>
		</Dialog>
	);
}

/**
 * Confirms a remedy started from a menu or the banner, where the card's explanation is not on screen.
 * Names running tasks when the window is connected and can count them; offers the download source.
 */
export function FixConfirmDialog({
	remedy,
	onOpenChange,
}: {
	remedy: DesktopRemedy | undefined;
	onOpenChange: (open: boolean) => void;
}) {
	const { t } = useTranslation();
	const status = useDesktop((s) => s.remote);
	const runtime = useDesktop((s) => s.runtime);
	const fix = useDesktop((s) => s.fix);
	const name = useActiveConnection()?.label ?? "";
	const runningCount = useApp((s) => s.sessions.filter((session) => session.running).length);
	const connected = useApp((s) => s.connection?.status === "connected");
	if (!remedy) return null;
	const consent = consentFor(remedy, status, runtime);
	const download = status?.download ?? (consent.download ? runtime?.available : undefined);
	const version = runtime?.available?.version ?? "";
	const lines = [
		t(`remote.confirm.${remedy as "restart"}`, { name, version }),
		consent.download && download
			? t("remote.confirm.download", { version: download.version, size: formatBytes(download.size) })
			: undefined,
		consent.interrupt
			? connected
				? runningCount > 0
					? t("remote.confirm.interruptsCount", { count: runningCount })
					: t("remote.confirm.interruptsNone")
				: t("remote.confirm.interruptsUnknown")
			: undefined,
	].filter(Boolean);
	const destructive = consent.force || (consent.interrupt && (!connected || runningCount > 0));
	return (
		<Dialog open onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("remote.confirm.title", { action: remedyLabel(remedy, status), name })}</DialogTitle>
					<DialogDescription className="space-y-2">
						{lines.map((line) => (
							<span key={line} className="block">
								{line}
							</span>
						))}
					</DialogDescription>
				</DialogHeader>
				{consent.download && <DownloadSource />}
				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant={destructive ? "destructive" : "default"}
						onClick={() => {
							onOpenChange(false);
							void fix(remedy, consent);
						}}
					>
						<RemedyIcon remedy={remedy} />
						{remedyLabel(remedy, status)}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function diagnosticsText(status: DesktopRemoteStatus | undefined, extra: Record<string, unknown>): string {
	return JSON.stringify({ ...extra, remote: status, at: new Date().toISOString() }, null, 2);
}

/** Should the window show the card instead of the workspace? */
export function useRemoteCardVisible(): boolean {
	const status = useDesktop((s) => s.remote);
	const connection = useApp((s) => s.connection);
	const active = useActiveConnection();
	if (!status || !active || active.id === "local" || connection?.status === "connected") return false;
	if (status.progress) return true;
	// A dropped network link keeps the workspace and a banner while it retries; everything else blocks.
	return status.blocking && (connection?.status === "failed" || status.issue !== "ssh");
}

function cardTitle(status: DesktopRemoteStatus, name: string): string {
	if (status.progress) return translate(`remote.progressTitle.${status.progress.remedy as "install"}`, { name });
	if (status.issue === "ssh") return translate("connection.failedTitle", { name });
	if (status.issue === "incompatible")
		return translate(status.upgrade === "desktop" ? "remote.title.incompatibleDesktop" : "remote.title.incompatible", {
			name,
		});
	return translate(`remote.title.${status.issue as "stuck"}`, { name });
}

/** The center of the window while the active remote cannot be used, or is being fixed. */
export function RemoteStatusCard() {
	const { t } = useTranslation();
	const status = useDesktop((s) => s.remote);
	const runtime = useDesktop((s) => s.runtime);
	const link = useDesktop((s) => s.link);
	const fix = useDesktop((s) => s.fix);
	const switchTo = useDesktop((s) => s.switchTo);
	const switching = useDesktop((s) => s.switching);
	const connection = useApp((s) => s.connection);
	const active = useActiveConnection();
	const [plan, setPlan] = useState<{ remedy: DesktopRemedy; steps: DesktopFixStep[] } | undefined>();
	const [advanced, setAdvanced] = useState<DesktopRemedy | undefined>();
	const [logOpen, setLogOpen] = useState(false);
	if (!status || !active) return null;
	const name = active.label;
	const running = status.progress;
	// Keep the step list chosen at click time (it knew whether a download was needed); rebuild it after a reload.
	const steps =
		running && plan?.remedy === running.remedy
			? plan.steps
			: running
				? plannedSteps(running.remedy, runtime, false)
				: status.failed && plan
					? plan.steps
					: undefined;
	const remedy = status.remedy;
	const sshFailure = status.issue === "ssh" ? status.failure : undefined;
	const reason = link?.state === "lost" ? link.reason : link?.state === "connecting" ? link.lastFailure?.reason : "";
	const description =
		status.issue === "ssh"
			? undefined
			: explanation(status, runtime, name) +
				(status.issue === "unsupported" && (status.failed?.message ?? reason)
					? ` ${status.failed?.message ?? reason}`
					: "");

	const start = (next: DesktopRemedy) => {
		setPlan({ remedy: next, steps: plannedSteps(next, runtime, !!status.download) });
		void fix(next, consentFor(next, status, runtime));
	};

	return (
		<div className="flex h-full items-center justify-center p-6">
			<div className="w-full max-w-md space-y-4">
				<h1 className="text-xl font-semibold">{cardTitle(status, name)}</h1>
				{sshFailure && (
					<>
						<p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
							{sshFailure && t(`connection.errorSummary.${sshFailure as "auth"}`, { defaultValue: reason })}
						</p>
						<p className="text-sm text-muted-foreground">
							{t(`connection.failure.${sshFailure as "auth"}`, { alias: active.alias ?? name, defaultValue: "" })}
						</p>
						{sshFailure === "identity_changed" && <IdentityChange />}
					</>
				)}
				{description && !running && <p className="text-sm text-muted-foreground">{description}</p>}
				{steps && <StepList steps={steps} status={status} />}
				{!running && status.failed && (
					<p className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
						{t("remote.failedAt", { step: t(`remote.step.${status.failed.step}`), message: status.failed.message })}
					</p>
				)}
				{!running && status.download && remedy && remedy !== "retry" && (
					<div className="flex items-center gap-2 text-sm text-muted-foreground">
						<span>{t("remote.downloadFrom")}</span>
						<DownloadSource />
					</div>
				)}
				<div className="flex flex-wrap items-center gap-2">
					{!running && remedy && (
						<Button
							variant={remedy === "force_restart" ? "destructive" : "default"}
							disabled={sshFailure === "identity_changed"}
							onClick={() => start(remedy)}
						>
							<RemedyIcon remedy={remedy} />
							{remedyLabel(remedy, status)}
						</Button>
					)}
					<Button variant="outline" disabled={switching !== undefined} onClick={() => void switchTo("local")}>
						<Laptop />
						{t("connection.switchToLocal")}
					</Button>
				</div>
				{!running && (
					<Collapsible>
						<CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
							<ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
							{t("remote.details")}
						</CollapsibleTrigger>
						<CollapsibleContent className="mt-2 space-y-3 text-xs">
							<dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
								<Detail label={t("remote.version.desktop")}>{status.versions.desktop ?? "—"}</Detail>
								<Detail label={t("remote.version.running")}>{status.versions.running ?? "—"}</Detail>
								<Detail label={t("remote.version.installed")}>{status.versions.installed ?? "—"}</Detail>
								{reason && <Detail label={t("remote.reason")}>{reason}</Detail>}
							</dl>
							<div className="flex flex-wrap gap-2">
								<Button size="xs" variant="outline" onClick={() => setLogOpen(true)}>
									<FileText />
									{t("remote.log.open")}
								</Button>
								<Button
									size="xs"
									variant="outline"
									onClick={() =>
										void copyClipboardText(
											diagnosticsText(status, {
												connection: { kind: active.kind, detail: active.detail },
												link,
												connectionStatus: connection?.status,
											}),
											() => toast.success(t("remote.copied")),
										)
									}
								>
									<Copy />
									{t("remote.copyDiagnostics")}
								</Button>
								{status.issue !== "unsupported" && status.issue !== "ssh" && remedy !== "force_restart" && (
									<Button size="xs" variant="outline" onClick={() => setAdvanced("force_restart")}>
										<ShieldAlert />
										{t("remote.action.force_restart")}
									</Button>
								)}
								{status.issue !== "unsupported" &&
									status.issue !== "ssh" &&
									remedy !== "repair" &&
									runtime?.available && (
										<Button size="xs" variant="outline" onClick={() => setAdvanced("repair")}>
											<Wrench />
											{t("remote.action.repair")}
										</Button>
									)}
							</div>
						</CollapsibleContent>
					</Collapsible>
				)}
				<div className="flex items-center gap-2 rounded-md border px-3 py-2 text-xs text-muted-foreground">
					<EnvironmentSwitcher />
				</div>
			</div>
			<FixConfirmDialog remedy={advanced} onOpenChange={(open) => !open && setAdvanced(undefined)} />
			<RemoteLogDialog open={logOpen} onOpenChange={setLogOpen} />
		</div>
	);
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
	return (
		<>
			<dt className="text-muted-foreground">{label}</dt>
			<dd className="min-w-0 font-mono break-all">{children}</dd>
		</>
	);
}

/** WSL only: stop the background service and return to this computer (not a fix: nothing restarts it). */
export function StopServiceDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
	const { t } = useTranslation();
	const stopRuntime = useDesktop((s) => s.stopRuntime);
	const name = useActiveConnection()?.label ?? "";
	const runningCount = useApp((s) => s.sessions.filter((session) => session.running).length);
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("runtime.stopTitle", { name })}</DialogTitle>
					<DialogDescription>
						{runningCount > 0 ? t("runtime.stopRunning", { count: runningCount }) : t("runtime.stopIdle")}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="ghost" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant={runningCount > 0 ? "destructive" : "default"}
						onClick={() => {
							onOpenChange(false);
							void stopRuntime();
						}}
					>
						{t("runtime.stop")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
