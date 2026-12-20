import { cn } from "@/lib/utils";

/**
 * One look for every process line (docs/transcript-redesign.md): group headers, tool calls, thoughts and
 * script lines share the height, size and two-step color (grey at rest, foreground on hover or
 * when open), so swapping one for another never moves the rows around it.
 */
export const PROCESS_ROW =
	"group/row -mx-1.5 flex h-[var(--process-row-h)] w-[calc(100%+0.75rem)] min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-sm leading-none text-muted-foreground transition-colors";

/** Added when the row opens something. */
export const PROCESS_ROW_HOVER = "hover:bg-muted/45 hover:text-foreground";

/** Shared disclosure chevron for expandable process rows: visible at rest (touch-friendly), bright on hover or open. */
export function processChevron(open: boolean): string {
	return cn(
		"size-3.5 shrink-0 opacity-60 transition-opacity group-hover/row:opacity-100 motion-safe:transition-[transform,opacity]",
		open && "rotate-90 opacity-100",
	);
}

/**
 * The panel an opened row shows: bounded, and the only thing in it that scrolls. `argon-detail` lifts the
 * height caps of the blocks inside (code, output, diffs), so a detail never nests one scroller in another.
 */
export const PROCESS_DETAIL =
	"argon-detail argon-scroll-fade mt-1 mb-1.5 max-h-[min(400px,50vh)] space-y-2 overflow-auto rounded-xl bg-muted/55 px-3 py-2";
