import type { ConnectionState } from "@argonium/shared";
import { Check, Loader2, Mic, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { useVoiceMeter, VoiceMeter } from "@/components/VoiceMeter";
import { captureComposer } from "@/lib/composer-insert";
import { dictationHint, startDictation } from "@/lib/dictation";
import { hasShortcutOverlay } from "@/lib/shortcuts";
import { getClient, useApp } from "@/stores/app";
import { canManageAiServices, openSettings } from "@/stores/settings";

const BARS = 24;

type Phase =
	| { kind: "idle" }
	| { kind: "starting" }
	| { kind: "recording"; since: number; finish: () => Promise<void> }
	| { kind: "transcribing" };

function formatElapsed(ms: number): string {
	const s = Math.floor(ms / 1000);
	return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

let lastAvailable: { connection: ConnectionState; value: boolean | undefined } | undefined;

/** Whether the backend can transcribe (capability "audio.transcribe" plus credentials), checked once per connection. */
function useDictationAvailable(): boolean | undefined {
	const connection = useApp((s) => s.connection);
	const supported = connection?.status === "connected" && connection.capabilities.includes("audio.transcribe");
	// Starts from the last answer: the composer remounts per session, and a fresh "unknown" would flash the button.
	const [status, setStatus] = useState(lastAvailable);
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
			lastAvailable = { connection, value };
			setStatus(lastAvailable);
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

/**
 * Composer microphone (decisions D38): click to record, click again (or ✓) to transcribe into the composer, ✕ or
 * Escape to discard. Hidden when the backend has no dictation support.
 */
export function DictationButton({ sessionId, children }: { sessionId: string; children?: ReactNode }) {
	const { t } = useTranslation();
	const available = useDictationAvailable();
	const [phase, setPhase] = useState<Phase>({ kind: "idle" });
	const { meter, reset, push } = useVoiceMeter(BARS);
	const [now, setNow] = useState(0);
	const active = useRef<AbortController | undefined>(undefined);
	const cancel = () => active.current?.abort();

	useEffect(() => {
		if (!available) active.current?.abort();
		return () => active.current?.abort();
	}, [available]);

	const capturing = phase.kind === "starting" || phase.kind === "recording";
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

	const recording = phase.kind === "recording";
	useEffect(() => {
		if (!recording) return;
		const timer = setInterval(() => setNow(Date.now()), 1000);
		return () => clearInterval(timer);
	}, [recording]);

	if (available === undefined) return children ?? null;

	const start = async () => {
		const target = captureComposer(sessionId);
		if (active.current || !target || target.signal.aborted) return;
		const client = getClient();
		if (!client.hasCapability("audio.transcribe")) return;
		const controller = new AbortController();
		active.current = controller;
		const signal = AbortSignal.any([controller.signal, target.signal]);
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
			const finish = async () => {
				if (signal.aborted) return;
				setPhase({ kind: "transcribing" });
				try {
					const text = (await started.finish()).trim();
					if (signal.aborted) return;
					if (text) target.insert(text, "transcript");
					else toast(t("dictation.empty"));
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
						const since = Date.now();
						setNow(since);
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

	if (phase.kind === "starting") {
		return (
			<Button
				variant="ghost"
				size="sm"
				aria-label={t("dictation.cancel")}
				title={t("dictation.cancel")}
				onClick={cancel}
			>
				<Loader2 className="animate-spin" />
				{t("liveVoice.openingMic")}
				<X />
			</Button>
		);
	}
	if (recording) {
		return (
			<div className="flex items-center gap-1 rounded-full bg-muted/70 py-0.5 pr-0.5 pl-2.5">
				<span className="size-1.5 shrink-0 animate-pulse rounded-full bg-red-500" />
				<VoiceMeter meter={meter} className="h-5 text-foreground/70" />
				<span className="w-9 text-right font-mono text-xs text-muted-foreground tabular-nums">
					{formatElapsed(now - phase.since)}
				</span>
				<Button
					variant="ghost"
					size="icon-sm"
					className="size-7 rounded-full text-muted-foreground"
					title={t("dictation.cancel")}
					onClick={cancel}
				>
					<X />
				</Button>
				<Button
					size="icon-sm"
					className="size-7 rounded-full"
					title={t("dictation.finish")}
					onClick={() => void phase.finish()}
				>
					<Check />
				</Button>
			</div>
		);
	}

	const busy = phase.kind !== "idle";
	return (
		<>
			<Button
				variant="ghost"
				size="icon-sm"
				className="rounded-full text-muted-foreground"
				disabled={busy || !available}
				aria-label={t("dictation.start")}
				title={
					phase.kind === "transcribing"
						? t("dictation.transcribing")
						: available
							? t("dictation.start")
							: t("dictation.unavailable")
				}
				onClick={() => void start()}
			>
				{busy ? <Loader2 className="animate-spin" /> : <Mic />}
			</Button>
			{!busy && children}
		</>
	);
}

function errorText(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
