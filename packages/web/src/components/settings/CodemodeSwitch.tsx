import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Switch } from "@/components/ui/switch";
import { useSettings } from "@/stores/settings";

export function CodemodeSwitch({ disabled = false }: { disabled?: boolean }) {
	const { t } = useTranslation();
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	const [saving, setSaving] = useState(false);
	return (
		<Switch
			aria-label={t("settings.general.codemode")}
			checked={argon?.codemode === true}
			disabled={!argon || disabled || saving}
			onCheckedChange={async (codemode) => {
				setSaving(true);
				try {
					await updateArgon({ codemode });
				} finally {
					setSaving(false);
				}
			}}
		/>
	);
}
