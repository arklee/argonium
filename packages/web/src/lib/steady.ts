/**
 * Live status text that changes no faster than the eye can read it (docs/transcript-redesign.md): a shown
 * value stays at least `minMs`; what arrives meanwhile replaces any earlier waiting value, and only the
 * latest is shown when the time is up. A value marked `immediate` (a group that has finished, a status
 * that ended) shows at once.
 */

import { useEffect, useReducer, useRef, useState } from "react";

export const STEADY_MS = 800;

export interface SteadyState<T> {
	shown: T;
	shownAt: number;
	waiting?: { value: T };
}

/**
 * Next state after `value` arrives at `now`. `wakeAt`: when to call `settle` to show the waiting value.
 */
export function steadyPush<T>(
	state: SteadyState<T>,
	value: T,
	now: number,
	minMs: number,
	same: (a: T, b: T) => boolean,
	immediate = false,
): { state: SteadyState<T>; wakeAt?: number } {
	if (same(state.shown, value)) return { state: { shown: state.shown, shownAt: state.shownAt } };
	if (immediate || now - state.shownAt >= minMs) return { state: { shown: value, shownAt: now } };
	return { state: { ...state, waiting: { value } }, wakeAt: state.shownAt + minMs };
}

/** Shows the waiting value, if any. */
export function steadySettle<T>(state: SteadyState<T>, now: number): SteadyState<T> {
	return state.waiting ? { shown: state.waiting.value, shownAt: now } : state;
}

const sameValue = <T>(a: T, b: T) => Object.is(a, b);

/**
 * `value`, held steady for at least `minMs` per change. `same` decides what counts as a change (compare by
 * content for objects rebuilt on every render).
 */
export function useSteady<T>(
	value: T,
	{
		minMs = STEADY_MS,
		same = sameValue,
		immediate = false,
	}: { minMs?: number; same?: (a: T, b: T) => boolean; immediate?: boolean } = {},
): T {
	const state = useRef<SteadyState<T>>({ shown: value, shownAt: performance.now() });
	const timer = useRef<number | undefined>(undefined);
	const [, rerender] = useReducer((n: number) => n + 1, 0);

	const next = steadyPush(state.current, value, performance.now(), minMs, same, immediate);
	state.current = next.state;
	const wakeAt = next.wakeAt;

	useEffect(() => {
		window.clearTimeout(timer.current);
		timer.current = undefined;
		if (wakeAt === undefined) return;
		timer.current = window.setTimeout(
			() => {
				timer.current = undefined;
				state.current = steadySettle(state.current, performance.now());
				rerender();
			},
			Math.max(0, wakeAt - performance.now()),
		);
	});
	useEffect(() => () => window.clearTimeout(timer.current), []);

	return state.current.shown;
}

/**
 * `value`, but a change to false waits `ms`: a session that goes idle and starts again a moment later (an
 * extension continuing the run) never looks idle in between.
 */
export function useLinger(value: boolean, ms = 400): boolean {
	const [shown, setShown] = useState(value);
	useEffect(() => {
		if (value) {
			setShown(true);
			return;
		}
		const id = window.setTimeout(() => setShown(false), ms);
		return () => window.clearTimeout(id);
	}, [value, ms]);
	return value || shown;
}
