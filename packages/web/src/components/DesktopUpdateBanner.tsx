import { CheckCircle2, Loader2, RotateCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ConfirmRestartUpdateDialog } from "@/components/settings/DesktopUpdatesGroup";
import { Button } from "@/components/ui/button";
import { useApp } from "@/stores/app";
import { useDesktop } from "@/stores/desktop";

/**
 * Non-blocking update status shown at the bottom of the sidebar while a desktop update downloads
 * in the background, and once it is ready to install.
 */
export function DesktopUpdateBanner() {
	const { t } = useTranslation();
	const update = useDesktop((s) => s.update);
	const updatesAvailable = useDesktop((s) => s.updatesAvailable);
	const setDialogOpen = useDesktop((s) => s.setUpdateDialogOpen);
	const installAndRestartUpdate = useDesktop((s) => s.installAndRestartUpdate);
	const openUpdateInstaller = useDesktop((s) => s.openUpdateInstaller);
	const runningCount = useApp((s) => s.sessions.filter((session) => session.running).length);
	const [confirmRestart, setConfirmRestart] = useState(false);

	if (!updatesAvailable || !update) return null;
	const downloading = update.status === "downloading";
	const downloaded = update.status === "downloaded";
	if (!downloading && !downloaded) return null;

	const version = update.latestVersion ?? update.currentVersion;
	const percent = downloading && update.total ? Math.min(100, ((update.done ?? 0) / update.total) * 100) : undefined;
	const isAuto = update.mode === "auto";

	const handleRestart = () => {
		if (runningCount > 0) setConfirmRestart(true);
		else void installAndRestartUpdate();
	};

	return (
		<div className="mx-2 mb-2 rounded-lg border border-sidebar-border bg-sidebar-accent/40 px-3 py-2.5 text-xs">
			<button type="button" className="flex w-full items-center gap-2 text-left" onClick={() => setDialogOpen(true)}>
				{downloading ? (
					<Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
				) : (
					<CheckCircle2 className="size-3.5 shrink-0 text-emerald-500" />
				)}
				<span className="min-w-0 flex-1 truncate font-medium text-foreground">
					{downloading
						? t("desktop.updateBanner.downloading", { version })
						: t("desktop.updateBanner.ready", { version })}
				</span>
				{percent !== undefined && (
					<span className="shrink-0 tabular-nums text-muted-foreground">{Math.round(percent)}%</span>
				)}
			</button>
			{downloading && (
				<div className="mt-2 h-1 overflow-hidden rounded-full bg-muted">
					{percent !== undefined ? (
						<div
							className="h-full origin-left rounded-full bg-primary transition-transform"
							style={{ transform: `scaleX(${percent / 100})` }}
						/>
					) : (
						<div className="h-full w-1/3 animate-pulse rounded-full bg-primary" />
					)}
				</div>
			)}
			{downloaded && (
				<Button size="xs" className="mt-2 w-full" onClick={isAuto ? handleRestart : () => void openUpdateInstaller()}>
					{isAuto && <RotateCw />}
					{isAuto ? t("settings.general.updates.restartToUpdate") : t("settings.general.updates.openInstaller")}
				</Button>
			)}
			<ConfirmRestartUpdateDialog
				open={confirmRestart}
				onOpenChange={setConfirmRestart}
				version={version}
				runningCount={runningCount}
				onConfirm={() => void installAndRestartUpdate()}
			/>
		</div>
	);
}
