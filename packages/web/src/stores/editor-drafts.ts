import { AgentClientError } from "@argonium/shared";
import type { EditorState, Text } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { create } from "zustand";
import { type Eol, restoreEol } from "@/lib/editor-text";
import { getClient, useApp } from "@/stores/app";
import { moveComments } from "@/stores/review-comments";

/**
 * Edit buffers of the side panel's files tab (decisions D42, docs/editor.md). In memory only: a buffer
 * outlives its tab's view (switching tabs, sessions or cwds) but not the page. Keyed by gateway, session, cwd
 * and the absolute path fs.readFile resolved, so tabs of the same file share one buffer.
 *
 * The CodeMirror states (doc, undo history, selection) live in a plain map beside the store: they change
 * on every keystroke and nothing renders from them. The store holds what the UI shows.
 */

/** What the buffer was loaded from or last saved as; sent back as fs.writeFile's `expected`. */
export interface Baseline {
	size: number;
	modifiedAt: number;
	hash?: string;
}

export interface Draft {
	path: string;
	base: Baseline;
	/** The text of `base`, line endings normalized: the buffer is dirty when its doc differs. */
	baseDoc: Text;
	eol: Eol;
	readOnly: boolean;
	dirty: boolean;
	saving: boolean;
	/** The file changed on disk under unsaved edits (seen by polling, or a save refused with conflict). */
	conflict?: { text?: string; base?: Baseline };
	/** The file is gone from disk while the buffer has unsaved edits. */
	deleted?: boolean;
	/** Nonce of the last open whose line anchor was scrolled to, so remounting keeps the user's position. */
	targetNonce?: number;
}

interface DraftsState {
	drafts: Record<string, Draft>;
}

export const useEditorDrafts = create<DraftsState>(() => ({ drafts: {} }));

const states = new Map<string, EditorState>();
const views = new Map<string, EditorView>();
const scrollTops = new Map<string, number>();
// A close or rename may free a key while the old buffer's save is still in flight.
const pendingWrites = new Map<string, Draft>();

export function getScrollTop(key: string): number | undefined {
	return scrollTops.get(key);
}

export function setScrollTop(key: string, scrollTop: number): void {
	scrollTops.set(key, scrollTop);
}

function environmentPrefix(id: string | undefined): string {
	const { gatewayUrl, activeSessionId } = useApp.getState();
	return `${JSON.stringify([gatewayUrl, id, activeSessionId])}\0`;
}

export function draftPrefix(cwd: string): string {
	return `${environmentPrefix(useApp.getState().environment?.id)}${cwd}\0`;
}

export function draftKey(cwd: string, path: string): string {
	return draftPrefix(cwd) + path;
}

export function getDraft(key: string): Draft | undefined {
	return useEditorDrafts.getState().drafts[key];
}

export function getEditorState(key: string): EditorState | undefined {
	return views.get(key)?.state ?? states.get(key);
}

export function patchDraft(key: string, patch: Partial<Draft>): void {
	useEditorDrafts.setState((s) => {
		const current = s.drafts[key];
		if (!current) return s;
		return { drafts: { ...s.drafts, [key]: { ...current, ...patch } } };
	});
}

export function createDraft(key: string, draft: Omit<Draft, "dirty" | "saving">, state: EditorState): void {
	states.set(key, state);
	useEditorDrafts.setState((s) => ({ drafts: { ...s.drafts, [key]: { ...draft, dirty: false, saving: false } } }));
}

/** The view showing `key`, while one is mounted; its state is the buffer's. */
export function attachView(key: string, view: EditorView | undefined): void {
	if (view) views.set(key, view);
	else {
		const mounted = views.get(key);
		if (mounted) states.set(key, mounted.state);
		views.delete(key);
	}
}

/** Record the buffer's state after a transaction and refresh its dirty flag. */
export function storeEditorState(key: string, state: EditorState): void {
	const draft = getDraft(key);
	if (!draft) return;
	states.set(key, state);
	const dirty = !state.doc.eq(draft.baseDoc);
	if (dirty !== draft.dirty) patchDraft(key, { dirty });
}

/**
 * Replace the buffer's text with `text`, as the smallest single change, so the cursor and scroll position
 * outside the changed region survive. Goes through the mounted view when there is one.
 */
export function replaceDoc(key: string, text: string): void {
	const state = getEditorState(key);
	if (!state) return;
	const old = state.doc.toString();
	if (old === text) return;
	let from = 0;
	const max = Math.min(old.length, text.length);
	while (from < max && old.charCodeAt(from) === text.charCodeAt(from)) from++;
	let oldEnd = old.length;
	let newEnd = text.length;
	while (oldEnd > from && newEnd > from && old.charCodeAt(oldEnd - 1) === text.charCodeAt(newEnd - 1)) {
		oldEnd--;
		newEnd--;
	}
	const spec = { changes: { from, to: oldEnd, insert: text.slice(from, newEnd) } };
	const view = views.get(key);
	if (view) view.dispatch(spec);
	else storeEditorState(key, state.update(spec).state);
}

export function discardDraft(key: string): void {
	pendingWrites.delete(key);
	states.delete(key);
	views.delete(key);
	scrollTops.delete(key);
	useEditorDrafts.setState((s) => {
		if (!(key in s.drafts)) return s;
		const { [key]: _, ...drafts } = s.drafts;
		return { drafts };
	});
}

