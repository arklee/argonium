import type { TranscriptItem } from "@argonium/shared";
import { type HTMLAttributes, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { VirtualizerHandle } from "virtua";
import { useScrollAnchor } from "@/lib/scroll-anchor";
import { reducedMotion } from "@/lib/smooth-text";
import { readingPosition, rememberPosition, transcriptCache } from "@/lib/transcript/cache";
import { setItemOpen } from "@/lib/transcript/disclosure";
import { isPrepend } from "@/lib/transcript/page";
import { capturePosition, type ReadingPosition, resolvePosition } from "@/lib/transcript/reading-position";
import { type TurnMark, turnAtRow } from "@/lib/transcript/rows";
import type { Row } from "@/lib/transcript/types";

import { useTreeView } from "@/stores/tree-view";

function itemEntryId(item: TranscriptItem): string {
	return item.entryId ?? item.id;
}

function rowHasEntry(row: Row, ids: ReadonlySet<string>): boolean {
	if (row.kind === "status") return false;
	if (ids.has(row.key)) return true;
	if (row.kind === "user" || row.kind === "notice" || row.kind === "turnNotice") {
		return ids.has(itemEntryId(row.item)) || ids.has(row.item.id);
	}

	return row.turn.items.some((item) => ids.has(itemEntryId(item)) || ids.has(item.id));
}

const SCROLL_TO_BOTTOM_THRESHOLD = 32;

/** Read position belongs to this list. Only user gestures can synchronize a side view. */
export function useReading(
	rows: readonly Row[],
	turns: readonly TurnMark[],
	sessionId: string | undefined,
	compact: boolean | undefined,
	sending: boolean,
	reveal: ((all: boolean) => undefined | Promise<boolean>) | undefined,
	omitted: number,
) {
	const rowsRef = useRef(rows);
	const previous = rowsRef.current;
	const shift = isPrepend(previous, rows);
	useLayoutEffect(() => {
		rowsRef.current = rows;
	}, [rows]);
	const choices = useMemo(() => transcriptCache(sessionId), [sessionId]);
	const scroller = useRef<HTMLElement>(null);
	const anchor = useScrollAnchor(scroller);
	const pinned = useRef(true);
	const anchorGroup = useCallback(
		(key: string, afterFold?: (row: HTMLElement) => void) => {
			pinned.current = false;
			anchor(`group-${key}`, afterFold);
		},
		[anchor],
	);
	const selected = useCallback(() => {
		const selection = document.getSelection();
		return !!selection && !selection.isCollapsed && !!scroller.current?.contains(selection.anchorNode);
	}, []);
	const count = rows.length;
	const countRef = useRef(count);
	countRef.current = count;
	const list = useRef<VirtualizerHandle>(null);
	const locatingUntilRef = useRef(0);
	const [located, setLocated] = useState<{ key: string; smooth: boolean }>();
	const locatedTurn = useMemo(
		() => (located ? turns.findIndex((turn) => turn.key === located.key) : -1),
		[turns, located],
	);
	// Absolute ordinals stay stable when a page is prepended before the reading position.
	const lastTurn = omitted + turns.length - 1;
	const [readingTurn, setReadingTurn] = useState(lastTurn);
	const syncTurn = useCallback(() => {
		const handle = list.current;
		if (compact || !turns.length || !handle?.viewportSize) return;
		if (locatedTurn >= 0 && performance.now() < locatingUntilRef.current) {
			setReadingTurn(omitted + locatedTurn);
			return;
		}
		const bottom = handle.scrollSize - handle.scrollOffset - handle.viewportSize <= 2;
		if (pinned.current || bottom) {
			setReadingTurn(lastTurn);
			return;
		}
		// Read just below the top edge so a question entering the viewport takes over from the previous reply.
		const index = handle.findItemIndex(handle.scrollOffset + Math.min(80, handle.viewportSize / 4));
		setReadingTurn(omitted + turnAtRow(turns, index));
	}, [turns, locatedTurn, compact, omitted, lastTurn]);
	const lastOffset = useRef(0);
	const touchY = useRef<number>(undefined);
	const [showScrollToBottom, setShowScrollToBottom] = useState(false);
	const smoothScrollingToBottom = useRef(false);
	const smoothScrollTimer = useRef<number | undefined>(undefined);
	const clearSmoothScroll = useCallback(() => {
		smoothScrollingToBottom.current = false;
		if (smoothScrollTimer.current !== undefined) {
			window.clearTimeout(smoothScrollTimer.current);
			smoothScrollTimer.current = undefined;
		}
	}, []);
	useEffect(() => clearSmoothScroll, [clearSmoothScroll]);
	const syncScrollToBottom = useCallback((distance: number) => {
		setShowScrollToBottom(!pinned.current && distance > SCROLL_TO_BOTTOM_THRESHOLD);
	}, []);
	const home = useRef(false);
	const prepend = useRef<ReadingPosition | undefined>(undefined);
	const restoring = useRef(!compact && sessionId ? readingPosition(sessionId) : undefined);
	const [pageStatus, setPageStatus] = useState<"loading" | "failed">();
	const pending = useRef(false);
	const requestPage = useCallback(
		(all: boolean, retry = false) => {
			if (!reveal || pending.current || (!retry && pageStatus === "failed")) return;
			const task = reveal(all);
			if (!task) return;
			pending.current = true;
			setPageStatus("loading");
			void task
				.catch(() => false)
				.then((ok) => {
					pending.current = false;
					setPageStatus(ok ? undefined : "failed");
				});
		},
		[reveal, pageStatus],
	);
	// The page loader closes over the latest items; don't invalidate the memoized rail on every token.
	const pageLoader = useRef(requestPage);
	useLayoutEffect(() => {
		pageLoader.current = requestPage;
	}, [requestPage]);
	const loadEarlier = useCallback(() => pageLoader.current(false, true), []);
	const cancelLocate = useCallback(() => {
		locatingUntilRef.current = 0;
		home.current = false;
		restoring.current = undefined;
	}, []);
	const unpin = () => {
		pinned.current = false;
		clearSmoothScroll();
	};
	const firstKey = rows[0]?.key;
	const cache = choices.firstKey === firstKey ? choices.heights : undefined;
	useLayoutEffect(() => {
		const handle = list.current;
		if (!handle) return;
		// Only the main conversation owns its position. A compact preview can be open at the same time.
		const id = compact ? undefined : sessionId;
		const saved = id && readingPosition(id);
		const target = saved && resolvePosition(rowsRef.current, saved);
		if (target) {
			restoring.current = undefined;
			// Set this before follow runs, including the first virtualizer measurements.
			pinned.current = false;
			handle.scrollToIndex(target.index, { align: "start", offset: target.offset });
		}
		return () => {
			// StrictMode may tear down the initial mount before the list has measured anything.
			if (!handle.viewportSize) return;
			choices.heights = handle.cache;
			choices.firstKey = rowsRef.current[0]?.key;
			if (id) {
				const position = pinned.current ? undefined : capturePosition(rowsRef.current, handle);
				rememberPosition(id, choices, position);
			}
		};
	}, [choices, compact, sessionId]);
	useLayoutEffect(() => {
		if (sending) {
			cancelLocate();
			pinned.current = true;
			clearSmoothScroll();
			setShowScrollToBottom(false);
		}
	}, [sending, clearSmoothScroll, cancelLocate]);
	const follow = useCallback(() => {
		if (smoothScrollingToBottom.current) return;
		const handle = list.current;
		if (pinned.current && count && !selected()) {
			handle?.scrollToIndex(count - 1, { align: "end" });
			setShowScrollToBottom(false);
			return;
		}
		if (!pinned.current && handle) {
			const distance = handle.scrollSize - handle.scrollOffset - handle.viewportSize;
			syncScrollToBottom(distance);
		}
	}, [count, syncScrollToBottom, selected]);
	useLayoutEffect(follow, [follow]);
	const onResize = () => {
		const handle = list.current;
		// After a history truncation the remaining page may not even have a scrollbar.
		if (reveal && handle?.viewportSize && handle.scrollSize <= handle.viewportSize) requestPage(false);
		follow();
		syncTurn();
	};
	useLayoutEffect(syncTurn, [syncTurn]);

	useLayoutEffect(() => {
		if (home.current) {
			if (reveal) return requestPage(true);
			home.current = false;
			prepend.current = undefined;
			list.current?.scrollToIndex(0, { align: "start" });
		} else if (restoring.current) {
			const target = resolvePosition(rows, restoring.current);
			if (!target && reveal) return requestPage(false);
			restoring.current = undefined;
			if (target) {
				pinned.current = false;
				list.current?.scrollToIndex(target.index, { align: "start", offset: target.offset });
			}
		} else if (prepend.current && firstKey !== previous[0]?.key) {
			// A streaming append batched with a prepend makes virtua's length-based shift inaccurate.
			const target = !shift && resolvePosition(rows, prepend.current);
			if (target && !pinned.current)
				list.current?.scrollToIndex(target.index, { align: "start", offset: target.offset });
			prepend.current = undefined;
		}
	}, [firstKey, previous, reveal, requestPage, rows, shift]);

	const scrollToBottom = useCallback(() => {
		cancelLocate();
		const handle = list.current;
		if (!count || !handle) return;
		pinned.current = true;
		syncTurn();
		setShowScrollToBottom(false);
		clearSmoothScroll();
		if (reducedMotion()) {
			handle.scrollToIndex(count - 1, { align: "end" });
			return;
		}
		smoothScrollingToBottom.current = true;
		handle.scrollToIndex(count - 1, { align: "end", smooth: true });
		smoothScrollTimer.current = window.setTimeout(() => {
			smoothScrollTimer.current = undefined;
			smoothScrollingToBottom.current = false;
			const currentHandle = list.current;
			const latest = countRef.current;
			if (!pinned.current || !currentHandle || !latest) return;
			const distance = currentHandle.scrollSize - currentHandle.scrollOffset - currentHandle.viewportSize;
			if (distance > 2) currentHandle.scrollToIndex(latest - 1, { align: "end" });
		}, 800);
	}, [count, clearSmoothScroll, cancelLocate, syncTurn]);

	const locate = useCallback(
		(index: number) => {
			const handle = list.current;
			const row = rowsRef.current[index];
			if (!handle || !row) return;
			cancelLocate();
			// A short final turn lands at the bottom. Keep following it as the reply grows.
			const offset = handle.getItemOffset(index);
			pinned.current = index === turns.at(-1)?.index && handle.scrollSize - offset <= handle.viewportSize + 2;
			clearSmoothScroll();
			locatingUntilRef.current = performance.now() + 900;
			const distance = Math.abs(offset - handle.scrollOffset);
			const smooth = !reducedMotion() && distance < handle.viewportSize * 1.5;
			handle.scrollToIndex(index, { align: "start", smooth });
			setLocated({ key: row.key, smooth });
		},
		[cancelLocate, clearSmoothScroll, turns],
	);

	// Background jobs can jump back to the corresponding tool call.
	const scrollChatRequest = useTreeView((s) =>
		!compact && sessionId && s.scrollChatRequest?.sessionId === sessionId ? s.scrollChatRequest : undefined,
	);
	useEffect(() => {
		const handle = list.current;
		if (!handle || !scrollChatRequest || scrollChatRequest.sessionId !== sessionId || count === 0) return;
		const idSet = new Set(scrollChatRequest.entryIds);
		for (const row of rows) {
			if (row.kind === "summary" && row.hiddenKeys.some((key) => idSet.has(key))) {
				setItemOpen(sessionId, `work:${row.turn.id}`, true);
				return;
			}
		}
		let targetIndex = rows.findIndex((row) => rowHasEntry(row, idSet));
		if (targetIndex < 0 && reveal) {
			requestPage(true);
			return;
		}
		if (targetIndex < 0 && scrollChatRequest.userOrdinal !== undefined) {
			let seen = omitted;
			targetIndex = rows.findIndex((row) => {
				if (row.kind !== "user" || row.item.id === "sending") return false;
				return seen++ === scrollChatRequest.userOrdinal;
			});
		}
		// Handled once: the list remounts on every session switch, and a request left in the store would scroll
		// it back to that entry each time. Kept until handled, since the list may not be mounted yet.
		if (useTreeView.getState().scrollChatRequest?.nonce !== scrollChatRequest.nonce) return;
		useTreeView.setState({ scrollChatRequest: undefined });
		locate(targetIndex);
	}, [scrollChatRequest, sessionId, count, locate, rows, reveal, requestPage, omitted]);

	// Keep the correction and highlight alive after the one-shot store request is consumed.
	useEffect(() => {
		if (!located) return;
		const correct = window.setTimeout(
			() => {
				const handle = list.current;
				if (!handle || pinned.current || performance.now() >= locatingUntilRef.current) return;
				const index = rowsRef.current.findIndex((row) => row.key === located.key);
				if (index < 0) return;
				const offset = handle.getItemOffset(index);
				if (offset < handle.scrollOffset - 12 || offset > handle.scrollOffset + handle.viewportSize - 32) {
					handle.scrollToIndex(index, { align: "start" });
				}
			},
			located.smooth ? 420 : 120,
		);
		const flash = window.setTimeout(() => setLocated(undefined), 1600);
		return () => {
			window.clearTimeout(correct);
			window.clearTimeout(flash);
		};
	}, [located]);

	useEffect(() => {
		function onSelection() {
			if (!selected()) return;
			pinned.current = false;
			clearSmoothScroll();
		}
		document.addEventListener("selectionchange", onSelection);
		return () => document.removeEventListener("selectionchange", onSelection);
	}, [clearSmoothScroll, selected]);
	const onScroll = (offset: number) => {
		const handle = list.current;
		if (!handle) return;
		const distance = handle.scrollSize - offset - handle.viewportSize;
		// Moving up away from the bottom (e.g. dragging the scrollbar) unpins; the content shrinking under
		// a pinned view also moves up, but leaves it at the bottom. Moving down near the bottom pins again.
		if (smoothScrollingToBottom.current) {
			// Moving up during the smooth scroll can only be the user (e.g. dragging the scrollbar).
			if (offset < lastOffset.current && distance > 1) unpin();
			else if (distance <= 2) clearSmoothScroll();
		} else if (performance.now() >= locatingUntilRef.current) {
			// Programmatic jumps can move in either direction while rows are measured.
			if (offset < lastOffset.current && distance > 1) unpin();
			else if (offset > lastOffset.current && distance <= 3 && !selected()) pinned.current = true;
		}
		if (
			reveal &&
			!home.current &&
			!pinned.current &&
			offset < lastOffset.current &&
			offset < 1000 &&
			!prepend.current
		) {
			prepend.current = capturePosition(rows, handle);
			requestPage(false);
		}
		lastOffset.current = offset;
		syncScrollToBottom(distance);
		syncTurn();
	};
	const events: HTMLAttributes<HTMLElement> = {
		onClickCapture: (event) => {
			// Opening a task list is a reading gesture. Do not follow its growing bottom edge.
			const target = event.target;
			if (!(target instanceof Element)) return;
			const row = target
				.closest<HTMLElement>("button[aria-expanded]")
				?.closest<HTMLElement>('[data-kind="todo"],[data-kind="summary"]');
			if (!row?.dataset.rowKey) return;
			cancelLocate();
			unpin();
			anchor(row.dataset.rowKey);
		},
		onKeyDown: (event) => {
			const target = event.target;
			if (target instanceof HTMLElement && (target.closest("input, textarea") || target.isContentEditable)) return;
			if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", " ", "Home", "End"].includes(event.key)) {
				cancelLocate();
			}
			if (event.key === "ArrowUp" || event.key === "PageUp" || (event.key === " " && event.shiftKey)) unpin();
			if (event.key !== "Home" && event.key !== "End") return;
			event.preventDefault();
			pinned.current = event.key === "End";
			clearSmoothScroll();
			if (event.key === "Home" && reveal) {
				home.current = true;
				requestPage(true, true);
				return;
			}
			if (event.key === "End") {
				setShowScrollToBottom(false);
			}
			if (count)
				list.current?.scrollToIndex(event.key === "Home" ? 0 : count - 1, {
					align: event.key === "Home" ? "start" : "end",
				});
		},
		onPointerDown: cancelLocate,
		onWheel: (event) => {
			if (event.deltaY !== 0) {
				cancelLocate();
			}
			if (event.deltaY < 0) unpin();
		},
		onTouchStart: (event) => {
			cancelLocate();
			touchY.current = event.touches[0]?.clientY;
		},
		onTouchMove: (event) => {
			const y = event.touches[0]?.clientY;
			if (y !== undefined && touchY.current !== undefined && y > touchY.current) unpin();
			touchY.current = y;
		},
	};
	return {
		readingTurn: readingTurn < omitted || readingTurn > lastTurn ? lastTurn : readingTurn,
		locate,
		loadEarlier,
		pageStatus,
		retryPage: () => requestPage(home.current, true),
		scroller,
		events,
		virtualizer: { ref: list, onResize, onScroll, cache, shift },
		located,
		anchorGroup,
		showScrollToBottom,
		scrollToBottom,
	};
}
