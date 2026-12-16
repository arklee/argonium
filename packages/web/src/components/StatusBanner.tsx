import type { DesktopLinkFailure, DesktopRemedy } from "@argonium/shared";
import { Download, Laptop, LoaderCircle, RefreshCw, RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { consentFor, FixConfirmDialog, remedyLabel } from "@/components/RemoteStatus";
import { Button } from "@/components/ui/button";
import { t as translate } from "@/i18n";
import { formatBytes } from "@/lib/format";
import { useApp } from "@/stores/app";
import { useActiveConnection, useDesktop } from "@/stores/desktop";

function describeLinkFailure(name: string, failure: DesktopLinkFailure | undefined, reason: string): string {
	switch (failure) {
		case "network": {
			if (/refused/i.test(reason)) return translate("connection.banner.sshRefused", { name });
			if (/timed out/i.test(reason)) return translate("connection.banner.sshTimeout", { name });
			if (/resolved/i.test(reason)) return translate("connection.banner.sshResolve", { name });
			if (/unreachable/i.test(reason)) return translate("connection.banner.sshUnreachable", { name });
			if (/closed/i.test(reason)) return translate("connection.banner.sshClosed", { name });
			return translate("connection.banner.sshGeneric", { name });
		}
		case "unreachable":
			return translate("connection.banner.serviceUnreachable", { name });
		case "start_timeout":
			return translate("connection.banner.serviceStartTimeout", { name });
		case "service_failed":
			return translate("connection.banner.serviceFailed", { name });
		case "link_timeout":
			return translate("connection.banner.linkTimeout", { name });
		case "remote_ended":
			return translate("connection.banner.remoteEnded", { name });
		default:
			return reason
				? translate("connection.linkLost", { name, reason })
				: translate("connection.banner.remoteEnded", { name });
	}
}

/**
 * The one top banner for states that do not block the window (docs/remote-lifecycle.md): connecting
 * and reconnecting (keeping the previous failure reason so it never alternates between two banners),
 * a remote fix in progress, and a remote update or pending restart. Blocking remote problems are the
 * center card's job, not this banner's.
 */
export function StatusBanner() {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const reconnectNow = useApp((s) => s.reconnectNow);
	const environmentName = useApp((s) => s.environment?.name);
	const desktopAvailable = useDesktop((s) => s.available);
	const link = useDesktop((s) => s.link);
	const install = useDesktop((s) => s.install);
	const remote = useDesktop((s) => s.remote);
	const runtime = useDesktop((s) => s.runtime);
	const fix = useDesktop((s) => s.fix);
	const runningCount = useApp((s) => s.sessions.filter((session) => session.running).length);
	const [confirm, setConfirm] = useState<DesktopRemedy | undefined>();
	const switching = useDesktop((s) => s.switching);
	const switchTo = useDesktop((s) => s.switchTo);
	const activeConnection = useActiveConnection();

	const retryInMs = connection?.status === "disconnected" ? connection.retryInMs : undefined;
	const [seconds, setSeconds] = useState(Math.ceil((retryInMs ?? 0) / 1000));

	useEffect(() => {
		if (retryInMs === undefined) return;
		setSeconds(Math.ceil(retryInMs / 1000));
		const deadline = Date.now() + retryInMs;
		const timer = window.setInterval(() => setSeconds(Math.max(0, Math.ceil((deadline - Date.now()) / 1000))), 250);
		return () => window.clearInterval(timer);
	}, [retryInMs]);

	const isRemote = activeConnection !== undefined && activeConnection.id !== "local";
	const name =
		(activeConnection?.kind === "wsl" ? activeConnection.label : environmentName) ??
		activeConnection?.label ??
		"Argonium";

	const returnToLocalButton =
		desktopAvailable && isRemote ? (
			<Button size="xs" variant="outline" disabled={switching !== undefined} onClick={() => void switchTo("local")}>
				<Laptop />
				{t("connection.switchToLocal")}
			</Button>
		) : null;

	// 1. A remote fix in progress (the center card takes over once the link drops), or WSL's "stop service".
	const progressText = remote?.progress
		? `${t(`remote.progressTitle.${remote.progress.remedy as "install"}`, { name })} · ${t(`remote.step.${remote.progress.step}`)}`
		: install?.phase === "stopping"
			? t("connection.stoppingService", { name })
			: undefined;
	if (progressText) {
		const bytes =
			remote?.progress &&
			(remote.progress.step === "downloading" || remote.progress.step === "uploading") &&
			install?.phase === remote.progress.step &&
			install.total
				? `${formatBytes(install.done ?? 0)} / ${formatBytes(install.total)}`
				: undefined;
		return (
			<div
				role="status"
				className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/60 px-4 py-1.5 text-sm text-muted-foreground"
			>
				<span className="flex min-w-0 items-center gap-2">
					<LoaderCircle className="size-3.5 shrink-0 animate-spin" />
					<span className="truncate">{progressText}</span>
					{bytes && <span className="shrink-0 tabular-nums">{bytes}</span>}
				</span>
				{returnToLocalButton}
			</div>
		);
	}

	// 2. Connected to a remote with an update or a restart pending.
	if (
		connection?.status === "connected" &&
		isRemote &&
		remote?.remedy &&
		(remote.issue === "update_available" || remote.issue === "restart_required")
	) {
		const remedy = remote.remedy;
		const text =
			remote.issue === "restart_required"
				? t("remote.banner.restartRequired", { name, version: remote.versions.installed ?? "" })
				: t("remote.banner.updateAvailable", {
						name,
						current: remote.versions.running ?? "?",
						version: runtime?.available?.version ?? "",
					});
		// One confirmation, and only when it matters: running tasks would be interrupted or a download is needed.
		const needsConfirm = runningCount > 0 || remote.download !== undefined;
		return (
			<>
				<div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b bg-muted/60 px-4 py-1.5 text-sm">
					<span className="min-w-0 flex-1">{text}</span>
					<Button
						size="xs"
						variant="outline"
						onClick={() => (needsConfirm ? setConfirm(remedy) : void fix(remedy, consentFor(remedy, remote)))}
					>
						{remedy === "restart" ? <RotateCw /> : <Download />}
						{remedyLabel(remedy, remote)}
					</Button>
				</div>
				<FixConfirmDialog remedy={confirm} onOpenChange={(open) => !open && setConfirm(undefined)} />
			</>
		);
	}

	if (connection?.status === "connected" || connection?.status === "failed" || !connection) {
		return null;
	}

	const effectiveFailure =
		link?.state === "lost"
			? { reason: link.reason, failure: link.failure }
			: link?.state === "connecting"
				? link.lastFailure
				: undefined;

	// 3. First connection attempt before any failure occurred.
	if (connection.status === "connecting" && connection.attempt === 0 && !effectiveFailure) {
		if (!isRemote) return null;
		const stepText =
			link?.state === "connecting" && link.step === "bridging"
				? t("connection.connectingBridge", { name })
				: t("connection.connectingHost", { name });
		return (
			<div
				role="status"
				className="flex flex-wrap items-center justify-between gap-3 border-b bg-muted/60 px-4 py-1.5 text-sm text-muted-foreground"
			>
				<span className="flex min-w-0 items-center gap-2">
					<LoaderCircle className="size-3.5 shrink-0 animate-spin" />
					<span className="truncate">{stepText}</span>
				</span>
				{returnToLocalButton}
			</div>
		);
	}

	// 4. Disconnected or retrying after a failure: single stable line + Retry now + Switch to local.
	const summary =
		isRemote && effectiveFailure
			? describeLinkFailure(name, effectiveFailure.failure, effectiveFailure.reason)
			: isRemote
				? t("connection.banner.remoteEnded", { name })
				: desktopAvailable
					? t("connection.banner.localOffline")
					: retryInMs === undefined
						? t("connection.offline")
						: t("connection.offlineCountdown", { seconds });

	const isRetryingNow = connection.status === "connecting";
	const suffix =
		isRemote || desktopAvailable
			? isRetryingNow
				? t("connection.retrying")
				: retryInMs !== undefined
					? t("connection.retryCountdown", { seconds })
					: t("connection.retrying")
			: undefined;

	return (
		<div
			role="status"
			className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 border-b bg-amber-500/10 px-4 py-1.5 text-sm"
		>
			<div className="flex min-w-0 flex-1 items-center gap-2">
				{isRetryingNow && (
					<LoaderCircle className="size-3.5 shrink-0 animate-spin text-amber-600 dark:text-amber-400" />
				)}
				<span className="truncate">
					{summary}
					{suffix ? ` · ${suffix}` : ""}
				</span>
			</div>
			<div className="flex shrink-0 items-center gap-2">
				{connection.status === "disconnected" && (
					<Button size="xs" variant="outline" onClick={() => reconnectNow()}>
						<RefreshCw />
						{t("connection.retryNow")}
					</Button>
				)}
				{returnToLocalButton}
			</div>
		</div>
	);
}
