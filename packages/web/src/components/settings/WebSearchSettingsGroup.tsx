import type { ModelInfo, WebSearchServiceInfo, WebSearchSettings } from "@argonium/shared";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ModelCombobox } from "@/components/ModelCombobox";
import { Choice, Group, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

/** Older backends don't send `webSearch`: offer every model then. */
const canSearch = (m: ModelInfo) => m.webSearch !== false;
type Mode = NonNullable<WebSearchSettings["mode"]>;

export function WebSearchSettingsGroup() {
	const { t } = useTranslation();
	const webSearch = useSettings((s) => s.settings?.argon.webSearch) ?? {};
	const updateArgon = useSettings((s) => s.updateArgon);
	const models = useApp((s) => s.models);
	const servicesSupported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("webSearch.services"),
	);
	const codexSupported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("webSearch.codex"),
	);
	// A setting from a newer client means nothing to a backend without the capability.
	const mode: Mode =
		(webSearch.mode === "service" && !servicesSupported) || (webSearch.mode === "codex" && !codexSupported)
			? "current"
			: (webSearch.mode ?? "current");
	const codexSignedIn = useCodexSignedIn(codexSupported && mode === "codex");
	const searchable = models.some(canSearch);
	const selected = webSearch.model
		? models.find((m) => m.provider === webSearch.model?.provider && m.id === webSearch.model?.id)
		: undefined;
	const show = useSettings((s) => s.setSection);
	const [services, setServices] = useState<WebSearchServiceInfo[]>();

	const reload = useCallback(async () => {
		try {
			const r = await getClient().request("webSearch.services", {});
			setServices(r.services);
			return r.services;
		} catch {
			setServices([]);
			return [];
		}
	}, []);
	useEffect(() => {
		if (servicesSupported) void reload();
		else setServices(undefined);
	}, [servicesSupported, reload]);

	const service = services?.find((s) => s.id === webSearch.service);

	const patchWebSearch = (patch: Partial<WebSearchSettings>) => {
		void updateArgon({ webSearch: { ...webSearch, ...patch } });
	};
	const pickMode = (next: Mode) => {
		// Pick the first service that already has a key, so switching to "service" works straight away.
		if (next === "service" && !service && services?.length) {
			const first = services.find((s) => s.configured) ?? services[0];
			patchWebSearch({ mode: next, service: first?.id });
		} else patchWebSearch({ mode: next });
	};

	const modes: { value: Mode; label: string }[] = [
		{ value: "current", label: t("settings.general.webSearchModeCurrent") },
		{ value: "model", label: t("settings.general.webSearchModeModel") },
		...(servicesSupported ? [{ value: "service" as const, label: t("settings.general.webSearchModeService") }] : []),
		...(codexSupported ? [{ value: "codex" as const, label: t("settings.general.webSearchModeCodex") }] : []),
	];

	return (
		<Group title={t("settings.general.webSearch")}>
			<Row
				label={t("settings.general.webSearchMode")}
				description={t(`settings.general.webSearchModeDescription.${mode}`)}
			>
				<Choice ariaLabel={t("settings.general.webSearchMode")} value={mode} options={modes} onChange={pickMode} />
			</Row>

			{mode === "model" && (
				<Row
					label={t("settings.general.webSearchModel")}
					description={
						selected?.webSearch === false
							? t("settings.general.webSearchModelUnsupported")
							: t("settings.general.webSearchModelDescription")
					}
				>
					{!searchable ? (
						<Button variant="outline" size="sm" onClick={() => show("accounts")}>
							{t("settings.general.connectProvider")}
						</Button>
					) : (
						<ModelCombobox
							value={webSearch.model}
							placeholder={t("settings.general.notSet")}
							onChange={(model) => patchWebSearch({ mode: "model", model })}
							manageProviders={false}
							filter={canSearch}
							className="max-w-64 border shadow-xs"
						/>
					)}
				</Row>
			)}

			{mode === "codex" && codexSignedIn === false && (
				<Row
					label={t("settings.general.webSearchCodexSignIn")}
					description={t("settings.general.webSearchCodexSignInDescription")}
				>
					<Button variant="outline" size="sm" onClick={() => show("accounts")}>
						{t("settings.general.connectProvider")}
					</Button>
				</Row>
			)}

			{mode === "service" && services && (
				<>
					<Row
						label={t("settings.general.webSearchService")}
						description={
							service && !service.capabilities.fetch
								? t("settings.general.webSearchServiceNoFetch")
								: t("settings.general.webSearchServiceDescription")
						}
					>
						<Choice
							ariaLabel={t("settings.general.webSearchService")}
							value={service?.id}
							placeholder={t("settings.general.notSet")}
							options={services.map((s) => ({
								value: s.id,
								label: s.configured ? s.name : t("settings.general.webSearchServiceNoKey", { name: s.name }),
							}))}
							onChange={(id) => patchWebSearch({ mode: "service", service: id })}
						/>
					</Row>
					{service && <ServiceKeyRow key={service.id} service={service} onChanged={reload} />}
				</>
			)}
		</Group>
	);
}

