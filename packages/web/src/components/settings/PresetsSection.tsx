import { Sparkles } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { presetLabel } from "@/components/profiles/meta";
import { AgentConfigEditor, ApplyPresetDialog } from "@/components/profiles/ProfileEditor";
import { Group, Loading, Row } from "@/components/settings/parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

/** Settings → Presets (D44): inline single agent configuration + switch preset dialog. */
export function PresetsSection() {
	const { t } = useTranslation();
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	const config = useApp((s) => s.agentConfig);
	const presets = useApp((s) => s.presets);
	const refreshPresets = useApp((s) => s.refreshPresets);

	const [switchOpen, setSwitchOpen] = useState(false);

	useEffect(() => {
		void refreshPresets();
	}, [refreshPresets]);

	if (!argon || !config) return <Loading />;

	const enabled = argon.presetsEnabled !== false;
	const basePreset = presets.find((p) => p.id === config.presetId);
	const updated = basePreset && config.presetVersion !== undefined && basePreset.version > config.presetVersion;

	return (
		<>
			<Group title={t("presets.section.title")}>
				<div className="flex flex-wrap items-center justify-between gap-4 py-2">
					<div className="min-w-0 space-y-1">
						<div className="flex flex-wrap items-center gap-1.5">
							<span className="text-sm font-medium">
								{basePreset
									? t("profiles.editor.basedOn", { template: presetLabel(basePreset, t) })
									: t("profiles.editor.noTemplate")}
							</span>
							{updated && (
								<Badge variant="outline" className="text-[10px]">
									{t("profiles.templateUpdated")}
								</Badge>
							)}
							{config.unsandboxed && (
								<Badge
									variant="outline"
									className="border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300"
								>
									{t("presets.unsandboxed")}
								</Badge>
							)}
						</div>
						<p className="text-xs text-muted-foreground">{t("presets.section.description")}</p>
					</div>
					<Button
						size="sm"
						variant="outline"
						disabled={!enabled || presets.length === 0}
						onClick={() => setSwitchOpen(true)}
					>
						<Sparkles className="mr-1.5 size-3.5" />
						{t("presets.switch.button")}
					</Button>
				</div>

				{enabled ? (
					<div className="-mx-4">
						<AgentConfigEditor config={config} />
					</div>
				) : (
					<p className="rounded-lg border border-dashed px-4 py-6 text-center text-xs text-muted-foreground">
						{t("presets.section.disabledNotice")}
					</p>
				)}
			</Group>

			<Group title={t("settings.presets.system")}>
				<Row label={t("settings.presets.enable")} description={t("settings.presets.enableDescription")}>
					<Switch checked={enabled} onCheckedChange={(checked) => void updateArgon({ presetsEnabled: checked })} />
				</Row>
			</Group>

			<ApplyPresetDialog open={switchOpen} currentPresetId={config.presetId} onOpenChange={setSwitchOpen} />
		</>
	);
}
