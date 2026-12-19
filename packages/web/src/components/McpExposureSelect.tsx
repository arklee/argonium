import type { McpExposure } from "@argonium/shared";
import { useTranslation } from "react-i18next";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

const EXPOSURES = ["deferred", "direct", "hidden"] as const satisfies readonly McpExposure[];

export function McpExposureSelect({
	value,
	onChange,
	disabled,
}: {
	value: McpExposure;
	onChange(value: McpExposure): void;
	disabled: boolean;
}) {
	const { t } = useTranslation();
	const exposure = value === "direct" || value === "hidden" ? value : "deferred";
	return (
		<Select value={exposure} onValueChange={(v) => onChange(v as McpExposure)} disabled={disabled}>
			<SelectTrigger size="sm" className="h-7 text-xs" title={t("mcp.exposure")} aria-label={t("mcp.exposure")}>
				<SelectValue>{t(`mcp.exposureOptions.${exposure}.label`)}</SelectValue>
			</SelectTrigger>
			<SelectContent position="popper" align="end" className="max-w-[min(22rem,90vw)]">
				{EXPOSURES.map((e) => (
					<SelectItem key={e} value={e}>
						<div>
							<div>{t(`mcp.exposureOptions.${e}.label`)}</div>
							<div className="text-xs text-muted-foreground">{t(`mcp.exposureOptions.${e}.description`)}</div>
						</div>
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
