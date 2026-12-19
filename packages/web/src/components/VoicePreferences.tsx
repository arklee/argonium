import { ArrowDownRight, AudioLines, ChevronRight, Info, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Choice, Row } from "@/components/settings/parts";
import { ServiceRow } from "@/components/settings/ServiceRow";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Switch } from "@/components/ui/switch";
import type { VoiceRoute } from "@/lib/live-route";
import type { VoiceSource } from "@/lib/live-voice";
import { getClient, useApp } from "@/stores/app";
import { canManageProviders, openSettings } from "@/stores/settings";

type Preferences = {
	route: VoiceRoute;
	source: string;
	mode: "chat" | "confirm" | "auto";
	captions: boolean;
	device: string;
};
function read(key: string): Preferences {
	const defaults: Preferences = { route: "auto", source: "", mode: "auto", captions: true, device: "" };
	try {
		const v = JSON.parse(localStorage.getItem(key) ?? "{}");
		return {
			route: v.route === "direct" || v.route === "gateway" ? v.route : "auto",
			source: typeof v.source === "string" ? v.source : "",
			mode: ["chat", "confirm", "auto"].includes(v.mode) ? v.mode : defaults.mode,
			captions: v.captions !== false,
			device: typeof v.device === "string" ? v.device : "",
		};
	} catch {
		return defaults;
	}
}
export function useVoiceSetup(open: boolean, listDevices = true) {
	const env = useApp((s) => s.environment?.id);
	const connection = useApp((s) => s.connection);
	const key = `argonium.voice.v1.${env}`;
	const [prefs, set] = useState(() => read(key));
	const [sources, setSources] = useState<VoiceSource[]>();
	const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
	const [failed, setFailed] = useState(false);
	const retry = useRef<() => void>(() => {});
	useEffect(() => {
		if (!open || connection?.status !== "connected") return;
		set(read(key));
		setSources(undefined);
		const client = getClient();
		let revision = 0;
		const refresh = async () => {
			const id = ++revision;
			setFailed(false);
			try {
				const list = await client.request("audio.liveSources", {});
				if (id === revision) setSources(list);
			} catch {
				if (id === revision) setFailed(true);
			}
		};
		retry.current = refresh;
		void refresh();
		const devices = async () => {
			const items = await navigator.mediaDevices?.enumerateDevices?.().catch(() => []);
			if (!closed)
				setDevices(
					items?.filter((x) => x.kind === "audioinput" && x.deviceId && x.label && x.deviceId !== "default") ?? [],
				);
		};
		let closed = false;
		if (listDevices) {
			void devices();
			navigator.mediaDevices?.addEventListener("devicechange", devices);
		}
		const reload = () => set(read(key));
		window.addEventListener("argonium:voice-settings", reload);
		window.addEventListener("storage", reload);
		const off = client.onGlobalEvent((e) => {
			if (e.type === "providers_changed" || e.type === "ai_services_changed") void refresh();
		});
		return () => {
			closed = true;
			window.removeEventListener("argonium:voice-settings", reload);
			window.removeEventListener("storage", reload);
			revision++;
			off();
			navigator.mediaDevices?.removeEventListener("devicechange", devices);
		};
	}, [key, connection, open, listDevices]);
	const source = prefs.source
		? sources?.find((x) => x.id === prefs.source)
		: sources?.length === 1
			? sources[0]
			: undefined;
	function update(patch: Partial<Preferences>) {
		const next = { ...prefs, ...patch };
		set(next);
		try {
			localStorage.setItem(key, JSON.stringify(next));
			window.dispatchEvent(new Event("argonium:voice-settings"));
		} catch {
			/* Session-only preferences in private windows. */
		}
	}
	return { prefs, sources, source, devices, update, failed, retry: () => retry.current() };
}
function VoicePreferences({ setup }: { setup: ReturnType<typeof useVoiceSetup> }) {
	const { t } = useTranslation(undefined, { keyPrefix: "liveVoice" });
	const { prefs, sources, source, devices, update } = setup;
	const canManage = useApp((s) => canManageProviders(s.connection));
	if (setup.failed)
		return (
			<Button className="my-3" variant="outline" type="button" onClick={setup.retry}>
				{t("retry")}
			</Button>
		);
	if (!sources) return <Loader2 className="my-3 size-4 animate-spin" />;
	if (!sources.length)
		return (
			<div className="flex flex-wrap items-center justify-between gap-2 py-3">
				<p className="text-muted-foreground">{t("empty")}</p>
				{canManage && (
					<Button type="button" variant="outline" onClick={() => openSettings("accounts")}>
						{t("accounts")}
					</Button>
				)}
			</div>
		);
	const provider = (x: VoiceSource) =>
		x.id === "qwen-voice" ? t("qwen") : x.id === "doubao-voice" ? t("doubao") : x.name;
	const microphones = devices.map((d) => ({ value: d.deviceId, label: d.label }));
	const missingDevice = prefs.device && !devices.some((d) => d.deviceId === prefs.device);
	return (
		<div className="divide-y divide-foreground/[0.06]">
			<Row
				responsive
				label={t("provider")}
				description={source && <span className="wrap-anywhere">{provider(source)}</span>}
			>
				<Choice
					ariaLabel={t("provider")}
					value={source?.id ?? ""}
					valueLabel={source?.model}
					placeholder={t("missing")}
					options={sources.map((x) => ({ value: x.id, label: `${provider(x)} · ${x.model}` }))}
					onChange={(source) => update({ source })}
				/>
			</Row>
			<Row responsive label={t("mic")} description={!devices.length && t("micHint")}>
				<Choice
					ariaLabel={t("mic")}
					value={prefs.device || "default"}
					options={[
						{ value: "default", label: t("system") },
						...(missingDevice ? [{ value: prefs.device, label: t("missingMic"), disabled: true }] : []),
						...microphones,
					]}
					onChange={(device) => update({ device: device === "default" ? "" : device })}
				/>
			</Row>
			<Row responsive label={t("mode")} description={t(`${prefs.mode}Hint` as const)}>
				<Choice<Preferences["mode"]>
					ariaLabel={t("mode")}
					value={prefs.mode}
					options={(["chat", "confirm", "auto"] as const).map((value) => ({ value, label: t(value) }))}
					onChange={(mode) => update({ mode })}
				/>
			</Row>
			<Row responsive label={t("captions")}>
				<Switch
					aria-label={t("captions")}
					checked={prefs.captions}
					onCheckedChange={(captions) => update({ captions })}
				/>
			</Row>
		</div>
	);
}
export function VoiceSettings({ configureVoice }: { configureVoice: () => void }) {
	const { t } = useTranslation(undefined, { keyPrefix: "liveVoice" });
	const [open, setOpen] = useState(false);
	const setup = useVoiceSetup(open);
	const { source, prefs, update } = setup;
	const advanced = !setup.failed && source?.transport === "webrtc" && source.gatewayOpus;
	return (
		<ServiceRow
			icon={AudioLines}
			title={t("start")}
			summary={t(open ? "saved" : "settingsHint")}
			open={open}
			onOpenChange={setOpen}
		>
			<VoicePreferences setup={setup} />
			<Collapsible className="border-t border-foreground/[0.06]">
				<div className="flex flex-wrap items-center justify-between gap-x-3 py-2">
					{advanced && (
						<CollapsibleTrigger className="group flex items-center gap-1.5 rounded-md py-2 text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50">
							<ChevronRight className="size-3.5 motion-safe:transition-transform group-data-[state=open]:rotate-90" />
							{t("advanced")}
						</CollapsibleTrigger>
					)}
					<Button
						type="button"
						variant="link"
						size="sm"
						className="h-auto min-h-8 shrink px-0 text-left whitespace-normal"
						onClick={configureVoice}
					>
						{t("cnSetup")}
						<ArrowDownRight />
					</Button>
				</div>
				{advanced && (
					<CollapsibleContent>
						<Row responsive label={t("route")} description={t("routeHint")}>
							<Choice<VoiceRoute>
								ariaLabel={t("route")}
								value={prefs.route}
								options={[
									{ value: "auto", label: t("routeAuto") },
									{ value: "direct", label: t("routeDirect") },
									{ value: "gateway", label: t("routeGateway") },
								]}
								onChange={(route) => update({ route })}
							/>
						</Row>
					</CollapsibleContent>
				)}
			</Collapsible>
			<p className="flex gap-2 text-[13px] leading-5 text-muted-foreground">
				<Info className="mt-0.5 size-3.5 shrink-0" />
				{t("notice")}
			</p>
		</ServiceRow>
	);
}
