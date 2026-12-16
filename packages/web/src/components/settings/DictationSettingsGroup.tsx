import type {
	ArgonSettings,
	CustomTranscriptionSettings,
	StandaloneTranscriptionSource,
	TranscriptionServiceInfo,
	TranscriptionSource,
} from "@argonium/shared";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Choice, Group, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

type Setting = NonNullable<ArgonSettings["transcriptionSource"]>;
const BUILTIN_SOURCES: TranscriptionSource[] = ["chatgpt", "openai", "xai", "gemini"];
const STANDALONE_SOURCES: StandaloneTranscriptionSource[] = ["siliconflow", "zhipu", "groq", "custom"];

/** Voice dictation's speech-to-text source (decisions D38). Shown when the backend can transcribe. */
export function DictationSettingsGroup() {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const supported = connection?.status === "connected" && connection.capabilities.includes("audio.transcribe");
	const servicesSupported =
		connection?.status === "connected" && connection.capabilities.includes("audio.transcribe.services");
	const value: Setting = useSettings((s) => s.settings?.argon.transcriptionSource) ?? "auto";
	const customSettings = useSettings((s) => s.settings?.argon.transcriptionCustom);
	const updateArgon = useSettings((s) => s.updateArgon);
	const [status, setStatus] = useState<{ source?: TranscriptionSource; sources?: TranscriptionSource[] }>();
	const [services, setServices] = useState<TranscriptionServiceInfo[]>();

	const reloadServices = useCallback(async () => {
		if (!servicesSupported) {
			setServices(undefined);
			return [];
		}
		try {
			const r = await getClient().request("audio.services", {});
			setServices(r.services);
			return r.services;
		} catch {
			setServices([]);
			return [];
		}
	}, [servicesSupported]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: re-check after settings change
	useEffect(() => {
		if (!supported) {
			setStatus(undefined);
			setServices(undefined);
			return;
		}
		let live = true;
		const check = () => {
			void getClient()
				.request("audio.transcriptionStatus", {})
				.then((r) => live && setStatus(r))
				.catch(() => live && setStatus({}));
			if (servicesSupported) void reloadServices();
		};
		check();
		const off = getClient().onGlobalEvent((event) => {
			if (event.type === "providers_changed") check();
		});
		return () => {
			live = false;
			off();
		};
	}, [supported, servicesSupported, value, customSettings, reloadServices]);

	if (!supported) return null;
	// Older backends do not list sources: then only the one in use is known to work.
	const available = status?.sources ?? (status?.source ? [status.source] : []);
	const label = (source: TranscriptionSource) =>
		t(`settings.general.dictationSources.${source}`, { defaultValue: source });
	const description =
		status === undefined
			? t("settings.general.dictationDescription")
			: available.length === 0
				? t("settings.general.dictationNone")
				: status.source
					? t("settings.general.dictationUsing", { source: label(status.source) })
					: t("settings.general.dictationDescription");

	const selectedService = servicesSupported ? services?.find((s) => s.id === value) : undefined;
	const optionSources: TranscriptionSource[] = servicesSupported
		? [...BUILTIN_SOURCES, ...STANDALONE_SOURCES]
		: BUILTIN_SOURCES;

	return (
		<Group title={t("settings.general.dictation")}>
			<Row label={t("settings.general.dictationSource")} description={description}>
				<Choice
					ariaLabel={t("settings.general.dictationSource")}
					value={value}
					options={[
						{ value: "auto", label: t("settings.general.dictationAuto") },
						...optionSources.map((source) => {
							const isStandalone = STANDALONE_SOURCES.includes(source as StandaloneTranscriptionSource);
							const isAvailable = available.includes(source);
							return {
								value: source,
								label: isAvailable
									? label(source)
									: t("settings.general.dictationUnavailable", { source: label(source) }),
								// Keep standalone services selectable when servicesSupported so users can configure them below.
								disabled: !isAvailable && value !== source && !(servicesSupported && isStandalone),
							};
						}),
					]}
					onChange={(next) => void updateArgon({ transcriptionSource: next })}
				/>
			</Row>

			{selectedService?.id === "custom" && (
				<CustomEndpointRows
					customSettings={customSettings}
					onSave={(next) => updateArgon({ transcriptionCustom: next })}
				/>
			)}

			{selectedService && (
				<ServiceKeyRow key={selectedService.id} service={selectedService} onChanged={reloadServices} />
			)}
		</Group>
	);
}

function CustomEndpointRows({
	customSettings,
	onSave,
}: {
	customSettings?: CustomTranscriptionSettings;
	onSave: (next: CustomTranscriptionSettings) => Promise<void>;
}) {
	const { t } = useTranslation();
	const [baseUrl, setBaseUrl] = useState(customSettings?.baseUrl ?? "");
	const [model, setModel] = useState(customSettings?.model ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		setBaseUrl(customSettings?.baseUrl ?? "");
		setModel(customSettings?.model ?? "");
	}, [customSettings?.baseUrl, customSettings?.model]);

	const dirty = baseUrl.trim() !== (customSettings?.baseUrl ?? "") || model.trim() !== (customSettings?.model ?? "");

	const submit = async () => {
		setBusy(true);
		setError(undefined);
		try {
			await onSave({ baseUrl: baseUrl.trim(), model: model.trim() });
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const blockComposingEnter = (e: React.KeyboardEvent<HTMLInputElement>) => {
		if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
	};

	return (
		<>
			<Row
				label={t("settings.general.dictationCustomBaseUrl")}
				description={
					error ? (
						<span className="text-destructive">{error}</span>
					) : (
						t("settings.general.dictationCustomBaseUrlDescription")
					)
				}
			>
				<form
					className="flex items-center gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						void submit();
					}}
				>
					<Input
						type="url"
						autoComplete="off"
						spellCheck={false}
						value={baseUrl}
						onChange={(e) => setBaseUrl(e.target.value)}
						onKeyDown={blockComposingEnter}
						placeholder={t("settings.general.dictationCustomBaseUrlPlaceholder")}
						className="h-8 w-64"
						aria-label={t("settings.general.dictationCustomBaseUrl")}
					/>
					<Button type="submit" size="sm" disabled={busy || !dirty}>
						{t("common.save")}
					</Button>
				</form>
			</Row>
			<Row
				label={t("settings.general.dictationCustomModel")}
				description={t("settings.general.dictationCustomModelDescription")}
			>
				<form
					className="flex items-center gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						void submit();
					}}
				>
					<Input
						type="text"
						autoComplete="off"
						spellCheck={false}
						value={model}
						onChange={(e) => setModel(e.target.value)}
						onKeyDown={blockComposingEnter}
						placeholder={t("settings.general.dictationCustomModelPlaceholder")}
						className="h-8 w-64"
						aria-label={t("settings.general.dictationCustomModel")}
					/>
					<Button type="submit" size="sm" disabled={busy || !dirty}>
						{t("common.save")}
					</Button>
				</form>
			</Row>
		</>
	);
}

