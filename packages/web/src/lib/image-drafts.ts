import type { ImageData } from "@argonium/shared";
import { create } from "zustand";
import { useApp } from "@/stores/app";
import { canWorkIn, useUsers } from "@/stores/users";

export interface ImageAttachment extends ImageData {
	id: string;
	name: string;
}

interface Slot {
	id: string;
	name: string;
	bytes: number;
	image?: ImageAttachment;
}

interface Draft {
	cwd: string;
	slots: Slot[];
	sending?: { submitted: Slot[] };
}

// Window-local only. Charge encoded length, with a floor to bound the number of tiny images too.
export const IMAGE_BUDGET_MB = 64;
const budget = IMAGE_BUDGET_MB * 1024 * 1024;
const charge = (length: number) => Math.max(1024 * 1024, length);
// Removed slots cannot publish, but FileReader/RPC may still be allocating their results.
let readingBytes = 0;
export const useImageDrafts = create<Map<string, Draft>>(() => new Map());

function put(id: string, draft?: Draft) {
	const next = new Map(useImageDrafts.getState());
	if (draft && (draft.slots.length || draft.sending)) next.set(id, draft);
	else next.delete(id);
	useImageDrafts.setState(next, true);
}

function reset() {
	if (useImageDrafts.getState().size) useImageDrafts.setState(new Map(), true);
}

// Mirror eviction is not deletion. Only a missing saved session counts: includeEmptyId
// makes a blank session disappear from sessions.list as soon as it loses focus.
function watch() {
	const app = useApp.subscribe((next, prev) => {
		if (!useImageDrafts.getState().size) return;
		if (
			!next.connection ||
			next.connection.status === "failed" ||
			next.memberView ||
			next.gatewayUrl !== prev.gatewayUrl ||
			next.environment?.id !== prev.environment?.id
		) {
			reset();
			return;
		}
		for (const [id, draft] of useImageDrafts.getState()) {
			const session = next.sessionStates[id];
			if (
				session?.readOnly ||
				(session && session.cwd !== draft.cwd) ||
				(next.sessions !== prev.sessions &&
					prev.sessions.some((s) => s.sessionId === id && s.messageCount > 0) &&
					!next.sessions.some((s) => s.sessionId === id))
			)
				put(id);
		}
	});
	const users = useUsers.subscribe((next, prev) => {
		const me = next.users.find((user) => user.current);
		if (me?.id !== prev.users.find((user) => user.current)?.id) return reset();
		for (const [id, draft] of useImageDrafts.getState()) {
			if (!canWorkIn(me, next.loaded, draft.cwd)) put(id);
		}
	});
	return () => {
		app();
		users();
	};
}

let stop: (() => void) | undefined;
if (import.meta.hot) import.meta.hot.dispose(() => stop?.());

export function removeImage(sessionId: string, id: string) {
	const draft = useImageDrafts.getState().get(sessionId);
	if (draft) put(sessionId, { ...draft, slots: draft.slots.filter((slot) => slot.id !== id) });
}

/** Reserve synchronously so a switch, another read or a submit cannot overtake this one. */
export async function readDraftImage(
	sessionId: string,
	name: string,
	maxBytes: number,
	read: () => Promise<ImageData>,
	onFull: () => void,
) {
	stop ??= watch();
	const app = useApp.getState();
	const session = app.sessionStates[sessionId];
	const { users, loaded } = useUsers.getState();
	const me = users.find((user) => user.current);
	if (
		!session ||
		session.readOnly ||
		app.activeSessionId !== sessionId ||
		!app.connection ||
		app.connection.status === "failed" ||
		app.memberView ||
		!canWorkIn(me, loaded, session.cwd)
	)
		return;
	const drafts = useImageDrafts.getState();
	const slot: Slot = { id: crypto.randomUUID(), name, bytes: charge(4 * Math.ceil(maxBytes / 3)) };
	let total = readingBytes + slot.bytes;
	for (const draft of drafts.values()) {
		// Removing a thumbnail during send does not release the request's copy yet.
		const slots = draft.sending ? new Set([...draft.slots, ...draft.sending.submitted]) : draft.slots;
		for (const other of slots) {
			if (other.image) total += other.bytes;
		}
	}
	if (total > budget) return onFull();
	const draft = drafts.get(sessionId) ?? { cwd: session.cwd, slots: [] };
	readingBytes += slot.bytes;
	put(sessionId, { ...draft, slots: [...draft.slots, slot] });
	try {
		const image = await read();
		const current = useImageDrafts.getState().get(sessionId);
		if (!current?.slots.includes(slot)) return;
		const bytes = charge(image.data.length);
		if (bytes > slot.bytes) {
			removeImage(sessionId, slot.id);
			return onFull();
		}
		const ready = { ...slot, bytes, image: { ...image, id: slot.id, name } };
		put(sessionId, { ...current, slots: current.slots.map((s) => (s === slot ? ready : s)) });
	} catch (error) {
		if (!useImageDrafts.getState().get(sessionId)?.slots.includes(slot)) return;
		removeImage(sessionId, slot.id);
		throw error;
	} finally {
		readingBytes -= slot.bytes;
	}
}

/** Reject stale renders and duplicate sends across remounts. Only acknowledge the captured slots. */
export function beginImageSend(sessionId: string, snapshot: Draft | undefined) {
	if (
		useApp.getState().activeSessionId !== sessionId ||
		useImageDrafts.getState().get(sessionId) !== snapshot ||
		snapshot?.sending ||
		snapshot?.slots.some((slot) => !slot.image)
	)
		return;
	if (!snapshot) return () => {};
	const sending = { submitted: snapshot.slots };
	put(sessionId, { ...snapshot, sending });
	return (success: boolean) => {
		const current = useImageDrafts.getState().get(sessionId);
		if (current?.sending !== sending) return;
		const slots = success ? current.slots.filter((slot) => !sending.submitted.includes(slot)) : current.slots;
		put(sessionId, { ...current, sending: undefined, slots });
	};
}
