import type { ProxySetting } from "@argonium/shared";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getClient } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { Choice, Group, Row, useSettingsDraft } from "./parts";

export function NetworkSettings() {
	const { t } = useTranslation();
	const settings = useSettings((s) => s.settings);
	const refresh = useSettings((s) => s.refreshSettings);
	const [draft, setDraft] = useState<ProxySetting>();
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();
	const saved = settings?.argon.proxy ?? { mode: "auto" };
	const value = draft ?? saved;
	const dirty =
		saved.mode !== value.mode ||
		(value.mode === "manual" && (saved.url !== value.url || (saved.noProxy ?? "") !== (value.noProxy ?? "")));
	useSettingsDraft("general", dirty);
	const status = settings?.proxyStatus;
	const url = status?.effectiveUrl;
	const current =
		!status || status.source === "none"
			? t("settings.general.proxyStatusDirect")
			: !url
				? t("settings.general.invalidProxy")
				: t(
						status.source === "manual"
							? "settings.general.proxyStatusManual"
							: "settings.general.proxyStatusEnvironment",
						{ url },
					);

	function change(patch: Partial<ProxySetting>) {
		setDraft({ ...value, ...patch });
		setError(undefined);
	}

	async function save() {
		if (!draft || !dirty) return;
		setSaving(true);
		setError(undefined);
		try {
			const proxy = draft.mode === "manual" ? draft : { mode: draft.mode };
			await getClient().request("settings.update", { argon: { proxy } });
			await refresh();
			if (useSettings.getState().settingsError) return;
			setDraft(undefined);
			toast.success(t("settings.general.proxySaved"));
		} catch (e) {
			setError(t("notifications.save", { error: String(e) }));
		} finally {
			setSaving(false);
		}
	}

	return (
		<Group title={t("settings.general.network")}>
			<Row label={t("settings.general.proxy")} description={<span className="wrap-anywhere">{current}</span>}>
				<Choice<ProxySetting["mode"]>
					value={value.mode}
					disabled={saving}
					ariaLabel={t("settings.general.proxy")}
					options={[
						{ value: "auto", label: t("settings.general.proxyAuto") },
						{ value: "direct", label: t("settings.general.proxyDirect") },
						{ value: "manual", label: t("settings.general.proxyManual") },
					]}
					onChange={(mode) => change({ mode })}
				/>
			</Row>
			{value.mode === "manual" && (
				<>
					<Row label={t("settings.general.proxyUrl")} description={t("settings.general.proxyUrlDescription")}>
						<Input
							className="w-36 sm:w-52"
							aria-label={t("settings.general.proxyUrl")}
							placeholder="http://127.0.0.1:7890"
							disabled={saving}
							value={value.url ?? ""}
							onChange={(e) => change({ url: e.target.value })}
						/>
					</Row>
					<Row label={t("settings.general.proxyNoProxy")} description={t("settings.general.proxyNoProxyDescription")}>
						<Input
							className="w-36 sm:w-52"
							aria-label={t("settings.general.proxyNoProxy")}
							placeholder="example.com, internal"
							disabled={saving}
							value={value.noProxy ?? ""}
							onChange={(e) => change({ noProxy: e.target.value })}
						/>
					</Row>
				</>
			)}
			<div className="space-y-2 pt-3">
				<p className="text-xs leading-5 text-muted-foreground">{t("settings.general.proxyScope")}</p>
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
				{dirty && (
					<div className="flex justify-end gap-2">
						<Button
							variant="outline"
							disabled={saving}
							onClick={() => {
								setDraft(undefined);
								setError(undefined);
							}}
						>
							{t("common.cancel")}
						</Button>
						<Button disabled={saving || (value.mode === "manual" && !value.url?.trim())} onClick={() => void save()}>
							{t("common.save")}
						</Button>
					</div>
				)}
			</div>
		</Group>
	);
}
