import { create } from "zustand";
import { shallow } from "zustand/vanilla/shallow";
import type { DraggedPath } from "@/lib/file-drag";
import { useApp } from "@/stores/app";

interface Target {
	readonly sessionId: string;
	readonly cwd: string;
	readonly signal: AbortSignal;
}

interface Editor {
	insert(text: string, mode?: "transcript" | "appendTranscript"): boolean;
	addPath(item: DraggedPath, signal: AbortSignal): boolean;
	getText(): string;
	setText(text: string): boolean;
	insertText(text: string): boolean;
}

interface Composer {
	readonly signal: AbortSignal;
	insert: Editor["insert"];
	addPath(item: DraggedPath): boolean;
	getText: Editor["getText"];
	setText: Editor["setText"];
	insertText: Editor["insertText"];
}

const useRoute = create<{ target?: Target; composer?: Composer }>(() => ({}));

function destination() {
	const {
		connection,
		activeSessionId: sessionId,
		sessionStates,
		environment,
		unloadedSessions,
		syncingSessions,
	} = useApp.getState();
	if (!sessionId || connection?.status !== "connected" || environment?.id !== connection.environment.id) return;
	const session = sessionStates[sessionId];
	if (!session || session.readOnly || unloadedSessions[sessionId] || syncingSessions[sessionId]) return;
	return { connection, sessionId, cwd: session.cwd, environment: environment.id };
}

/** A route survives navigation back from the editor, but never A → B → A, even within one render. */
export function watchComposer() {
	let previous: ReturnType<typeof destination>;
	let controller: AbortController | undefined;
	function refresh() {
		const next = destination();
		if (shallow(previous, next)) return;
		previous = next;
		controller?.abort();
		controller = next ? new AbortController() : undefined;
		const target =
			next && controller ? { sessionId: next.sessionId, cwd: next.cwd, signal: controller.signal } : undefined;
		useRoute.setState({ target, composer: undefined });
	}
	const stop = useApp.subscribe(refresh);
	refresh();
	return () => {
		stop();
		controller?.abort();
		useRoute.setState({}, true);
	};
}

export function getComposerTarget() {
	return useRoute.getState().target;
}

export function useComposerTarget(cwd: string) {
	return useRoute(({ target }) => (target?.cwd === cwd ? target : undefined));
}

/** Register only the native editor after its view has mounted. No window events or implicit fallback. */
export function registerComposer(target: Target, editor: Editor) {
	if (target.signal.aborted || getComposerTarget() !== target || useRoute.getState().composer) return;
	const controller = new AbortController();
	const signal = AbortSignal.any([controller.signal, target.signal]);
	const current = (): boolean => !signal.aborted && useRoute.getState().composer === composer;
	const composer: Composer = {
		signal,
		insert: (text, mode) => current() && editor.insert(text, mode),
		addPath: (item) => current() && editor.addPath(item, signal),
		getText: () => (current() ? editor.getText() : ""),
		setText: (text) => current() && editor.setText(text),
		insertText: (text) => current() && editor.insertText(text),
	};
	useRoute.setState({ composer });
	// Wait out StrictMode's disposable mount and any fork draft replacement.
	queueMicrotask(() => {
		const id = target.sessionId;
		const { dictationDrafts, environment } = useApp.getState();
		const draft = dictationDrafts[id];
		if (!draft || draft.environmentId !== environment?.id || draft.cwd !== target.cwd) return;
		if (!composer.insert(draft.text, "appendTranscript")) return;
		useApp.setState((s) => {
			const dictationDrafts = { ...s.dictationDrafts };
			delete dictationDrafts[id];
			return { dictationDrafts };
		});
	});
	return () => {
		controller.abort();
		if (useRoute.getState().composer === composer) useRoute.setState({ composer: undefined });
	};
}

export function captureComposer(sessionId: string) {
	const { target, composer } = useRoute.getState();
	return target?.sessionId === sessionId ? composer : undefined;
}

/** Called while holding the original voice reservation, not the original editor. */
export function deliverDictation(sessionId: string, text: string, original: AbortSignal) {
	const s = useApp.getState();
	const session = s.sessionStates[sessionId];
	if (!s.environment || !session || s.voiceSessionId !== sessionId || s.voiceCapability !== "audio.transcribe") return;
	const editor = captureComposer(sessionId);
	if (editor?.insert(text, editor.signal === original ? "transcript" : "appendTranscript")) return "inserted";
	// A may still be flushing its last edit. Don't read/modify/write localStorage
	// here: a late unmount could overwrite it, and blank A and B may share a cwd.
	const draft = { text, cwd: session.cwd, environmentId: s.environment.id };
	useApp.setState({ dictationDrafts: { ...s.dictationDrafts, [sessionId]: draft } });
	return "queued";
}

export function useComposer(cwd?: string) {
	return useRoute(({ target, composer }) => (cwd === undefined || target?.cwd === cwd ? composer : undefined));
}

/** Review can return from a full-screen page. Wait only for the original session's next mount. */
export function onComposerReady(target: Target, deliver: (composer?: Composer) => void) {
	if (target.signal.aborted) return;
	const current = captureComposer(target.sessionId);
	if (current) return deliver(current);
	const stop = useRoute.subscribe(({ composer }) => {
		if (composer) queueMicrotask(check);
	});
	function cleanup() {
		stop();
		clearTimeout(timer);
		target.signal.removeEventListener("abort", cleanup);
	}
	let done = false;
	function check() {
		if (done || target.signal.aborted) return;
		done = true;
		cleanup();
		deliver(captureComposer(target.sessionId));
	}
	const timer = setTimeout(check, 1500);
	target.signal.addEventListener("abort", cleanup, { once: true });
}
