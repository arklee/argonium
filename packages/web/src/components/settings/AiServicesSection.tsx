import type { AiServiceChange, AiServiceChoice, AiServiceInfo, AiServiceKind } from "@argonium/shared";
import { ChevronRight, Globe, ImageIcon, Mic } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { VoiceSettings } from "@/components/VoicePreferences";
import { type Dictation, dictationHint, startDictation } from "@/lib/dictation";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { ImageModelPicker, imageModelFor } from "./ImageModelPicker";
import { SkydiveSection } from "./SkydiveSection";

const icons = { search: Globe, voice: Mic, image: ImageIcon };
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function AiServicesSection() {
	const { t } = useTranslation();
	const [services, set] = useState<AiServiceInfo[]>();
	const [error, fail] = useState("");
	const [open, expand] = useState<AiServiceKind>();
	const connection = useApp((s) => s.connection);
	useEffect(() => {
		const client = getClient();
		let revision = 0;
		const load = async () => {
			const request = ++revision;
			try {
				const result = await client.request("aiServices.list", {});
				if (request === revision) {
					set(result.services);
					fail("");
				}
			} catch (e) {
				if (request === revision) fail(message(e));
			}
		};
		if (connection?.status === "connected") void load();
		const off = client.onGlobalEvent((e) => {
			if (e.type === "ai_services_changed" || e.type === "providers_changed") void load();
		});
		return () => {
			revision++;
			off();
		};
	}, [connection]);
	if (error)
		return (
			<p role="alert" className="text-sm text-destructive">
				{error}
			</p>
		);
	if (!services) return <p className="text-sm text-muted-foreground">{t("settings.aiServices.load")}</p>;
	return (
		<div className="divide-y divide-foreground/[0.08]">
			{connection?.status === "connected" && connection.capabilities.includes("audio.live") && (
				<VoiceSettings configureVoice={() => expand("voice")} />
			)}
			{connection?.status === "connected" && connection.capabilities.includes("skydive.offer") && (
				<SkydiveSection
					accounts={services.find((s) => s.kind === "voice")?.choices.filter((c) => c.ready && c.codexOAuth) ?? []}
				/>
			)}
			{services.map((s) => (
				<Service
					key={JSON.stringify([s.kind, s.source, s.model, s.enabled, s.baseUrl])}
					info={s}
					open={open === s.kind}
					expand={(v) => expand(v ? s.kind : undefined)}
					update={set}
				/>
			))}
		</div>
	);
}

