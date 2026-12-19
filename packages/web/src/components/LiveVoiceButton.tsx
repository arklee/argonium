import type { SessionState } from "@argonium/shared";
import { AudioLines, Captions, Check, Loader2, Mic, MicOff, PhoneOff, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { DictationButton } from "@/components/DictationButton";
import { Button } from "@/components/ui/button";
import { useVoiceSetup } from "@/components/VoicePreferences";
import { isLoopbackGateway } from "@/lib/connection";
import { startLive, type VoiceSource } from "@/lib/live-voice";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { openSettings } from "@/stores/settings";

type Review = { text: string; steering: boolean; decide: (yes: boolean) => void };
type Caption = { speaker: "user" | "assistant"; text: string; at: number };
type Call = {
	controller: AbortController;
	source: VoiceSource;
	track?: MediaStreamTrack;
	mute?: (value: boolean) => void;
	since?: number;
	route?: "direct" | "gateway";
};
function Duration({ since }: { since: number }) {
	const [now, set] = useState(Date.now);
	useEffect(() => {
		const id = setInterval(() => set(Date.now()), 1000);
		return () => clearInterval(id);
	}, []);
	const time = Math.floor((now - since) / 1000);
	return (
		<span className="text-xs tabular-nums text-muted-foreground">
			{Math.floor(time / 60)}:{String(time % 60).padStart(2, "0")}
		</span>
	);
}
function Level({ track }: { track: MediaStreamTrack }) {
	const node = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!node.current || !window.AudioContext) return;
		const ctx = new AudioContext();
		const input = ctx.createMediaStreamSource(new MediaStream([track]));
		const meter = ctx.createAnalyser();
		meter.fftSize = 256;
		input.connect(meter);
		const samples = new Uint8Array(meter.fftSize);
		const bars = [...node.current.children] as HTMLElement[];
		const timer = setInterval(() => {
			meter.getByteTimeDomainData(samples);
			let peak = 0;
			for (const x of samples) peak = Math.max(peak, Math.abs(x - 128));
			for (const [index, bar] of bars.entries())
				bar.style.height = bars[index + 1]?.style.height || `${Math.min(20, 3 + peak * 0.5)}px`;
		}, 75);
		return () => {
			clearInterval(timer);
			input.disconnect();
			void ctx.close();
		};
	}, [track]);
	return (
		<div
			ref={node}
			aria-hidden="true"
			className="flex h-6 items-center gap-[2px] text-emerald-600 dark:text-emerald-400"
		>
			{Array.from({ length: 9 }, (_, i) => (
				<span key={String(i)} className="h-[3px] w-[2px] rounded-full bg-current motion-safe:transition-[height]" />
			))}
		</div>
	);
}

