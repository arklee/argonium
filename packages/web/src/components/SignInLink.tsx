import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { copyClipboardText } from "@/lib/clipboard";

export function SignInLink({ url, showHost }: { url: string; showHost?: boolean }) {
	const { t } = useTranslation();
	const [opening, setOpening] = useState(false);
	let destination: URL;
	try {
		destination = new URL(url);
		if (!["http:", "https:"].includes(destination.protocol)) throw new Error();
	} catch {
		return <span role="alert">{t("common.invalidSignInLink")}</span>;
	}
	return (
		<Button size="sm" asChild>
			<a
				href={url}
				target="_blank"
				rel="noopener noreferrer"
				onClick={(event) => {
					const open = window.argonDesktop?.openExternal;
					if (!open || event.defaultPrevented) return;
					// Prevent the opener plugin's window listener from launching a second tab.
					event.preventDefault();
					if (opening) return;
					setOpening(true);
					void open(url)
						.catch(() => {
							// Never display or log OAuth parameters in an error.
							toast.error(t("common.browserFailed"), {
								action: { label: t("common.copySignInLink"), onClick: () => void copyClipboardText(url) },
							});
						})
						.finally(() => setOpening(false));
				}}
			>
				<ExternalLink />
				{showHost ? t("settings.accounts.openHost", { host: destination.host }) : t("common.openSignIn")}
			</a>
		</Button>
	);
}
