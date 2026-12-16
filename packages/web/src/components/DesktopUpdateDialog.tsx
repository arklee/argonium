import { Download, ExternalLink, FolderOpen, Loader2, RotateCw, Settings } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmRestartUpdateDialog } from "@/components/settings/DesktopUpdatesGroup";
import { DownloadProgress } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { formatBytes } from "@/lib/format";
import { useApp } from "@/stores/app";
import { hasDesktopUpdate, useDesktop } from "@/stores/desktop";
import { openSettings, useSettings } from "@/stores/settings";

/**
 * Prompts the user when a newer desktop release is found on startup, and can also be reopened
 * anytime from the sidebar update indicator.
 */
export function DesktopUpdateDialog() {
	const { t } = useTranslation();
	const updatesAvailable = useDesktop((s) => s.updatesAvailable);
	const update = useDesktop((s) => s.update);
	const open = useDesktop((s) => s.updateDialogOpen);
	const dismissedVersion = useDesktop((s) => s.dismissedUpdateVersion);
	const autoPromptedVersion = useDesktop((s) => s.autoPromptedUpdateVersion);
	const setOpen = useDesktop((s) => s.setUpdateDialogOpen);
	const dismissVersion = useDesktop((s) => s.dismissUpdateVersion);
	const markAutoPrompted = useDesktop((s) => s.markUpdateAutoPrompted);
	const downloadUpdate = useDesktop((s) => s.downloadUpdate);
	const installAndRestartUpdate = useDesktop((s) => s.installAndRestartUpdate);
	const openUpdateInstaller = useDesktop((s) => s.openUpdateInstaller);
	const revealUpdateInstaller = useDesktop((s) => s.revealUpdateInstaller);
	const runningCount = useApp((s) => s.sessions.filter((session) => session.running).length);
	const [confirmRestart, setConfirmRestart] = useState(false);

	useEffect(() => {
		if (!updatesAvailable || !update) return;
		if (update.status !== "available" || !update.autoCheck || !update.latestVersion) return;
		const version = update.latestVersion;
		if (version === dismissedVersion || version === autoPromptedVersion) return;
		markAutoPrompted(version);
		// Avoid stacking a second modal on top of Settings when the user is already viewing it.
		if (!useSettings.getState().open) {
			setOpen(true);
		}
	}, [updatesAvailable, update, dismissedVersion, autoPromptedVersion, markAutoPrompted, setOpen]);

	if (!updatesAvailable || !update || !hasDesktopUpdate(update)) return null;

	const latestVersion = update.latestVersion ?? update.currentVersion;
	const downloading = update.status === "downloading";
	const downloaded = update.status === "downloaded";
	const isAuto = update.mode === "auto";

	const handleRestartClick = () => {
		if (runningCount > 0) setConfirmRestart(true);
		else void installAndRestartUpdate();
	};

	return (
		<>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="sm:max-w-md">
					<DialogHeader>
						<DialogTitle>{t("desktop.updateDialog.title", { version: latestVersion })}</DialogTitle>
						<DialogDescription>
							{downloaded && isAuto
								? t("settings.general.updates.readyToInstall", { latest: latestVersion })
								: t("desktop.updateDialog.description", {
										current: update.currentVersion,
										latest: latestVersion,
									})}
						</DialogDescription>
					</DialogHeader>

					<div className="space-y-3">
						{update.releaseNotes && (
							<div className="max-h-52 overflow-y-auto rounded-md border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed whitespace-pre-wrap text-foreground/90">
								{update.releaseNotes}
							</div>
						)}

						<div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
							<div className="min-w-0">
								{update.asset ? (
									<span className="font-mono break-all">
										{update.asset.name} ({formatBytes(update.asset.size)})
									</span>
								) : (
									<span>{t("settings.general.updates.noInstallerForPlatform")}</span>
								)}
							</div>
							<div className="flex items-center gap-1">
								{update.releaseUrl && (
									<Button variant="ghost" size="xs" asChild>
										<a href={update.releaseUrl} target="_blank" rel="noreferrer">
											<ExternalLink />
											{t("settings.general.updates.releaseNotes")}
										</a>
									</Button>
								)}
								<Button
									variant="ghost"
									size="xs"
									onClick={() => {
										setOpen(false);
										openSettings("about");
									}}
								>
									<Settings />
									{t("desktop.updateDialog.settings")}
								</Button>
							</div>
						</div>

						{update.readOnlyLocation && (
							<p className="text-xs text-amber-600 dark:text-amber-400">
								{t("settings.general.updates.readOnlyLocationHint")}
							</p>
						)}

						{downloading && <DownloadProgress received={update.done} total={update.total} />}
					</div>

					<DialogFooter className="flex-wrap gap-2">
						{update.status === "available" && update.latestVersion && (
							<Button
								variant="ghost"
								className="sm:mr-auto text-muted-foreground"
								onClick={() => dismissVersion(update.latestVersion!)}
							>
								{t("desktop.updateDialog.skipVersion")}
							</Button>
						)}
						<Button variant="outline" onClick={() => setOpen(false)}>
							{t("desktop.updateDialog.later")}
						</Button>
						{downloaded ? (
							isAuto ? (
								<Button onClick={handleRestartClick}>
									<RotateCw />
									{t("settings.general.updates.restartToUpdate")}
								</Button>
							) : (
								<>
									<Button variant="outline" onClick={() => void revealUpdateInstaller()}>
										<FolderOpen />
										{t("settings.general.updates.showInFolder")}
									</Button>
									<Button onClick={() => void openUpdateInstaller()}>
										{t("settings.general.updates.openInstaller")}
									</Button>
								</>
							)
						) : isAuto || update.asset ? (
							<Button
								disabled={downloading}
								onClick={() => {
									// Download in the background; progress shows in the sidebar.
									setOpen(false);
									void downloadUpdate();
								}}
							>
								{downloading ? <Loader2 className="animate-spin" /> : <Download />}
								{downloading ? t("settings.general.updates.downloading") : t("desktop.updateDialog.updateNow")}
							</Button>
						) : (
							update.releaseUrl && (
								<Button asChild>
									<a href={update.releaseUrl} target="_blank" rel="noreferrer">
										<ExternalLink />
										{t("settings.general.updates.releaseNotes")}
									</a>
								</Button>
							)
						)}
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<ConfirmRestartUpdateDialog
				open={confirmRestart}
				onOpenChange={setConfirmRestart}
				version={latestVersion}
				runningCount={runningCount}
				onConfirm={() => void installAndRestartUpdate()}
			/>
		</>
	);
}
