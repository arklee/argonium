/**
 * Large pastes shown as a marker in the composer (roadmap "粘贴大段文本时折叠显示", like pi's editor):
 * the textarea holds `[paste #1 +123 lines]`, the full text rides along and replaces the marker when
 * the message is sent, so the model sees the original. Client-only; the protocol never sees markers.
 */
import { type RefObject, useCallback, useMemo, useRef, useState } from "react";
import { t } from "@/i18n";

/** pi's thresholds: more than 10 lines or more than 1000 characters. */
const MAX_LINES = 10;
const MAX_CHARS = 1000;

export interface Paste {
	id: number;
	text: string;
	/** The exact text standing in for it in the composer. */
	marker: string;
}

export function lineCount(text: string): number {
	return text.split("\n").length;
}

export function isLargePaste(text: string): boolean {
	return lineCount(text) > MAX_LINES || text.length > MAX_CHARS;
}

export function pasteMarker(id: number, text: string): string {
	const lines = lineCount(text);
	return lines > 1 ? t("composer.pasteLines", { id, lines }) : t("composer.pasteChars", { id, chars: text.length });
}

/** The pastes whose marker is still in `text` (deleting the marker drops the paste). */
export function activePastes(text: string, pastes: readonly Paste[]): Paste[] {
	return pastes.filter((paste) => text.includes(paste.marker));
}

/** Replace each marker (its first occurrence) with the pasted text. */
export function expandPastes(text: string, pastes: readonly Paste[]): string {
	let out = text;
	for (const paste of pastes) {
		const at = out.indexOf(paste.marker);
		if (at >= 0) out = out.slice(0, at) + paste.text + out.slice(at + paste.marker.length);
	}
	return out;
}

export interface MarkerRange {
	start: number;
	end: number;
	paste: Paste;
}

/** Find the first occurrence of each paste's marker in `text`, sorted by start offset. */
export function findMarkerRanges(text: string, pastes: readonly Paste[]): MarkerRange[] {
	const ranges: MarkerRange[] = [];
	for (const paste of pastes) {
		const start = text.indexOf(paste.marker);
		if (start >= 0) {
			ranges.push({ start, end: start + paste.marker.length, paste });
		}
	}
	ranges.sort((a, b) => a.start - b.start);
	return ranges;
}

/**
 * Compute the result of Backspace or Delete when the caret or selection touches a paste marker.
 * Returns `null` when normal browser editing should proceed.
 */
export function deleteMarkerRange(
	text: string,
	start: number,
	end: number,
	key: "Backspace" | "Delete",
	pastes: readonly Paste[],
): { text: string; caret: number } | null {
	const ranges = findMarkerRanges(text, pastes);
	if (ranges.length === 0) return null;

	if (start === end) {
		const hit =
			key === "Backspace"
				? ranges.find((r) => start > r.start && start <= r.end)
				: ranges.find((r) => start >= r.start && start < r.end);
		if (!hit) return null;
		return {
			text: text.slice(0, hit.start) + text.slice(hit.end),
			caret: hit.start,
		};
	}

	let delStart = start;
	let delEnd = end;
	for (const r of ranges) {
		if (r.start < end && r.end > start) {
			if (r.start < delStart) delStart = r.start;
			if (r.end > delEnd) delEnd = r.end;
		}
	}
	if (delStart === start && delEnd === end) return null;
	return {
		text: text.slice(0, delStart) + text.slice(delEnd),
		caret: delStart,
	};
}

/** If `pos` lies strictly inside a marker, snap it to the closer boundary. */
export function snapCaretOutOfMarker(text: string, pos: number, pastes: readonly Paste[]): number {
	for (const r of findMarkerRanges(text, pastes)) {
		if (pos > r.start && pos < r.end) {
			return pos - r.start < r.end - pos ? r.start : r.end;
		}
	}
	return pos;
}

/** Move the caret across an adjacent marker in one step on ArrowLeft / ArrowRight, or `null` if not at a marker. */
export function stepCaretOverMarker(
	text: string,
	pos: number,
	direction: "left" | "right",
	pastes: readonly Paste[],
): number | null {
	for (const r of findMarkerRanges(text, pastes)) {
		if (direction === "left" && pos > r.start && pos <= r.end) return r.start;
		if (direction === "right" && pos >= r.start && pos < r.end) return r.end;
	}
	return null;
}

/**
 * Fold the large blocks of an existing text again (editing a sent message, a restored queue, a fork):
 * fenced code blocks and blank-line separated paragraphs that pass the paste thresholds become pastes.
 * The text is not known to have come from pastes, so smaller blocks and the rest stay as typed.
 */
export function collapseLargeBlocks(text: string, firstId: number): { text: string; pastes: Paste[] } {
	const pastes: Paste[] = [];
	let id = firstId;
	const fold = (block: string) => {
		if (!isLargePaste(block)) return block;
		const paste = { id, text: block, marker: pasteMarker(id, block) };
		id++;
		pastes.push(paste);
		return paste.marker;
	};
	// Fenced blocks first (they may contain blank lines), then paragraphs of what is left.
	const parts = text.split(/(^```[^\n]*\n[\s\S]*?\n```[ \t]*$)/m);
	const out = parts
		.map((part, i) =>
			i % 2 === 1
				? fold(part)
				: part
						.split(/(\n{2,})/)
						.map((p, j) => (j % 2 ? p : fold(p)))
						.join(""),
		)
		.join("");
	return { text: out, pastes };
}

