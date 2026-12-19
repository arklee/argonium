import type { AiServiceChoice } from "@argonium/shared";
import { RefreshCw } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getClient } from "@/stores/app";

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
	const [manual, setManual] = useState(!!model && !presets.includes(model) && !(codex && model === "gpt-image-2.5"));
	const options = [...new Set([...presets, ...(codex ? ["gpt-image-2.5"] : []), ...(listed ?? [])])];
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
		<div className="space-y-2">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<label htmlFor="image-request-model">{t(codex ? "requestedModel" : "modelId")}</label>
				<div className="flex min-w-0 items-center gap-1">
					<select
						id="image-request-model"
						className="h-9 min-w-0 max-w-64 truncate rounded-lg border bg-background px-2 text-[13px]"
						value={manual ? "__custom" : model || (codex ? "" : "gpt-image-2")}
						onChange={(e) => {
							const custom = e.target.value === "__custom";
							setManual(custom);
							change(custom ? "" : e.target.value);
						}}
					>
						{codex && <option value="">{t("codexAuto")}</option>}
						{options.map((id) => (
							<option key={id} value={id}>
								{listed?.includes(id) ? "✓ " : ""}
								{id}
							</option>
						))}
						<option value="__custom">{t("customImageModel")}</option>
					</select>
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
				</div>
			</div>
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
				<p role="status" className="text-xs text-muted-foreground">
					{error ? t("modelsUnavailable") : listed?.length ? t("listedModels") : t("noImageModels")}
				</p>
			)}
		</div>
	);
}
