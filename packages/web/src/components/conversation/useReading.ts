import type { TranscriptItem } from "@argonium/shared";
import { type HTMLAttributes, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { VirtualizerHandle } from "virtua";
import { useScrollAnchor } from "@/lib/scroll-anchor";
import { readingPosition, rememberPosition, transcriptCache } from "@/lib/transcript/cache";
import { capturePosition, resolvePosition } from "@/lib/transcript/reading-position";
import type { Row } from "@/lib/transcript/types";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { findTreeNodeForEntry, useTreeView } from "@/stores/tree-view";

function itemEntryId(item: TranscriptItem): string {
	return item.entryId ?? item.id;
}

/** The entry a row stands for, for syncing the session tree with the scroll position. */
function rowEntryId(rows: readonly Row[], index: number): string | undefined {
	for (let i = Math.min(index, rows.length - 1); i >= 0; i -= 1) {
		const row = rows[i];
		if (!row || row.kind === "status") continue;
		if (row.kind === "user" || row.kind === "notice") {
			if (row.item.id !== "sending") return itemEntryId(row.item);
			continue;
		}
		if (row.kind === "turnNotice") return itemEntryId(row.item);
		const first = row.turn.items[0];
		return first ? itemEntryId(first) : undefined;
	}
	return undefined;
}

function rowHasEntry(row: Row, ids: ReadonlySet<string>): boolean {
	if (row.kind === "status") return false;
	if (row.kind === "user" || row.kind === "notice" || row.kind === "turnNotice") {
		return ids.has(itemEntryId(row.item)) || ids.has(row.item.id);
	}

	return row.turn.items.some((item) => ids.has(itemEntryId(item)) || ids.has(item.id));
}

const SCROLL_TO_BOTTOM_THRESHOLD = 32;
const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** Read position belongs to this list. Only user gestures can synchronize a side view. */
export function useReading(
	rows: readonly Row[],
	sessionId: string | undefined,
	compact: boolean | undefined,
	sending: boolean,
) {
	const rowsRef = useRef(rows);
	useLayoutEffect(() => {
		rowsRef.current = rows;
	}, [rows]);
	const choices = useMemo(() => transcriptCache(sessionId), [sessionId]);
	const scroller = useRef<HTMLElement>(null);
	const anchor = useScrollAnchor(scroller);
	const pinned = useRef(true);
	const anchorGroup = useCallback(
		(key: string) => {
			pinned.current = false;
			anchor(`group-${key}`);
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
	const locatingUntilRef = useRef(0);
	const [located, setLocated] = useState<{ key: string; smooth: boolean }>();
	const cancelLocate = useCallback(() => {
		locatingUntilRef.current = 0;
	}, []);
	const unpin = () => {
		pinned.current = false;
		clearSmoothScroll();
	};
	const cache = useMemo(() => choices.heights, [choices]);
	useLayoutEffect(() => {
		const handle = list.current;
		if (!handle) return;
		// Only the main conversation owns its position. A compact preview can be open at the same time.
		const id = compact ? undefined : sessionId;
		const saved = id && readingPosition(id);
		const target = saved && resolvePosition(rowsRef.current, saved);
		if (target) {
			// Set this before follow runs, including the first virtualizer measurements.
			pinned.current = false;
			handle.scrollToIndex(target.index, { align: "start", offset: target.offset });
		}
		return () => {
			// StrictMode may tear down the initial mount before the list has measured anything.
			if (!handle.viewportSize) return;
			choices.heights = handle.cache;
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

	const scrollToBottom = useCallback(() => {
		cancelLocate();
		const handle = list.current;
		if (!count || !handle) return;
		pinned.current = true;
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
	}, [count, clearSmoothScroll, cancelLocate]);

	// Bidirectional sync between chat transcript and session tree.
	const scrollChatRequest = useTreeView((s) =>
		!compact && sessionId && s.scrollChatRequest?.sessionId === sessionId ? s.scrollChatRequest : undefined,
	);
	// Auto-follow, replay and row measurements must never navigate the tree.
	const scrollSyncTimerRef = useRef<number | undefined>(undefined);

	function syncTreeOnGesture() {
		if (compact || !sessionId || scrollSyncTimerRef.current !== undefined) return;
		const panel = useSidePanel.getState();
		if (!panel.open || panel.tab !== "tree" || !useTreeView.getState().syncWithChat) return;
		const offset = lastOffset.current;
		scrollSyncTimerRef.current = window.setTimeout(() => {
			scrollSyncTimerRef.current = undefined;

			if (lastOffset.current === offset || performance.now() < locatingUntilRef.current) return;
			const treeState = useTreeView.getState();
			if (!treeState.syncWithChat || useApp.getState().activeSessionId !== sessionId) return;
			const panelState = useSidePanel.getState();
			if (panelState !== panel) return;
			const currentHandle = list.current;
			if (!currentHandle) return;
			const idx = currentHandle.findItemIndex(lastOffset.current + currentHandle.viewportSize * 0.35);
			const entryId = rowEntryId(rowsRef.current, idx);
			if (!entryId) return;
			const node = findTreeNodeForEntry(treeState.snapshots[sessionId], entryId);
			const current = treeState.scrollHighlight;
			if (node && (current?.sessionId !== sessionId || current.nodeId !== node.id)) {
				treeState.setScrollHighlight(sessionId, node.id);
				treeState.requestFocusNode(sessionId, node.id);
			}
		}, 100);
	}

	useEffect(() => {
		return () => {
			if (scrollSyncTimerRef.current !== undefined) {
				window.clearTimeout(scrollSyncTimerRef.current);
				scrollSyncTimerRef.current = undefined;
			}
		};
	}, []);

	useEffect(() => {
		const handle = list.current;
		if (!handle || !scrollChatRequest || scrollChatRequest.sessionId !== sessionId || count === 0) return;
		const idSet = new Set(scrollChatRequest.entryIds);
		let targetIndex = rows.findIndex((row) => rowHasEntry(row, idSet));
		if (targetIndex < 0 && scrollChatRequest.userOrdinal !== undefined) {
			let seen = 0;
			targetIndex = rows.findIndex((row) => {
				if (row.kind !== "user" || row.item.id === "sending") return false;
				return seen++ === scrollChatRequest.userOrdinal;
			});
		}
		const targetRow = rows[targetIndex];
		// Handled once: the list remounts on every session switch, and a request left in the store would scroll
		// it back to that entry each time. Kept until handled, since it may be made while the list is not
		// mounted (leaving the expanded inspector).
		if (useTreeView.getState().scrollChatRequest?.nonce !== scrollChatRequest.nonce) return;
		useTreeView.setState({ scrollChatRequest: undefined });
		if (!targetRow) return;
		pinned.current = false;
		clearSmoothScroll();
		locatingUntilRef.current = performance.now() + 900;
		const distance = Math.abs(handle.getItemOffset(targetIndex) - handle.scrollOffset);
		const smooth = !reducedMotion() && distance < handle.viewportSize * 1.5;
		handle.scrollToIndex(targetIndex, { align: "start", smooth });
		setLocated({ key: targetRow.key, smooth });
	}, [scrollChatRequest, sessionId, count, clearSmoothScroll, rows]);

	// Keep the correction and highlight alive after the one-shot store request is consumed.
	useEffect(() => {
		if (!located) return;
		const correct = window.setTimeout(
			() => {
				const handle = list.current;
				if (!handle || performance.now() >= locatingUntilRef.current) return;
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
		lastOffset.current = offset;
		syncScrollToBottom(distance);
	};
	const events: HTMLAttributes<HTMLElement> = {
		onKeyDown: (event) => {
			const target = event.target;
			if (target instanceof HTMLElement && (target.closest("input, textarea") || target.isContentEditable)) return;
			if (["ArrowUp", "ArrowDown", "PageUp", "PageDown", " ", "Home", "End"].includes(event.key)) {
				syncTreeOnGesture();
				cancelLocate();
			}
			if (event.key === "ArrowUp" || event.key === "PageUp" || (event.key === " " && event.shiftKey)) unpin();
			if (event.key !== "Home" && event.key !== "End") return;
			event.preventDefault();
			pinned.current = event.key === "End";
			if (event.key === "End") {
				clearSmoothScroll();
				setShowScrollToBottom(false);
			}
			if (count)
				list.current?.scrollToIndex(event.key === "Home" ? 0 : count - 1, {
					align: event.key === "Home" ? "start" : "end",
				});
		},
		onPointerDown: cancelLocate,
		onPointerMove: (event) => {
			if (event.buttons === 1 && event.target === event.currentTarget) syncTreeOnGesture();
		},
		onWheel: (event) => {
			if (event.deltaY !== 0) {
				syncTreeOnGesture();
				cancelLocate();
			}
			if (event.deltaY < 0) unpin();
		},
		onTouchStart: (event) => {
			touchY.current = event.touches[0]?.clientY;
		},
		onTouchMove: (event) => {
			syncTreeOnGesture();
			const y = event.touches[0]?.clientY;
			if (y !== undefined && touchY.current !== undefined && y > touchY.current) unpin();
			touchY.current = y;
		},
	};
	return { scroller, events, list, follow, onScroll, located, cache, anchorGroup, showScrollToBottom, scrollToBottom };
}
