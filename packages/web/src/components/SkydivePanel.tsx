import type { AiServiceChoice, DesktopOverlayWindow } from "@argonium/shared";
import { Mic, MicOff } from "lucide-react";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { automationFeatures } from "@/lib/host-features";
import {
	runSkydive,
	type ScreenSession,
	type ShareHealth,
	type ShareReport,
	type SkydiveMode,
	type SkydivePhase,
	type SkydiveResult,
} from "@/lib/skydive";
import type { Mark } from "@/lib/skydive-commands";
import type { SkydiveMicState } from "@/lib/skydive-mic";
import { clearShareReport, lastShareReport, saveShareReport } from "@/lib/skydive-report";
import { useAiServices } from "@/stores/ai-services";
import { getClient } from "@/stores/app";
import { SkydiveBar } from "./SkydiveBar";
import { SkydiveMarks } from "./SkydiveMarks";
import { Choice, Row } from "./settings/parts";

export function SkydivePanel() {
	const { t } = useTranslation();
	const { services, error } = useAiServices();
	if (error)
		return (
			<p role="alert" className="text-destructive">
				{error}
			</p>
		);
	if (!services) return <p className="text-muted-foreground">{t("settings.aiServices.load")}</p>;
	const accounts = services.find((s) => s.kind === "voice")?.choices.filter((c) => c.ready && c.codexOAuth) ?? [];
	return <SkydiveControls accounts={accounts} />;
}

