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
			<DialogContent className="settings-surface flex h-[min(700px,90vh)] gap-0 overflow-hidden rounded-2xl border-0 p-0 shadow-2xl ring-1 ring-black/[0.06] sm:max-w-[940px] dark:ring-white/[0.08]">
				<DialogTitle className="sr-only">{t("settings.title")}</DialogTitle>
				<SettingsContent />
			</DialogContent>
		</Dialog>
	);
}