/** Forget the buffers of `cwd` whose file is not among `keep` (paths of the tabs still open). */
export function pruneDrafts(cwd: string, keep: ReadonlySet<string>): void {
	const prefix = draftPrefix(cwd);
	for (const key of Object.keys(useEditorDrafts.getState().drafts)) {
		if (key.startsWith(prefix) && !keep.has(key.slice(prefix.length))) discardDraft(key);
	}
}

/** Some session in `cwd` is running a turn: its tools may be writing the same files. */
export function agentRunningIn(cwd: string): boolean {
	return Object.values(useApp.getState().sessionStates).some(
		(state) => state?.cwd === cwd && state.status === "running",
	);
}

export type SaveResult =
	| { ok: true; base: Baseline }
	| { ok: false; reason: "offline" | "conflict" | "deleted" | "stale" | "error"; message?: string };

/**
 * Write the buffer back (fs.writeFile with the baseline as `expected`). `force` overwrites a conflict or
 * recreates a deleted file. A refused save marks the draft (conflict / deleted) and never touches the buffer.
 */
export async function saveDraft(key: string, options: { force?: boolean } = {}): Promise<SaveResult> {
	const { connection } = useApp.getState();
	// The client queues requests during reconnect. A file write must never be queued for another handshake.
	if (connection?.status !== "connected") return { ok: false, reason: "offline" };
	if (!connection.capabilities.includes("fs.write") || !key.startsWith(environmentPrefix(connection.environment.id)))
		return { ok: false, reason: "error" };
	const draft = getDraft(key);
	const state = getEditorState(key);
	if (!draft || !state || draft.readOnly || draft.saving) return { ok: false, reason: "error" };
	const doc = state.doc;
	pendingWrites.set(key, draft);
	patchDraft(key, { saving: true });
	try {
		const result = await getClient().request("fs.writeFile", {
			path: draft.path,
			text: restoreEol(doc.toString(), draft.eol),
			...(draft.deleted ? {} : { expected: draft.base }),
			...(options.force ? { force: true } : {}),
		});
		if (pendingWrites.get(key) !== draft) return { ok: false, reason: "stale" };
		const base: Baseline = { size: result.size, modifiedAt: result.modifiedAt, hash: result.hash };
		// Typing may have gone on while the request was out: dirty compares against what was written.
		const current = getEditorState(key)?.doc ?? doc;
		patchDraft(key, {
			base,
			baseDoc: doc,
			dirty: !current.eq(doc),
			saving: false,
			conflict: undefined,
			deleted: false,
		});
		return { ok: true, base };
	} catch (error) {
		if (pendingWrites.get(key) !== draft) return { ok: false, reason: "stale" };
		if (error instanceof AgentClientError && error.code === "conflict") {
			patchDraft(key, { saving: false, conflict: getDraft(key)?.conflict ?? {} });
			return { ok: false, reason: "conflict" };
		}
		if (error instanceof AgentClientError && error.code === "not_found") {
			patchDraft(key, { saving: false, deleted: true });
			return { ok: false, reason: "deleted" };
		}
		patchDraft(key, { saving: false });
		if (error instanceof AgentClientError && error.code === "disconnected") return { ok: false, reason: "offline" };
		return { ok: false, reason: "error", message: error instanceof Error ? error.message : String(error) };
	} finally {
		if (pendingWrites.get(key) === draft) pendingWrites.delete(key);
	}
}

/**
 * A file or directory was renamed / moved from the file tree: buffers and their review comments follow their
 * files (see side-panel pathMoved).
 */
export function moveDrafts(cwd: string, from: string, to: string): void {
	moveComments(cwd, from, to, (path) => draftKey(cwd, path));
	const prefix = draftPrefix(cwd);
	const under = (p: string) => p === from || p.startsWith(`${from}/`) || p.startsWith(`${from}\\`);
	for (const key of Object.keys(useEditorDrafts.getState().drafts)) {
		const path = key.startsWith(prefix) ? key.slice(prefix.length) : undefined;
		if (path === undefined || !under(path)) continue;
		const moved = to + path.slice(from.length);
		const next = draftKey(cwd, moved);
		const draft = getDraft(key);
		const state = getEditorState(key);
		if (!draft || !state) continue;
		const scrollTop = scrollTops.get(key);
		discardDraft(key);
		states.set(next, state);
		if (scrollTop !== undefined) scrollTops.set(next, scrollTop);
		useEditorDrafts.setState((s) => ({ drafts: { ...s.drafts, [next]: { ...draft, path: moved, saving: false } } }));
	}
}

export function hasUnsavedDrafts(): boolean {
	return Object.values(useEditorDrafts.getState().drafts).some((d) => d.dirty);
}

// Warn before a reload or close drops unsaved drafts. The desktop shell turns this into a native dialog
// (will-prevent-unload) and, before quitting, asks through window.__argonHasUnsavedDrafts.
if (typeof window !== "undefined") {
	const onBeforeUnload = (e: BeforeUnloadEvent) => {
		if (!hasUnsavedDrafts()) return;
		e.preventDefault();
		e.returnValue = "";
	};
	window.addEventListener("beforeunload", onBeforeUnload);
	(window as Window & { __argonHasUnsavedDrafts?: () => boolean }).__argonHasUnsavedDrafts = hasUnsavedDrafts;
	import.meta.hot?.dispose(() => window.removeEventListener("beforeunload", onBeforeUnload));
}
