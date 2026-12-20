import { useTranslation } from "react-i18next";
import { lazyFeature } from "@/components/lazyFeature";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { useSettings } from "@/stores/settings";

const SettingsContent = lazyFeature(() => import("./SettingsDialog").then((m) => m.SettingsContent));
export const preloadSettings = SettingsContent.preload;

export function SettingsDialog() {
	const { t } = useTranslation();
	const open = useSettings((s) => s.open);
	const close = useSettings((s) => s.close);
	return (
		<Dialog open={open} onOpenChange={(next) => !next && close()}>
			<DialogContent className="settings-surface flex h-[min(720px,90vh)] gap-0 overflow-hidden rounded-[22px] border-0 bg-background p-0 shadow-[0_24px_80px_-16px_rgb(0_0_0/0.22)] ring-1 ring-black/[0.07] sm:max-w-[960px] dark:shadow-[0_28px_90px_-16px_rgb(0_0_0/0.65)] dark:ring-white/[0.09]">
				<DialogTitle className="sr-only">{t("settings.title")}</DialogTitle>
				<SettingsContent />
			</DialogContent>
		</Dialog>
	);
}
