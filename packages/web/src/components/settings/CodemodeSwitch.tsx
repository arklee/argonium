import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Choice } from "@/components/settings/parts";
import { useSettings } from "@/stores/settings";

export function CodemodeSwitch({ disabled = false }: { disabled?: boolean }) {
	const { t } = useTranslation();
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	const [saving, setSaving] = useState(false);
	return (
		<Choice<"off" | "on" | "only">
			ariaLabel={t("settings.general.codemode")}
			value={argon?.codemode === "only" ? "only" : argon?.codemode ? "on" : "off"}
			options={[
				{ value: "off", label: t("settings.general.codemodeOff") },
				{ value: "on", label: t("settings.general.codemodeOn") },
				{ value: "only", label: t("settings.general.codemodeOnly") },
			]}
			disabled={!argon || disabled || saving}
			onChange={async (mode) => {
				setSaving(true);
				try {
					await updateArgon({ codemode: mode === "only" ? mode : mode === "on" });
				} finally {
					setSaving(false);
				}
			}}
		/>
	);
}