function Service({
	info,
	open,
	expand,
	update,
}: {
	info: AiServiceInfo;
	open: boolean;
	expand: (v: boolean) => void;
	update: (s: AiServiceInfo[]) => void;
}) {
	const { t } = useTranslation(undefined, { keyPrefix: "settings.aiServices" });
	const { t: common } = useTranslation();
	const { kind, choices } = info;
	const active = useApp((s) => (s.activeSessionId ? s.sessionStates[s.activeSessionId]?.model : undefined));
	const preferred = useSettings((s) => s.settings?.pi.defaultModel);
	const current = active ?? preferred;
	const [workspace, setWorkspace] = useState<string>();
	const [source, select] = useState(info.source);
	const [model, setModel] = useState(info.model ?? "");
	const [pickerVersion, resetPicker] = useState(0);
	const [baseUrl, setUrl] = useState(info.baseUrl ?? "");
	const [key, setKey] = useState("");
	const [busy, setBusy] = useState(false);
	const [enable, wantEnable] = useState(false);
	const [notice, notify] = useState<{ text: string; error?: boolean }>();
	const selected = choices.find((c) => c.id === source);
	const saved = choices.find((c) => c.id === info.source);
	const resolve = (c?: AiServiceChoice) =>
		c?.type === "current" && current
			? choices.find((x) => x.modelRef?.provider === current.provider && x.modelRef.id === current.id)
			: c;
	const effective = resolve(saved);
	const Icon = icons[kind];
	const label = (c: AiServiceChoice) =>
		c.type === "current" || c.type === "custom"
			? t(c.type)
			: c.id === "qwen-voice"
				? t("qwenVoice")
				: c.id === "doubao-voice"
					? t("doubaoVoice")
					: c.id === "zhipu" || c.id === "bocha" || c.id === "siliconflow"
						? t(c.id)
						: c.name;
	const status = !info.enabled
		? t("off")
		: effective?.ready
			? t("ready")
			: saved?.type === "service"
				? t("keyMissing")
				: t("missing");
	const summary = saved
		? [
				label(saved),
				saved.type === "current" && effective?.type === "model"
					? effective.name
					: kind === "image"
						? saved.image?.route === "codex"
							? info.model
								? t("requestedImage", { id: info.model })
								: t("codexAuto")
							: saved.fixedModel || info.model || "gpt-image-2"
						: undefined,
			]
				.filter(Boolean)
				.join(" · ")
		: info.source
			? t("unavailable")
			: t("noSource");
	const qwen = source === "qwen-voice";
	const workspaceId = workspace ?? selected?.workspaceId ?? "";
	const workspaceChanged = qwen && workspaceId.trim() !== (selected?.workspaceId ?? "");
	const custom = selected?.type === "custom";
	const urlChanged = custom && baseUrl.trim() !== (selected.custom?.baseUrl ?? info.baseUrl ?? "");
	const dirty =
		workspaceChanged || enable || source !== info.source || model !== (info.model ?? "") || urlChanged || !!key.trim();
	const config: AiServiceChange = {
		kind,
		source,
		enabled: info.enabled || enable,
		model: model.trim() || undefined,
		baseUrl: custom ? baseUrl : undefined,
		key: key.trim() || undefined,
		workspaceId: workspaceChanged ? workspaceId.trim() : undefined,
	};
	const reset = () => {
		select(info.source);
		resetPicker((v) => v + 1);
		setKey("");
		setWorkspace(undefined);
		setModel(info.model ?? "");
		setUrl(info.baseUrl ?? "");
		wantEnable(false);
		notify(undefined);
	};
	const request = async (change?: AiServiceChange) => {
		setBusy(true);
		notify(undefined);
		try {
			if (change) {
				const result = await getClient().request("aiServices.save", change);
				reset();
				update(result.services);
				if (change.credentialsOnly) notify({ text: t("voiceSaved") });
			} else {
				await getClient().request("aiServices.check", { kind, model: current });
				notify({ text: t("ok") });
			}
		} catch (e) {
			expand(true);
			notify({ text: message(e), error: true });
		} finally {
			setBusy(false);
		}
	};
	function toggle(on: boolean) {
		if (on && (!effective?.ready || dirty)) {
			wantEnable(true);
			expand(true);
			return;
		}
		void request({ kind, enabled: on, source: info.source, model: info.model, baseUrl: info.baseUrl });
	}
	const needsKey =
		(qwen && !workspaceId.trim()) || (selected?.type === "service" && !selected.keySource && !key.trim());
	const hint =
		kind === "voice"
			? t("mic")
			: kind === "image"
				? selected?.image?.route === "codex"
					? t("codexImageHint")
					: t("pic")
				: resolve(selected)?.type === "current"
					? t("auto")
					: resolve(selected)?.fetch
						? t("fetch")
						: t("only");
	return (
		<section className="@container">
			<div className="flex items-center gap-3 py-1">
				<button
					type="button"
					aria-expanded={open}
					className="flex min-w-0 flex-1 items-center gap-3 rounded-lg py-3 text-left hover:bg-foreground/[0.025]"
					onClick={() => {
						if (open) reset();
						expand(!open);
					}}
				>
					<Icon className="size-[18px] shrink-0 text-muted-foreground" />
					<span className="min-w-0 flex-1">
						<span className="text-sm font-medium">{t(kind)}</span>
						<span className="mt-0.5 block truncate text-[13px] text-muted-foreground" title={summary}>
							{summary}
						</span>
					</span>
					<span
						className={cn(
							"shrink-0 text-xs text-muted-foreground",
							info.enabled &&
								(effective?.ready ? "text-emerald-700 dark:text-emerald-400" : "text-amber-700 dark:text-amber-400"),
						)}
					>
						{status}
					</span>
					<ChevronRight
						className={cn("size-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")}
					/>
				</button>
				<Switch aria-label={t(kind)} checked={info.enabled} disabled={busy} onCheckedChange={toggle} />
			</div>
			{open && (
				<form
					className="mb-4 space-y-3 rounded-xl bg-foreground/[0.035] p-4 text-[13px]"
					onSubmit={(e) => {
						e.preventDefault();
						if (dirty && !busy && selected && !needsKey) void request(config);
					}}
				>
					<label className="flex flex-col gap-2 @sm:flex-row @sm:items-center @sm:justify-between">
						{t("source")}
						<select
							aria-label={t("source")}
							className="h-9 w-full min-w-0 rounded-lg border bg-background px-2 text-[13px] @sm:max-w-[70%]"
							value={selected ? source : ""}
							onChange={(e) => {
								select(e.target.value);
								notify(undefined);
								setKey("");
								setWorkspace(undefined);
								const choice = choices.find((c) => c.id === e.target.value);
								const previous = choice?.custom;
								setModel(
									previous?.model ?? (e.target.value === info.source ? (info.model ?? "") : imageModelFor(choice)),
								);
								setUrl(previous?.baseUrl ?? (e.target.value === info.source ? (info.baseUrl ?? "") : ""));
							}}
						>
							<option value="" disabled>
								{t("choose")}
							</option>
							{(["current", "provider", "service", "custom", "model"] as const).map((type) => {
								const options = choices
									.filter((c) => c.type === type)
									.map((c) => (
										<option key={c.id} value={c.id}>
											{label(c)}
											{!c.ready && c.type !== "custom" ? ` · ${t(c.type === "service" ? "keyMissing" : "login")}` : ""}
										</option>
									));
								return options.length ? (
									type === "current" || type === "custom" ? (
										options
									) : (
										<optgroup key={type} label={t(type)}>
											{options}
										</optgroup>
									)
								) : null;
							})}
						</select>
					</label>
					{custom && (
						<label htmlFor="ai-voice-url" className="block space-y-1">
							<span>{t("url")}</span>
							<Input
								id="ai-voice-url"
								type="url"
								value={baseUrl}
								placeholder="http://localhost:8080/v1"
								required
								onChange={(e) => setUrl(e.target.value)}
							/>
							{urlChanged && selected.keySource && (
								<span className="text-xs text-muted-foreground">{t("changed")}</span>
							)}
						</label>
					)}
					{selected?.image && (
						<ImageModelPicker
							key={JSON.stringify([selected.id, pickerVersion])}
							choice={selected}
							model={model}
							change={setModel}
						/>
					)}
					{selected && !selected.image && (custom || kind === "image" || selected.fixedModel) && (
						<div className="flex flex-wrap items-center justify-between gap-2">
							<span>{t("modelId")}</span>
							{selected.fixedModel ? (
								<span>
									{selected.fixedModel}
									{kind === "image" ? ` · ${t("fixed")}` : ""}
								</span>
							) : (
								<Input
									aria-label={t("modelId")}
									className="h-8 max-w-64"
									required={custom}
									placeholder={custom ? "whisper-1" : "gpt-image-2"}
									value={model}
									onChange={(e) => setModel(e.target.value)}
								/>
							)}
						</div>
					)}
					{qwen && (
						<label htmlFor="qwen-workspace" className="flex flex-wrap items-center justify-between gap-2">
							{t("workspaceId")}
							<Input
								id="qwen-workspace"
								required
								pattern="[A-Za-z0-9](?:[A-Za-z0-9\-]{0,61}[A-Za-z0-9])?"
								spellCheck={false}
								autoComplete="off"
								className="h-8 max-w-64"
								value={workspaceId}
								placeholder="ws-…"
								onChange={(e) => setWorkspace(e.target.value)}
							/>
						</label>
					)}
					{(qwen || source === "doubao-voice") && (
						<p className="text-xs leading-5 text-muted-foreground">{t(qwen ? "qwenHint" : "doubaoHint")}</p>
					)}
					{(custom || selected?.type === "service") && (
						<div className="flex flex-wrap items-center gap-2">
							<label
								htmlFor={`ai-${kind}-key`}
								className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-2"
							>
								{t("api")}
								<Input
									id={`ai-${kind}-key`}
									className="h-8 max-w-64"
									type="password"
									value={key}
									spellCheck={false}
									autoComplete="new-password"
									placeholder={
										selected.keySource === "env"
											? t("env")
											: selected.keySource && !urlChanged
												? t("replace")
												: custom
													? t("optional")
													: t("api")
									}
									onChange={(e) => setKey(e.target.value)}
								/>
							</label>
							{selected.keySource === "stored" && !dirty && (
								<Button
									type="button"
									size="sm"
									variant="ghost"
									disabled={busy}
									onClick={() => void request({ ...config, key: null })}
								>
									{t("remove")}
								</Button>
							)}
						</div>
					)}
					<p className="text-xs leading-5 text-muted-foreground">
						{!choices.length
							? t("add")
							: selected && (!resolve(selected) || (selected.type === "provider" && !selected.ready))
								? t("unavailable")
								: hint}
					</p>
					<div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
						<Button
							type="button"
							variant="link"
							size="sm"
							className="px-0"
							onClick={() => useSettings.getState().setSection("accounts")}
						>
							{t("manage")}
						</Button>
						<div className="flex flex-wrap items-center gap-2">
							{dirty ? (
								<>
									<Button type="button" variant="ghost" size="sm" onClick={reset}>
										{common("common.cancel")}
									</Button>
									{(qwen || source === "doubao-voice") &&
										source !== info.source &&
										(key.trim() || workspaceChanged) && (
											<Button
												type="button"
												variant="outline"
												size="sm"
												disabled={busy || needsKey}
												onClick={() => void request({ ...config, credentialsOnly: true })}
											>
												{t("credentialsOnly")}
											</Button>
										)}
									<Button type="submit" size="sm" disabled={busy || !selected || needsKey}>
										{enable ? t("enable") : common("common.save")}
									</Button>
								</>
							) : (
								saved && (
									<Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void request()}>
										{t("test")}
									</Button>
								)
							)}
						</div>
					</div>
					{notice && (
						<p role="status" className={cn("text-xs", notice.error && "text-destructive")}>
							{notice.text}
						</p>
					)}
					{kind === "voice" && info.enabled && effective?.ready && !dirty && <VoiceTest />}
				</form>
			)}
		</section>
	);
}

