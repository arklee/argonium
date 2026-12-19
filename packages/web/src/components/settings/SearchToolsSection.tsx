import { useTranslation } from "react-i18next";
import { Group, Row } from "@/components/settings/parts";
import { Badge } from "@/components/ui/badge";
import { useSettings } from "@/stores/settings";

export function SearchToolsSection() {
	const { t } = useTranslation();
	const status = useSettings((s) => s.tools);
	if (!status) return null;
	return (
		<Group title={t("settings.tools.title")}>
			{status.tools.map(({ tool, path, state }) => (
				<Row
					key={tool}
					label={tool === "rg" ? "ripgrep (rg)" : "fd"}
					description={path && <span className="wrap-anywhere">{path}</span>}
				>
					<Badge variant={state === "ready" ? "secondary" : "outline"}>
						{state === "ready" ? t("settings.tools.badgeReady") : t("settings.tools.badgeMissing")}
					</Badge>
				</Row>
			))}
		</Group>
	);
}
