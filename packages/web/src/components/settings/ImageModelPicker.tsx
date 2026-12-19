import type { AiServiceChoice } from "@argonium/shared";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getClient } from "@/stores/app";
import { Choice, Row } from "./parts";

const defaultApiModel = "gpt-image-2.6-flare";
const presets = [
	defaultApiModel,
	"gpt-image-2.6-sunburst",
	"gpt-image-2.5-flare",
	"gpt-image-2.5-sunburst",
	"gpt-image-2",
	"gpt-image-1.5",
];
export function imageModelFor(choice: AiServiceChoice | undefined) {
	return choice?.image?.savedModel ?? (choice?.image?.route === "openai" ? defaultApiModel : "");
}

export function imageModelIds(choice: AiServiceChoice, listed: string[] = []) {
	return [...new Set([...presets, ...(choice.image?.route === "codex" ? ["gpt-image-2.5"] : []), ...listed])];
}

export function ImageModelPicker({
	choice,
	model,
	change,
}: {
	choice: AiServiceChoice;
	model: string;
	change: (id: string) => void;
}) {
	const { t } = useTranslation(undefined, { keyPrefix: "settings.aiServices" });
	const codex = choice.image?.route === "codex";
	const api = choice.image?.route === "openai";
	const [listed, setListed] = useState<string[]>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState(false);
	const [manual, setManual] = useState(() => !!model && !imageModelIds(choice).includes(model));
	const label = t(codex ? "requestedModel" : "modelId");
	const value = manual ? "__custom" : model || (codex ? "__auto" : "gpt-image-2");
	const options = [
		...(codex ? [{ value: "__auto", label: t("codexAuto") }] : []),
		...imageModelIds(choice, listed).map((id) => ({ value: id, label: listed?.includes(id) ? `✓ ${id}` : id })),
		{ value: "__custom", label: t("customImageModel") },
	];
	const refresh = async () => {
		setBusy(true);
		setError(false);
		try {
			const { models } = await getClient().request("aiServices.imageModels", { source: choice.id });
			setListed(models);
		} catch {
			setError(true);
		} finally {
			setBusy(false);
		}
	};
	return (
		<div className="border-t border-foreground/[0.06]">
			<Row responsive label={label}>
				<Choice
					ariaLabel={label}
					value={value}
					valueLabel={options.find((option) => option.value === value)?.label}
					options={options}
					onChange={(value) => {
						setManual(value === "__custom");
						change(value === "__custom" || value === "__auto" ? "" : value);
					}}
				/>
				{api && (
					<Button
						type="button"
						variant="ghost"
						size="icon-sm"
						disabled={busy || !choice.ready}
						title={t("loadModels")}
						aria-label={t("loadModels")}
						onClick={refresh}
					>
						<RefreshCw className={busy ? "animate-spin" : ""} />
					</Button>
				)}
			</Row>
			{manual && (
				<Input
					aria-label={t("customImageModel")}
					className="h-9"
					value={model}
					maxLength={200}
					required
					pattern=".*\S.*"
					autoComplete="off"
					spellCheck={false}
					placeholder={t("customImageModel")}
					onChange={(e) => change(e.target.value)}
				/>
			)}
			{api && (error || listed) && (
				<p role="status" className="mt-2 text-xs text-muted-foreground">
					{error ? t("modelsUnavailable") : listed?.length ? t("listedModels") : t("noImageModels")}
				</p>
			)}
		</div>
	);
}