function SkydiveControls({ accounts }: { accounts: AiServiceChoice[] }) {
	const { t } = useTranslation(undefined, { keyPrefix: "skydive" });
	// Never switch a share to another account when the provider list changes.
	const [selected, select] = useState(accounts.length === 1 ? accounts[0]?.id : undefined);
	const [mode, setMode] = useState<SkydiveMode>("read");
	const [scope, setScope] = useState<"picker" | "monitor">("picker");
	const [health, setHealth] = useState<ShareHealth>();
	const [report, setReport] = useState(lastShareReport);
	const [marks, setMarks] = useState<Mark[]>([]);
	const [popup, setPopup] = useState<Window>();
	const { overlays, pointer } = automationFeatures(getClient().connection);
	const capture = typeof globalThis.navigator?.mediaDevices?.getDisplayMedia === "function";
	const source = accounts.find((a) => a.id === selected)?.id;
	const [phase, setPhase] = useState<SkydivePhase>();
	const [result, setResult] = useState<SkydiveResult>();
	const [session, setSession] = useState<ScreenSession>();
	const [mic, setMic] = useState<SkydiveMicState>("off");
	const capturing = mic === "live" || mic === "opening";
	const micAction = t(mic === "opening" ? "micCancel" : capturing ? "micOff" : "micOn");
	const [question, setQuestion] = useState("");
	const [delivery, setDelivery] = useState<"sent" | "accepted">();
	const [labels, setLabels] = useState<string[]>([]);
	const [skipped, setSkipped] = useState(false);
	const current = useRef<AbortController | null>(null);
	const clearSession = useCallback(() => {
		setPhase(undefined);
		setSession(undefined);
		setHealth(undefined);
		setMic("off");
		setQuestion("");
		setDelivery(undefined);
		setLabels([]);
		setSkipped(false);
		setMarks([]);
		setPopup(undefined);
		setMode("read");
	}, []);
	useLayoutEffect(() => {
		setResult(undefined);
		clearSession();
		if (!source) current.current?.abort("accessLost");
	}, [source, clearSession]);
	useLayoutEffect(
		() => () => {
			current.current?.abort("panelClosed");
			current.current = null;
		},
		[],
	);
	async function start(task: "probe" | "card" | "share") {
		if (!source || current.current) return;
		const c = new AbortController();
		current.current = c;
		setResult(undefined);
		setPhase("preparing");
		let reported = false;
		let layer: DesktopOverlayWindow | undefined;
		async function overlay(aspect: number) {
			if (c.signal.aborted || !automationFeatures(getClient().connection).skydive) return false;
			try {
				layer = overlays?.open();
				if (!layer?.showAnnotations) return false;
				await layer.showAnnotations(aspect);
				if (current.current !== c || c.signal.aborted || layer.popup.closed) return false;
				layer.popup.document.body.style.margin = "0";
				setPopup(layer.popup);
				return true;
			} catch {
				void layer?.close().catch(() => {});
				layer = undefined;
				return false;
			}
		}
		try {
			const screen =
				task !== "probe"
					? {
							mode,
							testCard: task === "card",
							monitorOnly: scope === "monitor",
							health: setHealth,
							ended: (end: ShareReport) => {
								if (task === "card" || ["captureFailed", "wrongSurface", "unknownSurface"].includes(end.result)) return;
								const record = saveShareReport(end);
								reported = true;
								if (current.current === c) setReport(record);
							},
							mic: setMic,
							marks: setMarks,
							overlay,
							ready: setSession,
							accepted: () => setDelivery("accepted"),
							label: (text: string) => setLabels((prev) => [...prev.slice(-3), text]),
							skipped: () => setSkipped(true),
						}
					: undefined;
			const status = await runSkydive(getClient(), source, c.signal, setPhase, screen);
			if (!c.signal.aborted && !reported) setResult(status);
		} catch {
			if (!c.signal.aborted) setResult("unsupported");
		} finally {
			void layer?.close().catch(() => {});
			if (current.current === c) {
				current.current = null;
				clearSession();
			}
		}
	}
	return (
		<div data-skydive-panel="" data-skydive-active={phase ? "" : undefined} className="@container border-t">
			{session && overlays && (
				<SkydiveBar
					bridge={overlays}
					stop={() => current.current?.abort()}
					clear={session.clear}
					canClear={marks.length > 0}
					remaining={health?.remaining}
					extend={phase === "reconnecting" ? undefined : session.extend}
					disableMic={capturing ? () => void session.setMic?.(false) : undefined}
					micAction={micAction}
					captions={{
						stop: t("stop"),
						clear: t("clear"),
						restore: t("restore"),
						sharing: t(phase === "reconnecting" ? "retrying" : "live"),
						extend: t("extend"),
					}}
				/>
			)}
			{accounts.length > 0 ? (
				<Row responsive label={t("account")}>
					<Choice
						ariaLabel={t("account")}
						placeholder={t("selectAccount")}
						value={source}
						onChange={select}
						disabled={!!phase}
						options={accounts.map((a) => ({ value: a.id, label: a.name }))}
					/>
				</Row>
			) : (
				<p className="pt-3 text-sm leading-5 text-muted-foreground">{t("login")}</p>
			)}
			<div className="space-y-3">
				{source && (
					<Row responsive label={t("mode")}>
						<Choice<SkydiveMode>
							ariaLabel={t("mode")}
							value={mode}
							disabled={!!phase}
							onChange={setMode}
							options={[
								{ value: "read", label: t("read") },
								{ value: "guide", label: t("guide") },
								{ value: "control", label: t("control"), disabled: !pointer },
							]}
						/>
					</Row>
				)}
				{source && mode !== "read" && (
					<p className="text-sm leading-5">{t(mode === "guide" ? "guideHint" : "controlHint")}</p>
				)}
				{source && !phase && (
					<div className="space-y-1 text-sm leading-5 text-muted-foreground">
						{capture && mode !== "control" && (
							<Row responsive label={t("scope")}>
								<Choice<"picker" | "monitor">
									ariaLabel={t("scope")}
									value={scope}
									onChange={setScope}
									options={[
										{ value: "picker", label: t("picker") },
										{ value: "monitor", label: t("monitorOnly") },
									]}
								/>
							</Row>
						)}
						{capture && <p>{t("scopeHint")}</p>}
						<p>{t(capture ? "notice" : "noDisplay")}</p>
						<p>{t("usage")}</p>
					</div>
				)}
				{source && (
					<div className="flex flex-wrap items-center justify-end gap-2">
						{(phase || result) && (
							<p role="status" className="min-w-40 flex-1 text-sm leading-5">
								{t(phase ?? result!)}
							</p>
						)}
						{phase ? (
							<Button
								type="button"
								size="sm"
								variant={session ? "destructive" : "outline"}
								onClick={() => current.current?.abort()}
							>
								{t(session ? "stop" : "cancel")}
							</Button>
						) : (
							<>
								<Button type="button" size="sm" variant="outline" onClick={() => void start("probe")}>
									{t("check")}
								</Button>
								<Button type="button" size="sm" variant="outline" onClick={() => void start("card")}>
									{t("testCard")}
								</Button>
								<Button type="button" size="sm" disabled={!capture} onClick={() => void start("share")}>
									{t(mode === "read" ? "share" : "start")}
								</Button>
							</>
						)}
					</div>
				)}
				{!phase && report && (
					<div className="rounded-xl bg-muted/50 px-3 py-2 text-xs leading-5 text-muted-foreground">
						<div className="flex items-center justify-between">
							<span>
								{t("lastEnd")} · {new Date(report.time).toLocaleTimeString()} · {report.seconds}s
							</span>
							<Button
								type="button"
								variant="ghost"
								size="sm"
								onClick={() => {
									clearShareReport();
									setReport(undefined);
								}}
							>
								{t("forget")}
							</Button>
						</div>
						<p role="status">
							{t(report.result)} {report.recoveries > 0 && t("recovered", { count: report.recoveries })}
						</p>
					</div>
				)}
				{session && (
					<>
						{health && (
							<div className="space-y-1 rounded-xl bg-muted/50 px-3 py-2 text-xs leading-5 tabular-nums">
								<div className="flex flex-wrap items-center justify-between gap-2 font-medium">
									<span>
										{t(`surface.${health.surface}`)} · {t("remaining", { seconds: String(health.remaining) })}
									</span>
									{health.remaining <= 60 && (
										<Button type="button" size="sm" disabled={phase === "reconnecting"} onClick={session.extend}>
											{t("extend")}
										</Button>
									)}
								</div>
								<p className="text-muted-foreground">
									{health.width && health.height ? `${health.width}×${health.height}` : "—"} ·{" "}
									{health.fps?.toFixed(1) ?? "—"} fps · {health.kbps?.toFixed(0) ?? "—"} kbps · RTT{" "}
									{health.rttMs?.toFixed(0) ?? "—"} ms · {t("loss")} {health.lossPercent?.toFixed(1) ?? "—"}%
								</p>
								{health.adapted && <p>{t("adapted")}</p>}
								{health.audio !== "off" && <p>{t(`uplink.${health.audio}`)}</p>}
								{health.recoveries > 0 && <p>{t("recovered", { count: health.recoveries })}</p>}
							</div>
						)}
						{session.setMic && (
							<div className="flex items-center gap-3 rounded-xl border px-3 py-2">
								<p role="status" className="flex-1 text-xs leading-5 text-muted-foreground">
									{t(`mic.${mic}`)}
								</p>
								<Button
									type="button"
									size="sm"
									variant={capturing ? "secondary" : "outline"}
									aria-pressed={capturing}
									disabled={!capturing && phase === "reconnecting"}
									onClick={() => void session.setMic?.(!capturing)}
								>
									{capturing ? <Mic className="text-destructive" /> : <MicOff />}
									{micAction}
								</Button>
							</div>
						)}
						{session.preview && <SkydiveMarks stream={session.preview} marks={marks} popup={popup} />}
						{marks.length > 0 && (
							<Button type="button" size="sm" variant="outline" onClick={session.clear}>
								{t("clear")}
							</Button>
						)}
						<form
							className="flex items-center gap-2"
							onSubmit={(e) => {
								e.preventDefault();
								if (session.ask(question)) {
									setQuestion("");
									setDelivery("sent");
								}
							}}
						>
							<Input
								aria-label={t("question")}
								placeholder={t("question")}
								autoComplete="off"
								maxLength={2000}
								value={question}
								onChange={(e) => setQuestion(e.target.value)}
							/>
							<Button type="submit" size="sm" disabled={phase === "reconnecting" || !question.trim()}>
								{t("ask")}
							</Button>
						</form>
						{delivery && (
							<p role="status" className="text-xs text-muted-foreground">
								{t(delivery)}
							</p>
						)}
						{skipped && <p className="text-xs text-muted-foreground">{t("skipped")}</p>}
						<div aria-live="polite" className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words text-sm">
							{labels.join("\n")}
						</div>
					</>
				)}
			</div>
		</div>
	);
}