/** Whether the backend has a ChatGPT (openai-codex) sign-in; undefined while unknown. */
function useCodexSignedIn(enabled: boolean): boolean | undefined {
	const [signedIn, setSignedIn] = useState<boolean>();
	useEffect(() => {
		if (!enabled) {
			setSignedIn(undefined);
			return;
		}
		let active = true;
		const refresh = async () => {
			try {
				const res = await getClient().request("providers.list", {});
				if (active) setSignedIn(res.providers.some((p) => p.id === "openai-codex" && p.auth.configured));
			} catch {
				if (active) setSignedIn(undefined);
			}
		};
		void refresh();
		const off = getClient().onGlobalEvent((event) => {
			if (event.type === "providers_changed") void refresh();
		});
		return () => {
			active = false;
			off();
		};
	}, [enabled]);
	return signedIn;
}

/** Write-only API key: the backend never sends keys back, only whether one is set and where it comes from. */
function ServiceKeyRow({
	service,
	onChanged,
}: {
	service: WebSearchServiceInfo;
	onChanged: () => Promise<WebSearchServiceInfo[]>;
}) {
	const { t } = useTranslation();
	const [editing, setEditing] = useState(!service.configured);
	const [value, setValue] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	const setKey = async (key: string | null) => {
		setBusy(true);
		setError(undefined);
		try {
			await getClient().request("webSearch.setKey", { service: service.id, key });
			setValue("");
			const next = await onChanged();
			const updated = next.find((s) => s.id === service.id);
			setEditing(updated ? !updated.configured : key === null);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	};

	const description = error ? (
		<span className="text-destructive">{error}</span>
	) : service.keySource === "env" && !editing ? (
		t("settings.general.webSearchKeyEnv")
	) : service.signupUrl ? (
		<>
			{t("settings.general.webSearchKeyDescription")}{" "}
			<a href={service.signupUrl} target="_blank" rel="noreferrer" className="underline underline-offset-2">
				{t("settings.general.webSearchKeySignup", { name: service.name })}
			</a>
		</>
	) : (
		t("settings.general.webSearchKeyDescription")
	);

	return (
		<Row label={t("settings.general.webSearchKey", { name: service.name })} description={description}>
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
						placeholder={t("settings.general.webSearchKeyPlaceholder")}
						className="h-8 w-56"
						aria-label={t("settings.general.webSearchKey", { name: service.name })}
					/>
					<Button type="submit" size="sm" disabled={busy || !value.trim()}>
						{t("common.save")}
					</Button>
					{service.configured && (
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
					<span className="text-xs text-muted-foreground">{t("settings.general.webSearchKeySet")}</span>
					<Button size="sm" variant="outline" onClick={() => setEditing(true)}>
						{t("settings.general.webSearchKeyReplace")}
					</Button>
					{service.keySource === "stored" && (
						<Button size="sm" variant="ghost" disabled={busy} onClick={() => void setKey(null)}>
							{t("settings.general.webSearchKeyRemove")}
						</Button>
					)}
				</div>
			)}
		</Row>
	);
}
