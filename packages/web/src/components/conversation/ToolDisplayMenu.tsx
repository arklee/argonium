import { Check, ListFilter } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { levels, setToolLevel, useToolLevel } from "@/lib/transcript/tool-level";

export function ToolDisplayMenu() {
	const { t } = useTranslation();
	const current = useToolLevel();
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant="ghost" size="icon-sm" title={t("tools.display")} aria-label={t("tools.display")}>
					<ListFilter />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuLabel>{t("tools.detailLevel")}</DropdownMenuLabel>
				{levels.map((level) => (
					<DropdownMenuItem key={level} onSelect={() => setToolLevel(level)}>
						{t(`tools.${level}`)}
						{current === level && <Check className="ml-auto size-3.5 text-primary" />}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