const MAX_REMEMBERED = 50;
/** How recently sent messages looked in the composer, keyed by the sent (expanded) text. */
const sentFolds = new Map<string, { text: string; pastes: Paste[] }>();

/** Remember the markers of a message just sent, so editing it later shows them again exactly. */
export function rememberSentFold(sent: string, text: string, pastes: readonly Paste[]): void {
	if (pastes.length === 0) return;
	sentFolds.delete(sent);
	sentFolds.set(sent, { text, pastes: [...pastes] });
	if (sentFolds.size > MAX_REMEMBERED) sentFolds.delete(sentFolds.keys().next().value as string);
}

/**
 * The editor's starting state for a sent message: its markers as they were when it was sent from this
 * page, or else its large blocks folded by collapseLargeBlocks.
 */
export function foldForEditing(sent: string): { text: string; pastes: Paste[] } {
	const remembered = sentFolds.get(sent);
	if (remembered && expandPastes(remembered.text, remembered.pastes).trim() === sent.trim()) return remembered;
	return collapseLargeBlocks(sent, 1);
}

/**
 * Paste state for a textarea whose text lives in `text` / `setText`. `onPaste` folds a large plain-text
 * paste into a marker at the caret; `expand` gives the text to send.
 */
export function usePastes(
	text: string,
	setText: (update: (current: string) => string) => void,
	textarea: RefObject<HTMLTextAreaElement | null>,
	initial: readonly Paste[] = [],
) {
	const [pastes, setPastes] = useState<Paste[]>(() => [...initial]);
	const nextId = useRef(Math.max(0, ...initial.map((p) => p.id)) + 1);
	const active = useMemo(() => activePastes(text, pastes), [text, pastes]);

	const onPaste = useCallback(
		(e: React.ClipboardEvent<HTMLTextAreaElement>) => {
			if (e.clipboardData.files.length > 0) return;
			const pasted = e.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
			if (!isLargePaste(pasted)) return;
			e.preventDefault();
			const id = nextId.current++;
			const paste = { id, text: pasted, marker: pasteMarker(id, pasted) };
			setPastes((list) => [...list, paste]);
			const el = e.currentTarget;
			const start = el.selectionStart;
			const end = el.selectionEnd;
			setText((current) => current.slice(0, start) + paste.marker + current.slice(end));
			requestAnimationFrame(() => {
				const caret = start + paste.marker.length;
				textarea.current?.setSelectionRange(caret, caret);
			});
		},
		[setText, textarea],
	);

	/** Remove a paste and its marker. */
	const remove = useCallback(
		(id: number) => {
			const paste = pastes.find((p) => p.id === id);
			setPastes((list) => list.filter((p) => p.id !== id));
			if (paste) setText((current) => current.replace(paste.marker, ""));
		},
		[pastes, setText],
	);

	/** Set the text from elsewhere (a draft from a fork, a restored queue), folding its large blocks. */
	const replaceText = useCallback(
		(update: (current: string) => string) => {
			const folded = collapseLargeBlocks(update(text), nextId.current);
			nextId.current += folded.pastes.length;
			if (folded.pastes.length > 0) setPastes((list) => [...list, ...folded.pastes]);
			setText(() => folded.text);
		},
		[text, setText],
	);

	const onKeyDown = useCallback(
		(e: React.KeyboardEvent<HTMLTextAreaElement>): boolean => {
			if (e.nativeEvent.isComposing || active.length === 0) return false;
			const el = e.currentTarget;

			if ((e.key === "Backspace" || e.key === "Delete") && !e.metaKey && !e.ctrlKey) {
				const result = deleteMarkerRange(text, el.selectionStart, el.selectionEnd, e.key, active);
				if (!result) return false;
				e.preventDefault();
				setText(() => result.text);
				requestAnimationFrame(() => {
					textarea.current?.setSelectionRange(result.caret, result.caret);
				});
				return true;
			}

			if (
				(e.key === "ArrowLeft" || e.key === "ArrowRight") &&
				!e.shiftKey &&
				!e.metaKey &&
				!e.ctrlKey &&
				!e.altKey &&
				el.selectionStart === el.selectionEnd
			) {
				const next = stepCaretOverMarker(text, el.selectionStart, e.key === "ArrowLeft" ? "left" : "right", active);
				if (next === null) return false;
				e.preventDefault();
				el.setSelectionRange(next, next);
				return true;
			}

			return false;
		},
		[active, setText, text, textarea],
	);

	const onSelect = useCallback(
		(e: React.SyntheticEvent<HTMLTextAreaElement>) => {
			if (active.length === 0) return;
			const el = e.currentTarget;
			if (el.selectionStart !== el.selectionEnd) return;
			const snapped = snapCaretOutOfMarker(text, el.selectionStart, active);
			if (snapped !== el.selectionStart) {
				el.setSelectionRange(snapped, snapped);
			}
		},
		[active, text],
	);

	return {
		/** Pastes whose marker is in the text, for the cards and the draft. */
		pastes: active,
		onPaste,
		onKeyDown,
		onSelect,
		remove,
		replaceText,
		expand: useCallback((value: string) => expandPastes(value, active), [active]),
		/** Forget every paste (after sending). */
		clear: useCallback(() => setPastes([]), []),
	};
}
