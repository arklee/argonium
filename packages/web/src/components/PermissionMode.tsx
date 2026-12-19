import type { PermissionMode } from "@argonium/shared";
import { ShieldAlert } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

export function usePermissionModes() {
	const { t } = useTranslation();
	const sandbox = useApp((s) => s.environment?.sandbox);
	const windows = useApp((s) => s.environment?.platform === "win32");
	const engine =
		sandbox?.mechanism &&
		{ seatbelt: "Seatbelt", bwrap: "Bubblewrap", "windows-acl": "Windows ACL", mxc: "MXC" }[sandbox.mechanism];
	const workspace = !sandbox
		? t("access.unknown")
		: !sandbox.supported
			? t(windows ? "chat.windowsHostApproval" : "chat.sandboxUnavailableFallback")
			: t(sandbox.networkIsolation ? "access.isolated" : "access.workspace");
	const modes: Record<PermissionMode, { label: string; detail: string; status: string }> = {
		"read-only": {
			label: t("chat.readOnly"),
			detail: t(sandbox?.readOnlyShell ? "chat.readOnlyDescription" : "chat.readOnlyFiles"),
			status: t(sandbox?.readOnlyShell ? "access.offline" : "access.files"),
		},
		"workspace-write": {
			label: t("chat.workspaceWrite"),
			detail: workspace,
			status: sandbox?.supported ? (engine ?? t("access.sandbox")) : t(sandbox ? "access.fallback" : "access.unknown"),
		},
		"full-access": {
			label: t("chat.fullAccess"),
			detail: t("chat.fullAccessDescription"),
			status: t("access.noSandbox"),
		},
	};
	return { sandbox, engine, modes };
}

export function FullAccessDialog({
	open,
	close,
	confirm,
	defaults = false,
}: {
	open: boolean;
	close: () => void;
	confirm: () => void;
	defaults?: boolean;
}) {
	const { t } = useTranslation();
	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) close();
			}}
		>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<ShieldAlert className="mb-2 size-6 text-amber-600 dark:text-amber-400" />
					<DialogTitle>{t(defaults ? "access.defaultFull" : "access.confirmFull")}</DialogTitle>
					<DialogDescription>{t(defaults ? "access.defaultRisk" : "access.sessionRisk")}</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={close}>
						{t("common.cancel")}
					</Button>
					<Button
						variant="destructive"
						onClick={() => {
							close();
							confirm();
						}}
					>
						{t("access.enableFull")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

export function useDefaultPermission() {
	const [confirm, setConfirm] = useState(false);
	const scoped = useApp((s) => s.hasCapability("permissions.scopes"));
	const permissions = useSettings((s) => s.settings?.argon.permissions);
	async function save(defaultPermissionMode: PermissionMode) {
		if (!permissions) return;
		if (!scoped)
			return useSettings
				.getState()
				.updateArgon({ permissions: { ...permissions, defaultMode: defaultPermissionMode } });
		try {
			await getClient().request("settings.update", { defaultPermissionMode });
			await useSettings.getState().refreshSettings();
		} catch (error) {
			toast.error(String(error));
		}
	}
	return {
		change: (mode: PermissionMode) => {
			if (mode === permissions?.defaultMode) return;
			if (mode === "full-access") setConfirm(true);
			else void save(mode);
		},
		dialog: (
			<FullAccessDialog
				open={confirm}
				close={() => setConfirm(false)}
				confirm={() => void save("full-access")}
				defaults
			/>
		),
	};
}
