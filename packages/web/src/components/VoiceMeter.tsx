import { useState } from "react";
import { createStore, useStore } from "zustand";
import { meterBarHeight } from "@/lib/microphone";
import { cn } from "@/lib/utils";

/** Only the bars subscribe to each sample. The call controls need just the first one. */
export function useVoiceMeter(count: number) {
	const [meter] = useState(() => createStore<number[]>(() => []));
	const ready = useStore(meter, (samples) => samples.length > 0);
	return {
		meter,
		ready,
		reset: () => meter.setState([], true),
		push(peak: number) {
			const previous = meter.getState();
			if (previous.length && document.hidden) return;
			const height = meterBarHeight(peak);
			if (previous.length && previous.every((bar) => bar === height)) return;
			const bars = previous.length ? previous.slice(1) : Array<number>(count - 1).fill(meterBarHeight(0));
			bars.push(height);
			meter.setState(bars, true);
		},
	};
}

export function VoiceMeter({
	meter,
	className,
}: {
	meter: ReturnType<typeof useVoiceMeter>["meter"];
	className: string;
}) {
	const levels = useStore(meter);
	return (
		<div aria-hidden="true" className={cn("flex items-center gap-[2px]", className)}>
			{levels.map((height, i) => (
				<span
					key={String(i)}
					className="h-[20px] w-[2px] rounded-full bg-current motion-safe:transition-transform duration-100"
					style={{ transform: `scaleY(${height / 20})` }}
				/>
			))}
		</div>
	);
}
