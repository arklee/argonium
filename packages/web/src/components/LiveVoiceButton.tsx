import type { SessionState } from "@argonium/shared";
import { AudioLines, Captions, Check, Mic, MicOff, PhoneOff, X } from "lucide-react";
import { createContext, type ReactNode, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useDictation } from "@/components/DictationButton";
import { IconSwap } from "@/components/IconSwap";
import { LoadingRing } from "@/components/LoadingRing";
import { RunIcon } from "@/components/RunIcon";
import { Button } from "@/components/ui/button";
import { useVoiceMeter, VoiceMeter } from "@/components/VoiceMeter";
import { useVoiceSetup } from "@/components/VoicePreferences";
import { isLoopbackGateway } from "@/lib/connection";
import { targetOf } from "@/lib/folderless";
import { projectTitle, sessionTitle } from "@/lib/format";
import { startLive, type VoiceSource } from "@/lib/live-voice";
import { microphoneHint } from "@/lib/microphone";
import { cn } from "@/lib/utils";
import { getClient, reserveVoiceSession, returnToVoiceSession, useApp } from "@/stores/app";
import { canManageAiServices, openSettings } from "@/stores/settings";
import { useSidePanel } from "@/stores/side-panel";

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

type Dock = { sessionId: string; element: HTMLDivElement };
const VoiceHost = createContext<{
	setDock: (dock?: Dock) => void;
	launch: (sessionId: string) => ReactNode;
} | null>(null);

export function LiveVoiceButton({ session, dock }: { session: SessionState; dock: HTMLDivElement | null }) {
	const host = useContext(VoiceHost);
	const setDock = host?.setDock;
	const { sessionId } = session;
	useLayoutEffect(() => {
		if (!dock || !setDock) return;
		setDock({ sessionId, element: dock });
		return () => setDock(undefined);
	}, [dock, sessionId, setDock]);
	return host ? host.launch(sessionId) : null;
}

