import { ExternalLink } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { openWebLink, webDestination } from "@/lib/external-links";

export function SignInLink({ url, showHost }: { url: string; showHost?: boolean }) {
	const { t } = useTranslation();
	const [opening, setOpening] = useState(false);
	const destination = webDestination(url);
	if (!destination) return <span role="alert">{t("common.invalidSignInLink")}</span>;
	return (
		<Button size="sm" asChild>
			<a
				href={url}
				target="_blank"
				rel="noopener noreferrer"
				onClick={(event) => {
					if (!window.argonDesktop?.openExternal || event.defaultPrevented) return;
					event.preventDefault();
					if (opening) return;
					setOpening(true);
					void openWebLink(url, "sign-in").finally(() => setOpening(false));
				}}
			>
				<ExternalLink />
				{showHost ? t("settings.accounts.openHost", { host: destination.host }) : t("common.openSignIn")}
			</a>
		</Button>
	);
}