export function LiveVoiceButton({ session, dock }: { session: SessionState; dock: HTMLDivElement | null }) {
	const { t } = useTranslation(undefined, { keyPrefix: "liveVoice" });
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("audio.live"),
	);
	const setup = useVoiceSetup(supported, false);
	const [call, setCall] = useState<Call>();
	const [muted, setMuted] = useState(false);
	const [captions, setCaptions] = useState(true);
	const [lines, setLines] = useState<Caption[]>([]);
	const [task, setTask] = useState("");
	const [review, setReview] = useState<Review>();
	const [speaking, setSpeaking] = useState(false);

	const current = useRef<AbortController | undefined>(undefined);
	const speechTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	const { sessionId } = session;
	useEffect(() => () => current.current?.abort(), []);
	useEffect(() => {
		if (!supported) current.current?.abort();
	}, [supported]);
	useEffect(() => {
		if (!review) return;
		const id = setTimeout(() => review.decide(false), 60000);
		return () => clearTimeout(id);
	}, [review]);
	if (!supported) return <DictationButton sessionId={sessionId} />;
	const configure = () => openSettings("aiServices");
	const start = (source: VoiceSource) => {
		if (current.current) return;
		const { mode, device, route } = setup.prefs;
		const local = isLoopbackGateway(useApp.getState().gatewayUrl ?? "");
		setup.update({ source: source.id });

		setCaptions(setup.prefs.captions);
		const c = new AbortController();
		current.current = c;
		setCall({ controller: c, source });
		c.signal.addEventListener(
			"abort",
			() => {
				clearTimeout(speechTimer.current);
				current.current = undefined;
				setCall(undefined);
				setMuted(false);
				setLines([]);
				setTask("");
				setReview(undefined);
				setSpeaking(false);
			},
			{ once: true },
		);
		const fail = (err: unknown) => {
			if (c.signal.aborted) return;
			c.abort();
			toast.error(
				err instanceof DOMException && ["NotAllowedError", "NotFoundError", "OverconstrainedError"].includes(err.name)
					? t("micProblem")
					: t("failed", { error: err instanceof Error ? err.message : String(err) }),
				{ action: { label: t("settings"), onClick: configure } },
			);
		};
		function ready(status: "running" | "idle") {
			const s = useApp.getState();
			const state = s.sessionStates[sessionId];
			return (
				!!state &&
				!state.readOnly &&
				state.status === status &&
				!s.syncingSessions[sessionId] &&
				!s.unloadedSessions[sessionId] &&
				!state.pendingInteractions.length
			);
		}
		void startLive(
			getClient(),
			source,
			sessionId,
			c,
			mode !== "chat",
			() => ready("idle"),
			(busy) => {
				if (!busy) setTask("");
			},
			fail,
			{
				device,
				route: route === "auto" && local ? "direct" : route,
				connected: (route) => {
					const since = Date.now();
					setCall((prev) => (prev?.controller === c ? { ...prev, since, route } : prev));
				},
				capturing: (track, mute) => setCall({ controller: c, source, track, mute }),
				canSteer: () => ready("running"),
				submitted: (text) => setTask(text),
				confirm:
					mode === "confirm"
						? (text, steering, decide) => {
								let decided = false;
								setReview({
									text,
									steering,
									decide: (yes) => {
										if (decided) return;
										decided = true;
										setReview(undefined);
										decide(yes);
									},
								});
							}
						: undefined,
				caption: (speaker, text, append) => {
					if (c.signal.aborted || !text) return;
					setSpeaking(speaker === "assistant");
					clearTimeout(speechTimer.current);
					speechTimer.current = setTimeout(() => setSpeaking(false), 1600);
					const at = Date.now();
					setLines((prev) => {
						const last = prev.at(-1);
						const join = append && last?.speaker === speaker && at - last.at < 2700;
						return [
							...(join ? prev.slice(0, -1) : prev).slice(-1),
							{ speaker, text: ((join ? last.text : "") + text).slice(-400), at },
						];
					});
				},
			},
		).catch(fail);
	};
	const model = session.model?.id ?? t("developer");
	if (!call) {
		const source = setup.source;
		const label = source ? t("callHint", { name: source.name, mode: t(setup.prefs.mode) }) : t("configure");
		return (
			<DictationButton sessionId={sessionId}>
				<Button
					type="button"
					size="icon-sm"
					variant="ghost"
					className="rounded-full text-foreground hover:bg-foreground/10"
					title={label}
					aria-label={source ? t("connect") : t("configure")}
					disabled={!setup.sources && !setup.failed}
					onClick={() => {
						if (!source || setup.failed) {
							configure();
							return;
						}
						start(source);
					}}
				>
					<AudioLines />
				</Button>
			</DictationButton>
		);
	}
	if (!dock)
		return (
			<Button type="button" onClick={() => call.controller.abort()}>
				{t("end")}
			</Button>
		);
	const { track } = call;
	const stop = () => {
		call.controller.abort();
		if (task && session.status === "running") toast.info(t("continues"));
	};
	const modeLabel = !track
		? t("openingMic")
		: muted
			? t("muted")
			: !call.since
				? t("buffering")
				: speaking
					? t("speaking")
					: t("listening");
	return createPortal(
		<section
			aria-label={t("start")}
			className="mb-2 rounded-2xl border border-foreground/10 bg-background px-3 py-2 shadow-sm"
		>
			<div className="flex items-center gap-2">
				{!track ? (
					<Loader2 className="size-4 animate-spin" />
				) : muted ? (
					<MicOff className="size-4 text-muted-foreground" />
				) : (
					<Level track={track} />
				)}
				<span className="truncate text-[13px] font-medium">{modeLabel}</span>
				{call.since && <Duration since={call.since} />}
				<span
					className="min-w-0 flex-1 truncate text-xs text-muted-foreground"
					title={
						call.route
							? [call.source.model, t(call.route === "direct" ? "routeDirect" : "routeGateway")].join(" · ")
							: call.source.model
					}
				>
					{call.source.name}
				</span>
				{track && (
					<>
						<Button
							type="button"
							variant="ghost"
							size="icon-sm"
							aria-pressed={captions}
							title={t("captions")}
							aria-label={t("captions")}
							className={cn(captions && "bg-muted")}
							onClick={() => setCaptions(!captions)}
						>
							<Captions />
						</Button>
						<Button
							type="button"
							variant={muted ? "secondary" : "ghost"}
							size="icon-sm"
							aria-pressed={muted}
							title={t(muted ? "unmute" : "mute")}
							aria-label={t(muted ? "unmute" : "mute")}
							onClick={() => {
								call.mute?.(!muted);
								setMuted(!muted);
							}}
						>
							{muted ? <MicOff /> : <Mic />}
						</Button>
					</>
				)}
				<Button
					type="button"
					size="icon-sm"
					variant="destructive"
					className="rounded-full"
					onClick={stop}
					title={t("end")}
					aria-label={t("end")}
				>
					<PhoneOff />
				</Button>
			</div>
			{captions && track && (
				<div className="space-y-1 py-1 text-[13px] leading-5">
					{lines.length ? (
						lines.map((line) => (
							<div key={line.at + line.speaker} className="flex gap-2">
								<span className="shrink-0 text-muted-foreground">{t(line.speaker)}</span>
								<span className="line-clamp-2 [overflow-wrap:anywhere]" title={line.text}>
									{line.text.slice(-96)}
								</span>
							</div>
						))
					) : (
						<span className="text-muted-foreground">{t(setup.prefs.mode === "chat" ? "chatHint" : "example")}</span>
					)}
				</div>
			)}
			{task && (
				<div role="status" className="mt-1 flex items-center gap-2 border-t pt-2 text-xs">
					<Loader2 className="size-3 shrink-0 animate-spin" />
					<span className="shrink-0 font-medium">
						{session.pendingInteractions.length
							? t("approval")
							: session.queue.steering.length
								? t("queued")
								: t("busy")}
					</span>
					<span className="truncate text-muted-foreground" title={task}>
						{task}
					</span>
				</div>
			)}
			{review && (
				<div className="mt-2 rounded-xl bg-muted p-3 text-sm">
					<strong>{t(review.steering ? "reviewUpdate" : "reviewTask", { model })}</strong>
					<p className="my-2 max-h-28 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">{review.text}</p>
					<div className="flex justify-end gap-2">
						<Button type="button" size="sm" variant="ghost" onClick={() => review.decide(false)}>
							<X />
							{t("decline")}
						</Button>
						<Button type="button" size="sm" onClick={() => review.decide(true)}>
							<Check />
							{t("submit")}
						</Button>
					</div>
				</div>
			)}
		</section>,
		dock,
	);
}
