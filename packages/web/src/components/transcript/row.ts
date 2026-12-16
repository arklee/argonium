/**
 * One look for every process line (docs/transcript-redesign.md): group headers, tool calls, thoughts and
 * script lines share the height, size and two-step color (grey at rest, foreground on hover or
 * when open), so swapping one for another never moves the rows around it.
 */
export const PROCESS_ROW =
	"argon-process -mx-1.5 flex h-7 w-full min-w-0 items-center gap-2 rounded-md px-1.5 text-left text-[0.9em] leading-none text-muted-foreground transition-colors";

/** Added when the row opens something. */
export const PROCESS_ROW_HOVER = "hover:bg-muted/45 hover:text-foreground";

/**
 * The panel an opened row shows: bounded, and the only thing in it that scrolls. `argon-detail` lifts the
 * height caps of the blocks inside (code, output, diffs), so a detail never nests one scroller in another.
 */
export const PROCESS_DETAIL =
	"argon-detail argon-scroll-fade mt-1 mb-1.5 max-h-[min(400px,50vh)] space-y-2 overflow-auto rounded-lg border border-border/60 bg-muted/20 px-3 py-2";
