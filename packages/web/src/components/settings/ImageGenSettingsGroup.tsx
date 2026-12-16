import type { ImageGenProvider, ImageGenSettings } from "@argonium/shared";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Choice, Group, Row } from "@/components/settings/parts";
import { Input } from "@/components/ui/input";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

// Fixed presets; API-compatible providers may expose additional model aliases.
const IMAGE_GEN_MODELS = [
	"gpt-image-2.6-flare",
	"gpt-image-2.6-sunburst",
	"gpt-image-2.6",
	"gpt-image-2.5-flare",
	"gpt-image-2.5-sunburst",
	"gpt-image-2",
] as const;
const CUSTOM_MODEL = "__custom__";

export function ImageGenSettingsGroup() {
	const { t } = useTranslation();
	const connected = useApp((s) => s.connection?.status === "connected");
	const imageGen = useSettings((s) => s.settings?.argon.imageGen) ?? {};
	const updateArgon = useSettings((s) => s.updateArgon);
	const [configured, setConfigured] = useState<{ codex: boolean; openai: boolean }>();
	const [editingCustom, setEditingCustom] = useState(false);
	const [customDraft, setCustomDraft] = useState("");

	const refreshProviders = useCallback(async () => {
		if (!connected) {
			setConfigured(undefined);
			return;
		}
		try {
			const res = await getClient().request("providers.list", {});
			const codex = res.providers.some((p) => p.id === "openai-codex" && p.auth.configured);
			const openai = res.providers.some((p) => p.id === "openai" && p.auth.configured);
			setConfigured({ codex, openai });
		} catch {
			setConfigured(undefined);
		}
	}, [connected]);

	useEffect(() => {
		if (!connected) {
			setConfigured(undefined);
			return;
		}
		void refreshProviders();
		return getClient().onGlobalEvent((event) => {
			if (event.type === "providers_changed") void refreshProviders();
		});
	}, [connected, refreshProviders]);

	const provider: ImageGenProvider = imageGen.provider ?? "auto";
	const model = imageGen.model?.trim() || "gpt-image-2";
	const codexOnly = provider === "openai-codex";
	const customModel = editingCustom || !IMAGE_GEN_MODELS.some((id) => id === model);

	useEffect(() => {
		setCustomDraft(model);
	}, [model]);

	const patchImageGen = (patch: Partial<ImageGenSettings>) => {
		void updateArgon({ imageGen: { ...imageGen, ...patch } });
	};

	const withStatus = (label: string, ok: boolean | undefined) =>
		ok === false ? `${label} (${t("settings.general.imageGenNotConfigured")})` : label;

	const modelOptions = [
		...IMAGE_GEN_MODELS.map((id) => ({ value: id, label: id })),
		{ value: CUSTOM_MODEL, label: t("settings.general.imageGenModelCustom") },
	];

	const saveCustomModel = () => {
		const next = customDraft.trim();
		if (next) {
			if (next !== model) patchImageGen({ model: next });
			setCustomDraft(next);
		} else {
			setCustomDraft(model);
		}
	};

	return (
		<Group title={t("settings.general.imageGen")}>
			<Row
				label={t("settings.general.imageGenProvider")}
				description={t("settings.general.imageGenProviderDescription")}
			>
				<Choice
					ariaLabel={t("settings.general.imageGenProvider")}
					value={provider}
					options={[
						{ value: "auto", label: t("settings.general.imageGenAuto") },
						{ value: "openai-codex", label: withStatus(t("settings.general.imageGenCodex"), configured?.codex) },
						{ value: "openai", label: withStatus(t("settings.general.imageGenOpenAi"), configured?.openai) },
					]}
					onChange={(next) => patchImageGen({ provider: next })}
				/>
			</Row>
			<Row
				label={t("settings.general.imageGenModel")}
				description={
					codexOnly ? t("settings.general.imageGenModelCodexHint") : t("settings.general.imageGenModelDescription")
				}
			>
				<div className="flex flex-col items-end gap-2">
					<Choice
						ariaLabel={t("settings.general.imageGenModel")}
						value={codexOnly ? "gpt-image-2" : customModel ? CUSTOM_MODEL : model}
						disabled={codexOnly}
						options={modelOptions}
						onChange={(next) => {
							setEditingCustom(next === CUSTOM_MODEL);
							if (next === CUSTOM_MODEL) setCustomDraft(model);
							else patchImageGen({ model: next });
						}}
					/>
					{!codexOnly && customModel && (
						<Input
							className="h-8 w-60"
							aria-label={t("settings.general.imageGenModelCustomId")}
							placeholder={t("settings.general.imageGenModelCustomId")}
							value={customDraft}
							onChange={(event) => setCustomDraft(event.target.value)}
							onBlur={saveCustomModel}
							onKeyDown={(event) => {
								if (event.key === "Enter" && !event.nativeEvent.isComposing) {
									event.preventDefault();
									event.currentTarget.blur();
								}
							}}
						/>
					)}
				</div>
			</Row>
		</Group>
	);
}
