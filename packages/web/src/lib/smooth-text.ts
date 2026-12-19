import { useEffect, useRef, useState } from "react";

/**
 * Pacing for streamed text. Tokens arrive in bursts (a whole sentence, sometimes hundreds of characters at once);
 * revealing them at an adaptive rate turns those bursts into a steady flow instead of blocks popping in.
 *
 * - Small backlog: drain it within TARGET_LATENCY_MS, never slower than MIN_CPS (a crisp typing pace).
 * - Large backlog (a long burst, or the tab was hidden): drain it within CATCH_UP_LATENCY_MS, capped at MAX_CPS,
 *   so the display never falls further and further behind.
 * - Stream ended: drain what is left within DRAIN_LATENCY_MS, so the reply is complete when its turn says done.
 * - Commits are throttled to ~30 fps; every commit re-renders the Markdown tree.
 */
const MIN_CPS = 80;
const MAX_CPS = 1500;
const TARGET_LATENCY_MS = 225;
const CATCH_UP_THRESHOLD = 600;
const CATCH_UP_LATENCY_MS = 150;
const DRAIN_LATENCY_MS = 100;
const COMMIT_INTERVAL_MS = 33;

/** Characters per second for the current backlog; `draining` once the stream has ended. */
export function revealRate(backlog: number, draining = false): number {
	if (draining) return Math.max(MIN_CPS, (backlog * 1000) / DRAIN_LATENCY_MS);
	if (backlog > CATCH_UP_THRESHOLD) return Math.min(MAX_CPS, (backlog * 1000) / CATCH_UP_LATENCY_MS);
	return Math.max(MIN_CPS, (backlog * 1000) / TARGET_LATENCY_MS);
}

/** Next revealed length after `elapsedMs`, never splitting a surrogate pair. Fractional progress is returned too. */
export function advance(
	text: string,
	shown: number,
	carry: number,
	elapsedMs: number,
	rate = revealRate(text.length - shown),
): { shown: number; carry: number } {
	const backlog = text.length - shown;
	if (backlog <= 0) return { shown: text.length, carry: 0 };
	const budget = carry + (rate * elapsedMs) / 1000;
	const step = Math.min(backlog, Math.floor(budget));
	let next = shown + step;
	if (next < text.length && isHighSurrogate(text.charCodeAt(next - 1))) next++;
	return { shown: next, carry: next >= text.length ? 0 : budget - step };
}

function isHighSurrogate(code: number): boolean {
	return code >= 0xd800 && code <= 0xdbff;
}

export const reducedMotion = () =>
	typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/** Pace only the growing tail. At most one callback is scheduled per visible live message.
 * Mounting from history, branch replacements and reduced motion never replay earlier text. */
export function useSmoothText(text: string, streaming: boolean): { text: string; pending: boolean } {
	const [shown, setShown] = useState(text.length);
	const [animate] = useState(() => streaming && !reducedMotion());
	const target = useRef<{ text: string; drainRate?: number }>({ text });
	const cursor = useRef({ offset: text.length, carry: 0 });
	const frame = useRef<number | undefined>(undefined);
	useEffect(() => {
		if (!animate) return;
		const current = cursor.current;
		if (!text.startsWith(target.current.text)) {
			current.offset = text.length;
			current.carry = 0;
			setShown(text.length);
		}
		// Fix the rate at completion. Recomputing it from a shrinking backlog stretches 100 ms into several frames more.
		target.current = { text, drainRate: streaming ? undefined : revealRate(text.length - current.offset, true) };
		if (frame.current !== undefined || current.offset >= text.length) return;
		let last = performance.now();
		const tick = (now: number) => {
			const source = target.current;
			const elapsed = now - last;
			if (elapsed >= COMMIT_INTERVAL_MS) {
				// Bound lag on fast providers. A large paste must not take seconds to drain after completion.
				const backlog = source.text.length - current.offset;
				const step = advance(source.text, current.offset, current.carry, elapsed, source.drainRate);
				current.offset = backlog > MAX_CPS || reducedMotion() ? source.text.length : step.shown;
				current.carry = step.carry;
				last = now;
				setShown(current.offset);
			}
			frame.current = current.offset < source.text.length ? requestAnimationFrame(tick) : undefined;
		};
		frame.current = requestAnimationFrame(tick);
	}, [animate, text, streaming]);
	useEffect(
		() => () => {
			if (frame.current !== undefined) cancelAnimationFrame(frame.current);
			frame.current = undefined;
		},
		[],
	);
	const pending = animate && shown < text.length && text.startsWith(target.current.text);
	return { text: pending ? text.slice(0, shown) : text, pending };
}
