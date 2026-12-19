import { AudioLines, ChevronRight, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import type { VoiceRoute } from "@/lib/live-route";
import type { VoiceSource } from "@/lib/live-voice";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { openSettings } from "@/stores/settings";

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
	if (setup.failed)
		return (
			<Button variant="outline" type="button" onClick={setup.retry}>
				{t("retry")}
			</Button>
		);
	if (!sources) return <Loader2 className="size-4 animate-spin" />;
	if (!sources.length)
		return (
			<div className="space-y-2">
				<p className="text-muted-foreground">{t("empty")}</p>
				<Button type="button" variant="outline" onClick={() => openSettings("accounts")}>
					{t("accounts")}
				</Button>
			</div>
		);
	return (
		<div className="space-y-3 text-[13px]">
			<label className="block space-y-1">
				<span className="text-xs text-muted-foreground">{t("provider")}</span>
				<select
					value={source?.id ?? ""}
					onChange={(e) => update({ source: e.target.value })}
					className="w-full truncate rounded-lg border bg-background px-2 py-2"
				>
					{!source && (
						<option value="" disabled>
							{t("missing")}
						</option>
					)}
					{sources.map((x) => (
						<option key={x.id} value={x.id}>
							{x.id === "qwen-voice" ? t("qwen") : x.id === "doubao-voice" ? t("doubao") : x.name} · {x.model}
						</option>
					))}
				</select>
			</label>

			<label className="flex items-center justify-between gap-2">
				{t("mic")}
				<select
					className="max-w-48 truncate rounded-lg border bg-background px-2 py-1"
					value={prefs.device}
					onChange={(e) => update({ device: e.target.value })}
				>
					<option value="">{t("system")}</option>
					{prefs.device && !devices.some((d) => d.deviceId === prefs.device) && (
						<option value={prefs.device} disabled>
							{t("missingMic")}
						</option>
					)}
					{devices.map((d) => (
						<option key={d.deviceId} value={d.deviceId}>
							{d.label}
						</option>
					))}
				</select>
			</label>
			<div>
				<div className="flex rounded-lg bg-muted p-1">
					{(["chat", "confirm", "auto"] as const).map((mode) => (
						<button
							key={mode}
							type="button"
							aria-pressed={prefs.mode === mode}
							className={cn(
								"min-h-7 flex-1 rounded-md px-1 text-xs font-medium",
								prefs.mode === mode ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
							)}
							onClick={() => update({ mode })}
						>
							{t(mode)}
						</button>
					))}
				</div>
				<p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t(`${prefs.mode}Hint` as const)}</p>
			</div>
			<div className="flex items-center justify-between">
				{t("captions")}
				<Switch
					aria-label={t("captions")}
					checked={prefs.captions}
					onCheckedChange={(captions) => update({ captions })}
				/>
			</div>
			{source?.transport === "webrtc" && source.gatewayOpus && (
				<details>
					<summary className="cursor-pointer text-xs text-muted-foreground">{t("advanced")}</summary>
					<label className="mt-2 flex items-center justify-between gap-2">
						{t("route")}
						<select
							className="max-w-48 truncate rounded-lg border bg-background px-2 py-1"
							value={prefs.route}
							onChange={(e) => update({ route: e.target.value as VoiceRoute })}
						>
							<option value="auto">{t("routeAuto")}</option>
							<option value="direct">{t("routeDirect")}</option>
							<option value="gateway">{t("routeGateway")}</option>
						</select>
					</label>
					<p className="mt-2 text-xs leading-relaxed text-muted-foreground">{t("routeHint")}</p>
				</details>
			)}
		</div>
	);
}
export function VoiceSettings({ configureVoice }: { configureVoice: () => void }) {
	const { t } = useTranslation(undefined, { keyPrefix: "liveVoice" });
	const [open, setOpen] = useState(false);
	const setup = useVoiceSetup(open);
	return (
		<section className="py-1">
			<button
				type="button"
				className="flex w-full items-center gap-3 rounded-lg py-3 text-left hover:bg-foreground/[0.025]"
				aria-expanded={open}
				onClick={() => setOpen(!open)}
			>
				<AudioLines className="size-[18px] text-muted-foreground" />
				<span className="min-w-0 flex-1">
					<span className="text-sm font-medium">{t("start")}</span>
					<span className="mt-0.5 block text-[13px] text-muted-foreground">{t("settingsHint")}</span>
				</span>
				<ChevronRight className={cn("size-4 text-muted-foreground", open && "rotate-90")} />
			</button>
			{open && (
				<div className="mb-4 space-y-3 rounded-xl bg-foreground/[0.035] p-4">
					<VoicePreferences setup={setup} />
					<button
						type="button"
						className="text-left text-xs text-muted-foreground hover:text-foreground underline underline-offset-4"
						onClick={configureVoice}
					>
						{t("cnSetup")}
					</button>
					<p className="text-xs text-muted-foreground">{t("saved")}</p>
					<p className="text-xs text-muted-foreground">{t("notice")}</p>
				</div>
			)}
		</section>
	);
}