function VoiceTest() {
	const { t } = useTranslation();
	const control = useRef<AbortController | undefined>(undefined);
	const [rec, set] = useState<Dictation>();
	const [busy, wait] = useState(false);
	const [text, result] = useState("");
	useEffect(() => () => control.current?.abort(), []);
	async function click() {
		wait(true);
		result("");
		const c = control.current ?? new AbortController();
		control.current = c;
		const reset = () => {
			if (control.current !== c) return;
			control.current = undefined;
			c.abort();
			set(undefined);
			wait(false);
		};
		const fail = (e: unknown) => {
			if (c.signal.aborted) return;
			reset();
			const hint = dictationHint(e);
			result(hint ? t(hint) : message(e));
		};
		try {
			if (rec) {
				const text = await rec.finish();
				if (!c.signal.aborted) result(text || t("dictation.empty"));
				reset();
			} else {
				const started = await startDictation(getClient(), { signal: c.signal, onHide: reset, onError: fail });
				if (!c.signal.aborted) {
					set(started);
					wait(false);
				}
			}
		} catch (e) {
			fail(e);
		}
	}
	return (
		<div className="space-y-2">
			<Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void click()}>
				<Mic />
				{rec ? t(busy ? "settings.aiServices.wait" : "settings.aiServices.stop") : t("settings.aiServices.record")}
			</Button>
			{text && (
				<p role="status" className="break-words">
					{text}
				</p>
			)}
		</div>
	);
}
