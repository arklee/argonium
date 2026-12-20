import type { ActivitySession } from "@argonium/gui-sdk";
import { useEffect, useRef, useState } from "react";
import type { PetState } from "./package/index.ts";

/** How long a celebration or a wince lasts before the pet settles. */
export const REACTION_MS = 4000;
/** Idle this long and it falls asleep. */
export const SLEEP_MS = 10 * 60_000;

/** The lasting mood: what still needs the user outranks what is still running. */
export function baseMood(items: readonly ActivitySession[]): "attention" | "working" | "idle" {
	if (items.some((x) => x.status === "awaiting")) return "attention";
	if (items.some((x) => x.status === "running")) return "working";
	return "idle";
}

/** A session that just finished since the previous projection; an error wins over a success. */
export function reaction(
	prev: readonly ActivitySession[],
	next: readonly ActivitySession[],
): "done" | "error" | undefined {
	const before = new Map(prev.map((x) => [x.id, x.status]));
	let result: "done" | "error" | undefined;
	for (const item of next) {
		if (item.status !== "completed" && item.status !== "error") continue;
		if (before.get(item.id) === item.status) continue;
		if (item.status === "error") return "error";
		result = "done";
	}
	return result;
}

export function usePetMood(items: readonly ActivitySession[]): PetState {
	const base = baseMood(items);
	const [react, setReact] = useState<{ mood: "done" | "error" }>();
	const [asleep, setAsleep] = useState(false);
	const prev = useRef(items);

	useEffect(() => {
		const next = reaction(prev.current, items);
		prev.current = items;
		if (next) setReact({ mood: next });
	}, [items]);

	// A subsequent list update (e.g. reading the result) must not cancel the reset.
	useEffect(() => {
		if (!react) return;
		const timer = setTimeout(() => setReact(undefined), REACTION_MS);
		return () => clearTimeout(timer);
	}, [react]);

	// Any change in activity wakes it and restarts the countdown.
	// biome-ignore lint/correctness/useExhaustiveDependencies: items is the wake-up signal.
	useEffect(() => {
		setAsleep(false);
		if (base !== "idle") return;
		const timer = setTimeout(() => setAsleep(true), SLEEP_MS);
		return () => clearTimeout(timer);
	}, [base, items]);

	if (base === "attention") return "attention";
	if (react) return react.mood;
	if (base === "working") return "working";
	return asleep ? "sleep" : "idle";
}
