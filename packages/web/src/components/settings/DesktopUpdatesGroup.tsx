import type { DesktopReleaseSource } from "@argonium/shared";
import { CircleCheck, Download, ExternalLink, FolderOpen, Loader2, RefreshCw, RotateCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Choice, DownloadProgress, Group, Row } from "@/components/settings/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import { formatBytes } from "@/lib/format";
import { useApp } from "@/stores/app";
import { hasDesktopUpdate, useDesktop } from "@/stores/desktop";

export function ConfirmRestartUpdateDialog({
	open,
	onOpenChange,
	version,
	runningCount,
	onConfirm,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	version: string;
	runningCount: number;
	onConfirm: () => void;
}) {
	const { t } = useTranslation();
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("settings.general.updates.restartConfirmTitle", { version })}</DialogTitle>
					<DialogDescription>
						{t("settings.general.updates.restartConfirmRunning", { count: Math.max(1, runningCount) })}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter className="gap-2">
					<Button variant="outline" onClick={() => onOpenChange(false)}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						onClick={() => {
							onOpenChange(false);
							onConfirm();
						}}
					>
						<RotateCw />
						{t("settings.general.updates.restartToUpdate")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function DesktopUpdatesGroup() {
	const { t } = useTranslation();
	const available = useDesktop((s) => s.updatesAvailable);
	const update = useDesktop((s) => s.update);
	const checkUpdates = useDesktop((s) => s.checkUpdates);
	const downloadUpdate = useDesktop((s) => s.downloadUpdate);
	const installAndRestartUpdate = useDesktop((s) => s.installAndRestartUpdate);
	const openUpdateInstaller = useDesktop((s) => s.openUpdateInstaller);
	const revealUpdateInstaller = useDesktop((s) => s.revealUpdateInstaller);
	const setUpdatePreferences = useDesktop((s) => s.setUpdatePreferences);
	const runningCount = useApp((s) => s.sessions.filter((session) => session.running).length);
	const [confirmRestart, setConfirmRestart] = useState(false);

	if (!available || !update) return null;

	const checking = update.status === "checking";
	const downloading = update.status === "downloading";
	const isAuto = update.mode === "auto";
	const hasNewVersion = hasDesktopUpdate(update);
	const latestVersion = update.latestVersion ?? update.currentVersion;

	const handleRestartClick = () => {
		if (runningCount > 0) setConfirmRestart(true);
		else void installAndRestartUpdate();
	};

	let statusDescription: string;
	switch (update.status) {
		case "checking":
			statusDescription = t("settings.general.updates.checking");
			break;
		case "up-to-date":
			statusDescription = t("settings.general.updates.upToDate", { version: update.currentVersion });
			break;
		case "downloaded":
			statusDescription = isAuto
				? t("settings.general.updates.readyToInstall", { latest: latestVersion })
				: t("settings.general.updates.available", {
						current: update.currentVersion,
						latest: latestVersion,
					});
			break;
		case "available":
		case "downloading":
			statusDescription = t("settings.general.updates.available", {
				current: update.currentVersion,
				latest: latestVersion,
			});
			break;
		case "failed":
			statusDescription = update.message
				? t("settings.general.updates.failedWithReason", { message: update.message })
				: t("settings.general.updates.failed");
			break;
		default:
			statusDescription = t("settings.general.updates.currentVersion", { version: update.currentVersion });
	}

	return (
		<Group title={t("settings.general.updates.title")}>
			<Row label={t("settings.general.updates.version")} description={statusDescription}>
				<div className="flex items-center gap-2">
					{update.status === "up-to-date" && (
						<Badge variant="secondary" className="gap-1">
							<CircleCheck className="size-3 text-emerald-600 dark:text-emerald-400" />
							{t("settings.general.updates.latestBadge")}
						</Badge>
					)}
					<Button variant="outline" size="xs" disabled={checking || downloading} onClick={() => void checkUpdates()}>
						{checking ? <Loader2 className="animate-spin" /> : <RefreshCw />}
						{t("settings.general.updates.check")}
					</Button>
				</div>
			</Row>

			{hasNewVersion && (
				<div className="space-y-2.5 py-3">
					<div className="flex flex-wrap items-center justify-between gap-3">
						<div className="min-w-0 text-xs text-muted-foreground">
							{update.asset ? (
								<span className="font-mono">
									{update.asset.name} ({formatBytes(update.asset.size)})
								</span>
							) : (
								<span>{t("settings.general.updates.noInstallerForPlatform")}</span>
							)}
						</div>
						<div className="flex flex-wrap items-center gap-2">
							{update.releaseUrl && (
								<Button variant="ghost" size="xs" asChild>
									<a href={update.releaseUrl} target="_blank" rel="noreferrer">
										<ExternalLink />
										{t("settings.general.updates.releaseNotes")}
									</a>
								</Button>
							)}
							{update.status === "downloaded" ? (
								isAuto ? (
									<Button size="xs" onClick={handleRestartClick}>
										<RotateCw />
										{t("settings.general.updates.restartToUpdate")}
									</Button>
								) : (
									<>
										<Button variant="outline" size="xs" onClick={() => void revealUpdateInstaller()}>
											<FolderOpen />
											{t("settings.general.updates.showInFolder")}
										</Button>
										<Button size="xs" onClick={() => void openUpdateInstaller()}>
											{t("settings.general.updates.openInstaller")}
										</Button>
									</>
								)
							) : (
								(isAuto || update.asset) && (
									<Button size="xs" disabled={downloading} onClick={() => void downloadUpdate()}>
										{downloading ? <Loader2 className="animate-spin" /> : <Download />}
										{downloading
											? t("settings.general.updates.downloading")
											: isAuto
												? t("settings.general.updates.downloadUpdate")
												: t("settings.general.updates.download")}
									</Button>
								)
							)}
						</div>
					</div>
					{update.readOnlyLocation && (
						<p className="text-xs text-amber-600 dark:text-amber-400">
							{t("settings.general.updates.readOnlyLocationHint")}
						</p>
					)}
					{downloading && <DownloadProgress received={update.done} total={update.total} />}
				</div>
			)}

			<Row
				label={t("settings.general.updates.autoCheck")}
				description={t("settings.general.updates.autoCheckDescription")}
			>
				<Switch checked={update.autoCheck} onCheckedChange={(autoCheck) => void setUpdatePreferences({ autoCheck })} />
			</Row>

			<Row label={t("settings.general.updates.source")} description={t("settings.general.updates.sourceDescription")}>
				<Choice<DesktopReleaseSource>
					ariaLabel={t("settings.general.updates.source")}
					value={update.source}
					options={[
						{ value: "github", label: t("settings.general.updates.sourceGithub") },
						{ value: "cnb", label: t("settings.general.updates.sourceCnb") },
					]}
					onChange={(source) => void setUpdatePreferences({ source })}
				/>
			</Row>
			<ConfirmRestartUpdateDialog
				open={confirmRestart}
				onOpenChange={setConfirmRestart}
				version={latestVersion}
				runningCount={runningCount}
				onConfirm={() => void installAndRestartUpdate()}
			/>
		</Group>
	);
}
