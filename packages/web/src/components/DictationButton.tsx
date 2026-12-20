import type { ConnectionState } from "@argonium/shared";
import { Check, Mic, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { LoadingRing } from "@/components/LoadingRing";
import { Button } from "@/components/ui/button";
import { useVoiceMeter, VoiceMeter } from "@/components/VoiceMeter";
import { captureComposer, deliverDictation } from "@/lib/composer-insert";
import { dictationDeadline, dictationHint, startDictation } from "@/lib/dictation";
import { hasShortcutOverlay } from "@/lib/shortcuts";
import { getClient, reserveVoiceSession, returnToVoiceSession, useApp } from "@/stores/app";
import { canManageAiServices, openSettings } from "@/stores/settings";

const BARS = 12;

type Phase =
	| { kind: "idle" }
	| { kind: "starting" }
	| { kind: "recording"; since: number; finish: () => Promise<void> }
	| { kind: "transcribing" };

function Elapsed({ since }: { since: number }) {
	const [now, setNow] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	const s = Math.floor((now - since) / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** Whether the backend can transcribe (capability "audio.transcribe" plus credentials), checked once per connection. */
function useDictationAvailable(): boolean | undefined {
	const connection = useApp((s) => s.connection);
	const supported = connection?.status === "connected" && connection.capabilities.includes("audio.transcribe");
	const [status, setStatus] = useState<{ connection: ConnectionState; value?: boolean }>();
	useEffect(() => {
		if (!supported || connection !== useApp.getState().connection) return;
		const client = getClient();
		let revision = 0;
		const check = async () => {
			if (client.connection !== connection) return;
			const request = ++revision;
			const value = await client.request("audio.transcriptionStatus", {}).then(
				(r) => (r.enabled === false ? undefined : r.available),
				() => false,
			);
			if (request !== revision || client.connection !== connection) return;
			setStatus({ connection, value });
		};
		void check();
		// Signing in or adding a key makes dictation available without reconnecting.
		const off = client.onGlobalEvent((event) => {
			if (event.type === "providers_changed" || event.type === "ai_services_changed") void check();
		});
		return () => {
			revision++;
			off();
		};
	}, [supported, connection]);
	return supported && status?.connection === connection ? status.value : undefined;
}

/** LiveVoiceHost owns both capture and recognition. Composer buttons are disposable. */
export function useDictation() {
	const { t } = useTranslation();
	const available = useDictationAvailable();
	const [phase, setPhase] = useState<Phase>({ kind: "idle" });
	const { meter, reset, push } = useVoiceMeter(BARS);
	const active = useRef<AbortController | undefined>(undefined);
	const cancel = () => active.current?.abort();

	useEffect(() => {
		if (!available) active.current?.abort();
	}, [available]);

	useEffect(() => {
		const close = () => active.current?.abort();
		window.addEventListener("pagehide", close);
		return () => {
			window.removeEventListener("pagehide", close);
			close();
		};
	}, []);
	const capturing = phase.kind !== "idle";
	useEffect(() => {
		if (!capturing) return;
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape" && !e.defaultPrevented && !e.isComposing && e.keyCode !== 229 && !hasShortcutOverlay()) {
				e.preventDefault();
				active.current?.abort();
			}
		};
		// Claim Escape before the global shortcut can stop a running task.
		window.addEventListener("keydown", onKey, true);
		return () => window.removeEventListener("keydown", onKey, true);
	}, [capturing]);

	const start = async (sessionId: string) => {
		const original = captureComposer(sessionId)?.signal;
		if (!available || active.current || !original || original.aborted) return;
		const client = getClient();
		if (client.connection !== useApp.getState().connection) return;
		const controller = new AbortController();
		if (!reserveVoiceSession(sessionId, controller, "audio.transcribe")) return;
		active.current = controller;
		const { signal } = controller;
		signal.addEventListener(
			"abort",
			() => {
				active.current = undefined;
				setPhase({ kind: "idle" });
			},
			{ once: true },
		);
		setPhase({ kind: "starting" });
		reset();
		const deadline = dictationDeadline(signal, () => {
			controller.abort();
			toast.error(t("dictation.timeout"));
		});
		deadline("starting");
		const fail = (error: unknown) => {
			if (signal.aborted) return;
			controller.abort();
			const hint = dictationHint(error);
			toast.error(hint ? t(hint) : t("dictation.failed", { error: errorText(error) }), {
				action:
					hint === "dictation.endpointMissing" && canManageAiServices(client.connection)
						? { label: t("settings.aiServices.title"), onClick: () => openSettings("aiServices") }
						: undefined,
			});
		};
		try {
			let finishing = false;
			const finish = async () => {
				if (signal.aborted || finishing) return;
				finishing = true;
				deadline("transcribing");
				setPhase({ kind: "transcribing" });
				try {
					const text = (await started.finish()).trim();
					if (signal.aborted || client.connection !== useApp.getState().connection) return;
					if (!text) toast(t("dictation.empty"));
					else if (deliverDictation(sessionId, text, original) === "queued") {
						toast.success(t("dictation.saved"), {
							action: { label: t("liveVoice.returnToDictation"), onClick: () => returnToVoiceSession(sessionId) },
						});
					}
				} catch (error) {
					fail(error);
				} finally {
					controller.abort();
				}
			};
			// No language hint: people often mix languages, and the provider detects it.
			let first = true;
			const started = await startDictation(client, {
				signal,
				onHide: () => controller.abort(),
				onLevel: (peak) => {
					if (signal.aborted) return;
					if (first) {
						first = false;
						deadline("recording");
						const since = Date.now();
						setPhase({ kind: "recording", since, finish });
					}
					push(peak);
				},
				onError: fail,
			});
		} catch (error) {
			fail(error);
		}
	};

	const launch = (sessionId: string, children?: ReactNode) => (
		<>
			{available !== undefined && (
				<Button
					type="button"
					variant="ghost"
					size="icon-sm"
					className="rounded-full text-muted-foreground"
					disabled={!available}
					aria-label={t("dictation.start")}
					title={t(available ? "dictation.start" : "dictation.unavailable")}
					onClick={() => void start(sessionId)}
				>
					<Mic />
				</Button>
			)}
			{children}
		</>
	);
	const controls = (back?: ReactNode) => (
		<section
			aria-label={t("dictation.start")}
			className="mb-2 flex items-center gap-2 rounded-2xl border bg-background px-3 py-2 text-xs shadow-sm"
		>
			{phase.kind === "recording" ? (
				<>
					<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-red-500" />
					<VoiceMeter meter={meter} className="h-5 text-foreground/70" />
					<span className="tabular-nums">
						<Elapsed since={phase.since} />
					</span>
					<span className={back ? "sr-only" : "flex-1"}>{t("dictation.recording")}</span>
				</>
			) : (
				<>
					<LoadingRing />
					<span className={back ? "max-w-28 truncate" : "flex-1"}>
						{t(phase.kind === "starting" ? "liveVoice.openingMic" : "dictation.transcribing")}
					</span>
				</>
			)}
			{back}
			<Button
				type="button"
				variant="ghost"
				size="icon-sm"
				aria-label={t("dictation.cancel")}
				title={t("dictation.cancel")}
				onClick={cancel}
			>
				<X />
			</Button>
			{phase.kind === "recording" && (
				<Button
					type="button"
					size="icon-sm"
					className="rounded-full"
					aria-label={t("dictation.finish")}
					title={t("dictation.finish")}
					onClick={() => void phase.finish()}
				>
					<Check />
				</Button>
			)}
		</section>
	);
	return { launch, controls, active: capturing };
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
