/**
 * Where a resident (remote) service takes the agent's PATH and other variables from
 * (`ArgonSettings.shellEnvironment`, docs/remote.md "执行环境与本机边界"). Only resident services report
 * `EnvironmentInfo.shellEnvironment`; the desktop's built-in backend inherits the desktop's environment,
 * so these rows are hidden there. The setting is read once at service start.
 */

import type { ShellEnvironmentSetting, ShellEnvironmentStatus } from "@argonium/shared";
import { RotateCw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FixConfirmDialog } from "@/components/RemoteStatus";
import { Choice, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useApp } from "@/stores/app";
import { useDesktop } from "@/stores/desktop";
import { useSettings } from "@/stores/settings";

const DEFAULT: ShellEnvironmentSetting = { mode: "login" };

function sameSetting(a: ShellEnvironmentSetting, b: ShellEnvironmentSetting): boolean {
	return a.mode === b.mode && (a.mode === "inherit" || (a.shell ?? "") === (b.shell ?? ""));
}

export function AgentEnvironmentRows() {
	const { t } = useTranslation();
	const status = useApp((s) => s.environment?.shellEnvironment);
	const saved = useSettings((s) => s.settings?.argon.shellEnvironment);
	const updateArgon = useSettings((s) => s.updateArgon);
	// Restart goes through the desktop's runtime manager, which exists only for SSH remotes.
	const canRestart = useDesktop((s) => s.remote !== undefined);
	const [confirm, setConfirm] = useState(false);
	if (!status) return null;
	const setting = saved ?? DEFAULT;
	const pending = !sameSetting(setting, status.setting);
	const save = (next: ShellEnvironmentSetting) => void updateArgon({ shellEnvironment: next });
	return (
		<>
			<Row label={t("settings.general.agentEnvironment")} description={<StatusLine status={status} />}>
				<Choice<ShellEnvironmentSetting["mode"]>
					ariaLabel={t("settings.general.agentEnvironment")}
					value={setting.mode}
					options={[
						{ value: "login", label: t("settings.general.agentEnvironmentLogin") },
						{ value: "inherit", label: t("settings.general.agentEnvironmentInherit") },
					]}
					onChange={(mode) => save({ ...setting, mode })}
				/>
			</Row>
			{setting.mode === "login" && (
				<Row
					label={t("settings.general.agentEnvironmentShell")}
					description={t("settings.general.agentEnvironmentShellDescription")}
				>
					<ShellInput
						value={setting.shell}
						placeholder={status.shell ?? "$SHELL"}
						onSave={(shell) => save(shell ? { mode: "login", shell } : { mode: "login" })}
					/>
				</Row>
			)}
			{pending && (
				<div className="flex items-center justify-between gap-6 py-3 text-xs text-muted-foreground">
					<span>{t("settings.general.agentEnvironmentPending")}</span>
					{canRestart && (
						<Button size="xs" variant="outline" onClick={() => setConfirm(true)}>
							<RotateCw />
							{t("remote.action.restart")}
						</Button>
					)}
				</div>
			)}
			{canRestart && confirm && <FixConfirmDialog remedy="restart" onOpenChange={setConfirm} />}
		</>
	);
}

function StatusLine({ status }: { status: ShellEnvironmentStatus }) {
	const { t } = useTranslation();
	switch (status.source) {
		case "login":
			return t("settings.general.agentEnvironmentLoaded", { shell: status.shell ?? "" });
		case "inherited":
			return t("settings.general.agentEnvironmentInherited");
		case "failed":
			return (
				<span className="text-destructive">
					{t("settings.general.agentEnvironmentFailed", {
						shell: status.shell ?? "",
						reason: t(`settings.general.agentEnvironmentReason.${status.reason ?? "invalid_output"}`),
					})}
				</span>
			);
	}
}

function ShellInput({
	value,
	placeholder,
	onSave,
}: {
	value: string | undefined;
	placeholder: string;
	onSave: (value: string) => void;
}) {
	const [draft, setDraft] = useState(value ?? "");
	useEffect(() => setDraft(value ?? ""), [value]);
	const commit = () => {
		if (draft.trim() !== (value ?? "")) onSave(draft.trim());
	};
	return (
		<Input
			value={draft}
			placeholder={placeholder}
			onChange={(e) => setDraft(e.target.value)}
			onBlur={commit}
			onKeyDown={(e) => {
				if (e.key === "Enter" && !e.nativeEvent.isComposing) commit();
			}}
			className="h-8 w-64 font-mono text-xs"
		/>
	);
}
