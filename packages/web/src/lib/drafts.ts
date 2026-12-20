/**
 * Unsent composer text, kept per backend environment in localStorage so it survives switching
 * sessions and the full-page reload that switching environments does (docs/remote.md "切换环境").
 * Keyed by session path (stable across reloads); a session without a file yet falls back to its cwd.
 */

import type { SessionState } from "@argonium/shared";
import { isPersistedFileAttachment, type PersistedFileAttachment } from "@/lib/file-attachments";
import { targetOf } from "@/lib/folderless";
import type { Paste } from "@/lib/pastes";

const MAX_DRAFTS = 50;

interface Stored {
	/** `pastes`: folded large pastes whose markers are in `text` (lib/pastes.ts). */
	[key: string]: { text: string; at: number; pastes?: Paste[]; files?: PersistedFileAttachment[] };
}

export interface Draft {
	text: string;
	pastes: Paste[];
	files: PersistedFileAttachment[];
}

const storageKey = (environmentId: string) => `argon.drafts.${environmentId}`;

/**
 * A session with no messages yet keeps its draft per folder, not per file: the blank session behind the
 * new-session screen may be unloaded or recreated, and the text must still be there when the user comes back.
 */
export function draftKey(session: Pick<SessionState, "sessionPath" | "cwd" | "folderless" | "items">): string {
	// Folderless: one draft for "No folder", not one per directory (each new session gets its own).
	if (session.items.length === 0 || !session.sessionPath) return `new:${targetOf(session)}`;
	return session.sessionPath;
}

/** Keep the usual recoverable folder draft for the first blank. A second
 * simultaneous blank (e.g. /new during dictation) must not read or flush over it. */
export function composerDraftKey(session: SessionState, sessions: Record<string, SessionState>): string {
	const key = draftKey(session);
	if (!key.startsWith("new:")) return key;
	for (const other of Object.values(sessions)) {
		if (other.sessionId === session.sessionId) break;
		if (!other.readOnly && draftKey(other) === key) return `blank:${session.sessionId}`;
	}
	return key;
}

/** The folder (or FOLDERLESS) of the most recently edited new-session draft, if any. */
export function latestNewSessionDraft(environmentId: string | undefined): string | undefined {
	if (!environmentId) return undefined;
	let best: { cwd: string; at: number } | undefined;
	for (const [key, entry] of Object.entries(read(environmentId))) {
		if (!key.startsWith("new:") || typeof entry?.text !== "string" || !entry.text.trim()) continue;
		if (!best || entry.at > best.at) best = { cwd: key.slice(4), at: entry.at };
	}
	return best?.cwd;
}

function read(environmentId: string): Stored {
	try {
		const parsed = JSON.parse(localStorage.getItem(storageKey(environmentId)) ?? "{}") as unknown;
		return parsed && typeof parsed === "object" ? (parsed as Stored) : {};
	} catch {
		return {};
	}
}

function isPaste(value: unknown): value is Paste {
	const p = value as Paste;
	return !!p && typeof p.id === "number" && typeof p.text === "string" && typeof p.marker === "string";
}

export function loadDraft(environmentId: string | undefined, key: string): Draft {
	if (!environmentId) return { text: "", pastes: [], files: [] };
	const entry = read(environmentId)[key];
	if (typeof entry?.text !== "string") return { text: "", pastes: [], files: [] };
	return {
		text: entry.text,
		pastes: Array.isArray(entry.pastes) ? entry.pastes.filter(isPaste) : [],
		files: Array.isArray(entry.files) ? entry.files.filter(isPersistedFileAttachment) : [],
	};
}

export function saveDraft(
	environmentId: string | undefined,
	key: string,
	text: string,
	pastes: Paste[] = [],
	files: PersistedFileAttachment[] = [],
): void {
	if (!environmentId) return;
	const drafts = read(environmentId);
	if (text.trim() || files.length > 0) {
		drafts[key] = {
			text,
			at: Date.now(),
			...(pastes.length ? { pastes } : {}),
			...(files.length ? { files } : {}),
		};
	} else if (key in drafts) delete drafts[key];
	else return;
	const keys = Object.keys(drafts);
	if (keys.length > MAX_DRAFTS) {
		keys.sort((a, b) => drafts[a]!.at - drafts[b]!.at);
		for (const old of keys.slice(0, keys.length - MAX_DRAFTS)) delete drafts[old];
	}
	try {
		if (Object.keys(drafts).length === 0) localStorage.removeItem(storageKey(environmentId));
		else localStorage.setItem(storageKey(environmentId), JSON.stringify(drafts));
	} catch {
		// Storage full or unavailable: drafts are a convenience, never block typing.
	}
}
