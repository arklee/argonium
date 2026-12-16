import { Loader2 } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { readClientCode } from "@/gui/runtime/module";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { type FrameContext, frameDocument, readTheme } from "./frame-document";
import { useGlobalExtensionUi } from "./global-ui";

/** Client code by namespace + hash; the hash changes whenever the code does. */
const codeCache = new Map<string, Promise<string>>();

function loadCode(sessionId: string | undefined, namespace: string, hash: string): Promise<string> {
	const key = `${namespace}\0${hash}`;
	let code = codeCache.get(key);
	if (!code) {
		code = readClientCode(getClient(), { sessionId, namespace }, "script", hash);
		code.catch(() => codeCache.delete(key));
		codeCache.set(key, code);
	}
	return code;
}

interface Props {
	sessionId?: string;
	namespace: string;
	hash: string;
	slot: string;
	id: string;
	cwd?: string;
	/** Grow with the content (settings pages) instead of filling the parent (side panel). */
	autoHeight?: boolean;
}

/**
 * Runs an extension's client code in a sandboxed iframe (decisions D28 S5) and serves its `window.argon` calls.
 * The frame can only reach its own namespace: calls go to extensions.call with the namespace fixed here.
 */
export function ExtensionFrame({ sessionId, namespace, hash, slot, id, cwd, autoHeight }: Props) {
	const { t, i18n } = useTranslation();
	const frame = useRef<HTMLIFrameElement>(null);
	const [code, setCode] = useState<string>();
	const [error, setError] = useState<string>();
	const [height, setHeight] = useState(160);
	const sessionState = useApp((s) =>
		sessionId ? s.sessionStates[sessionId]?.extensionStates?.[namespace] : undefined,
	);
	const globalState = useGlobalExtensionUi((s) => s.states[namespace]);
	const state = sessionId ? sessionState : globalState;
	const stateRef = useRef(state);
	stateRef.current = state;

	useEffect(() => {
		let active = true;
		setCode(undefined);
		setError(undefined);
		loadCode(sessionId, namespace, hash).then(
			(next) => active && setCode(next),
			(e) => active && setError(String(e)),
		);
		return () => {
			active = false;
		};
	}, [sessionId, namespace, hash]);

	// The document is built once per code/context; later state and theme changes are posted, not reloaded.
	const srcDoc = useMemo(() => {
		if (code === undefined) return undefined;
		const context: FrameContext = { namespace, slot, id, cwd, language: i18n.language };
		return frameDocument(code, { context, theme: readTheme(), state: stateRef.current });
	}, [code, namespace, slot, id, cwd, i18n.language]);

	const post = (message: Record<string, unknown>) =>
		frame.current?.contentWindow?.postMessage({ argon: 1, ...message }, "*");

	// biome-ignore lint/correctness/useExhaustiveDependencies: post reads the current frame.
	useEffect(() => {
		post({ type: "state", state });
	}, [state]);

	// biome-ignore lint/correctness/useExhaustiveDependencies: post reads the current frame.
	useEffect(() => {
		const observer = new MutationObserver(() => post({ type: "theme", theme: readTheme() }));
		observer.observe(document.documentElement, {
			attributes: true,
			attributeFilter: ["class", "style", "data-scheme"],
		});
		return () => observer.disconnect();
	}, []);

	// biome-ignore lint/correctness/useExhaustiveDependencies: post reads the current frame.
	useEffect(() => {
		const client = getClient();
		const unsubscribe = sessionId
			? client.onSessionEvent(({ sessionId: sid, event }) => {
					if (sid === sessionId && event.type === "extension_event" && event.namespace === namespace)
						post({ type: "event", name: event.name, data: event.data });
				})
			: client.onGlobalEvent((event) => {
					if (event.type === "global_extension_event" && event.namespace === namespace)
						post({ type: "event", name: event.name, data: event.data });
				});
		const onMessage = (e: MessageEvent) => {
			// Only messages from this frame's own window; its origin is opaque ("null"), so the source is the check.
			if (!frame.current || e.source !== frame.current.contentWindow) return;
			const m = e.data as { argon?: number; type?: string; id?: number; method?: unknown; params?: unknown };
			if (m?.argon !== 1) return;
			if (m.type === "call" && typeof m.id === "number" && typeof m.method === "string") {
				const callId = m.id;
				client
					.request("extensions.call", {
						...(sessionId ? { sessionId } : {}),
						namespace,
						method: m.method,
						params: m.params,
					})
					.then(
						({ result }) => post({ type: "result", id: callId, ok: true, value: result }),
						(err) => post({ type: "result", id: callId, ok: false, error: String(err?.message ?? err) }),
					);
			} else if (m.type === "height" && autoHeight) {
				const next = Number((m as { height?: unknown }).height);
				if (Number.isFinite(next)) setHeight(Math.min(Math.max(next, 48), 4000));
			} else if (m.type === "error") {
				console.warn(`[extension ${namespace}]`, (m as { message?: unknown }).message);
			}
		};
		window.addEventListener("message", onMessage);
		return () => {
			unsubscribe();
			window.removeEventListener("message", onMessage);
		};
	}, [sessionId, namespace, autoHeight]);

	if (error) return <p className="p-4 text-sm text-destructive">{t("extensionFrame.loadFailed", { error })}</p>;
	if (srcDoc === undefined)
		return (
			<div className="flex flex-1 items-center justify-center p-6 text-muted-foreground">
				<Loader2 className="size-4 animate-spin" />
			</div>
		);
	return (
		<iframe
			ref={frame}
			title={`${namespace}/${id}`}
			sandbox="allow-scripts"
			srcDoc={srcDoc}
			// State may have changed between building the document and the frame loading.
			onLoad={() => post({ type: "state", state: stateRef.current })}
			className={cn("w-full border-0 bg-transparent", !autoHeight && "min-h-0 flex-1")}
			style={autoHeight ? { height } : undefined}
		/>
	);
}
