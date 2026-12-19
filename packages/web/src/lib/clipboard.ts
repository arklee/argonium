import { toast } from "sonner";
import { t } from "@/i18n";

export async function copyClipboardText(text: string, copied?: () => void, failure?: string) {
	try {
		await navigator.clipboard.writeText(text);
	} catch {
		toast.error(failure ?? t("chat.copyFailed"));
		return;
	}
	copied?.();
}