export function LiveVoiceHost({ children }: { children: ReactNode }) {
	const { t, i18n } = useTranslation(undefined, { keyPrefix: "liveVoice" });
	const [target, setDock] = useState<Dock>();
	const origin = useApp((s) => s.voiceSessionId);
	const session = useApp((s) => (origin ? s.sessionStates[origin] : undefined));
	const active = useApp((s) => s.activeSessionId === origin);
	const dock = active && target?.sessionId === origin ? target?.element : undefined;
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("audio.live"),
	);
	const setup = useVoiceSetup(supported, false);
	const dictation = useDictation();
	const canConfigure = useApp((s) => canManageAiServices(s.connection));
	const [call, setCall] = useState<Call>();
	const [muted, setMuted] = useState(false);
	const { meter, ready: hasLevels, push, reset } = useVoiceMeter(9);
	const [captions, setCaptions] = useState(true);
	const [lines, setLines] = useState<Caption[]>([]);
	const [task, setTask] = useState("");
	const [review, setReview] = useState<Review>();
	const [speaking, setSpeaking] = useState(false);

	const current = useRef<AbortController | undefined>(undefined);
	const speechTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	useEffect(() => () => current.current?.abort(), []);
	useEffect(() => {
		if (!review) return;
		const id = setTimeout(() => review.decide(false), 60000);
		return () => clearTimeout(id);
	}, [review]);
	const configure = () => openSettings("aiServices");
	const start = (sessionId: string, source: VoiceSource) => {
		if (current.current) return;
		const { mode, device, route } = setup.prefs;
		setup.update({ source: source.id });

		const c = new AbortController();
		if (!reserveVoiceSession(sessionId, c)) return;
		setCaptions(setup.prefs.captions);
		current.current = c;
		setCall({ controller: c, source });
		c.signal.addEventListener(
			"abort",
			() => {
				clearTimeout(speechTimer.current);
				current.current = undefined;
				setCall(undefined);
				setMuted(false);
				reset();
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
			const hint = microphoneHint(err);
			toast.error(hint ? i18n.t(hint) : t("failed", { error: err instanceof Error ? err.message : String(err) }), {
				action: canConfigure ? { label: t("settings"), onClick: configure } : undefined,
			});
		};
		function ready(status: "running" | "idle") {
			const s = useApp.getState();
			const state = s.sessionStates[sessionId];
			return (
				!c.signal.aborted &&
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
				route,
				local: isLoopbackGateway(useApp.getState().gatewayUrl ?? ""),
				connected: (route) => {
					const since = Date.now();
					setCall((prev) => (prev?.controller === c ? { ...prev, since, route } : prev));
				},
				capturing: (track, mute) => setCall({ controller: c, source, track, mute }),
				onLevel: push,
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
	const launch = (sessionId: string) => {
		if (call || origin) return null;
		if (!supported) return dictation.launch(sessionId);
		const source = setup.source;
		if (!canConfigure && (!source || setup.failed)) return dictation.launch(sessionId);
		const label = source ? t("callHint", { name: source.name, mode: t(setup.prefs.mode) }) : t("configure");
		return dictation.launch(
			sessionId,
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
					start(sessionId, source);
				}}
			>
				<AudioLines />
			</Button>,
		);
	};
	const workspace = <VoiceHost value={{ launch, setDock }}>{children}</VoiceHost>;
	const withControls = (controls: ReactNode) => (
		<>
			{workspace}
			{dock ? createPortal(controls, dock) : <div className="@container/voice shrink-0 px-2">{controls}</div>}
		</>
	);
	if (dictation.active && session)
		return withControls(dictation.controls(!dock && <ReturnToCall session={session} dictating />));
	if (!call || !session) return workspace;
	const model = session.model?.id ?? t("developer");
	const { track } = call;
	const stop = () => {
		call.controller.abort();
		if (task && session.status === "running") toast.info(t("continues"));
	};
	const modeLabel = muted
		? t("muted")
		: !hasLevels
			? t("openingMic")
			: !call.since
				? t("buffering")
				: speaking
					? t("speaking")
					: t("listening");
	const controls = (
		<section
			aria-label={t("start")}
			className="mb-2 rounded-2xl border border-foreground/10 bg-background px-3 py-2 shadow-sm"
		>
			<div className="flex items-center gap-2">
				{muted ? (
					<MicOff className="size-4 text-muted-foreground" />
				) : !hasLevels ? (
					<LoadingRing />
				) : (
					<VoiceMeter meter={meter} className="h-6 text-emerald-600 dark:text-emerald-400" />
				)}
				<span className={cn("truncate text-sm font-medium", !dock && "max-w-28 @max-md/voice:sr-only")}>
					{modeLabel}
				</span>
				{call.since && <Duration since={call.since} />}
				{!dock ? (
					<ReturnToCall session={session} review={!!review} />
				) : (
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
				)}
				{track && (
					<>
						{dock && (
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
						)}
						<Button
							type="button"
							variant={muted ? "secondary" : "ghost"}
							size="icon-sm"
							aria-pressed={muted}
							title={t(muted ? "unmute" : "mute")}
							aria-label={t(muted ? "unmute" : "mute")}
							onClick={() => {
								call.mute?.(!muted);
								reset();
								setMuted(!muted);
							}}
						>
							<IconSwap icon={muted ? MicOff : Mic} state={muted ? "muted" : "live"} className="size-4" />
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
			{dock && captions && (hasLevels || lines.length > 0) && (
				<div className="space-y-1 py-1 text-sm leading-5">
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
			{dock && task && (
				<div role="status" className="mt-1 flex items-center gap-2 border-t pt-2 text-xs">
					<RunIcon
						status={session.queue.steering.length && !session.pendingInteractions.length ? "queued" : "running"}
						waitingApproval={!!session.pendingInteractions.length}
						className="size-3"
					/>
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
			{dock && review && (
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
		</section>
	);
	return withControls(controls);
}

function ReturnToCall({
	session,
	review,
	dictating,
}: {
	session: SessionState;
	review?: boolean;
	dictating?: boolean;
}) {
	const { t } = useTranslation(undefined, { keyPrefix: "liveVoice" });
	const projects = useApp((s) => s.projects);
	const summary = useApp((s) => s.sessions.find((item) => item.sessionId === session.sessionId));
	const first = session.history ? undefined : session.items.find((item) => item.kind === "user");
	const title = sessionTitle({
		name: session.name ?? summary?.name,
		firstMessage: first?.text ?? summary?.firstMessage ?? "",
	});
	const project = projectTitle(targetOf(session), projects);
	const reminders = [review && t("pendingReview"), !!session.pendingInteractions.length && t("approval")].filter(
		Boolean,
	);
	return (
		<button
			type="button"
			className="min-w-0 flex-1 text-left text-xs hover:underline"
			title={`${project} · ${title}`}
			onClick={() => {
				returnToVoiceSession();
				// The side panel's host mounts with ChatView when returning from Welcome.
				requestAnimationFrame(() => useSidePanel.getState().returnToChat(session.sessionId, session.cwd));
			}}
		>
			<span className="flex gap-1 font-medium">
				<span className="max-w-[40%] truncate text-muted-foreground">{project}</span>
				<span>·</span>
				<span className="truncate">{title}</span>
			</span>
			<span className="text-muted-foreground">{t(dictating ? "returnToDictation" : "returnToCall")}</span>
			{reminders.length > 0 && (
				<span role="status" className="ml-2 text-amber-600 dark:text-amber-400">
					{reminders.join(" · ")}
				</span>
			)}
		</button>
	);
}