/** Write-only API key row: the backend never sends keys back, only whether one is set and where it comes from. */
function ServiceKeyRow({
	service,
	onChanged,
}: {
	service: TranscriptionServiceInfo;
	onChanged: () => Promise<TranscriptionServiceInfo[]>;
}) {
	const { t } = useTranslation();
	const hasKey = Boolean(service.keySource);
	const [editing, setEditing] = useState(!hasKey && !service.keyOptional);
	const [value, setValue] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	const setKey = async (key: string | null) => {
		setBusy(true);
		setError(undefined);
		try {
			await getClient().request("audio.setKey", { service: service.id, key });
			setValue("");
			const next = await onChanged();
			const updated = next.find((s) => s.id === service.id);
			setEditing(updated ? !updated.keySource && !updated.keyOptional : key === null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const modelHint = service.defaultModel
		? t("settings.general.dictationServiceModelHint", { model: service.defaultModel })
		: undefined;

	const description = error ? (
		<span className="text-destructive">{error}</span>
	) : service.keySource === "env" && !editing ? (
		t("settings.general.dictationServiceKeyEnv")
	) : (
		<>
			{service.keyOptional
				? t("settings.general.dictationServiceKeyOptionalDescription")
				: t("settings.general.dictationServiceKeyDescription")}
			{modelHint ? ` ${modelHint}` : ""}
			{service.signupUrl ? (
				<>
					{" "}
					<a href={service.signupUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
						{t("settings.general.dictationServiceKeySignup", { name: service.name })}
					</a>
				</>
			) : null}
		</>
	);

	const keyLabel = service.keyOptional
		? t("settings.general.dictationServiceKeyOptional", { name: service.name })
		: t("settings.general.dictationServiceKey", { name: service.name });

	return (
		<Row label={keyLabel} description={description}>
			{editing ? (
				<form
					className="flex items-center gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						if (value.trim()) void setKey(value.trim());
					}}
				>
					<Input
						type="password"
						autoComplete="off"
						spellCheck={false}
						value={value}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
						}}
						placeholder={t("settings.general.dictationServiceKeyPlaceholder")}
						className="h-8 w-56"
						aria-label={keyLabel}
					/>
					<Button type="submit" size="sm" disabled={busy || !value.trim()}>
						{t("common.save")}
					</Button>
					{(hasKey || service.keyOptional) && (
						<Button
							type="button"
							size="sm"
							variant="ghost"
							onClick={() => {
								setEditing(false);
								setValue("");
								setError(undefined);
							}}
						>
							{t("common.cancel")}
						</Button>
					)}
				</form>
			) : (
				<div className="flex items-center gap-2">
					{hasKey && (
						<span className="text-xs text-muted-foreground">{t("settings.general.dictationServiceKeySet")}</span>
					)}
					<Button size="sm" variant="outline" onClick={() => setEditing(true)}>
						{hasKey
							? t("settings.general.dictationServiceKeyReplace")
							: t("settings.general.dictationServiceKeySetButton")}
					</Button>
					{service.keySource === "stored" && (
						<Button size="sm" variant="ghost" disabled={busy} onClick={() => void setKey(null)}>
							{t("settings.general.dictationServiceKeyRemove")}
						</Button>
					)}
				</div>
			)}
		</Row>
	);
}
