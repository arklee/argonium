import { Sparkle } from "@openai/apps-sdk-ui/components/Icon";
import { ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Collapse } from "@/components/Collapse";
import { Markdown } from "@/components/Markdown";
import { PROCESS_ROW, PROCESS_ROW_HOVER } from "@/components/transcript/row";
import { useSteady } from "@/lib/steady";
import { thoughtTitle } from "@/lib/transcript/build";
import { useItemOpen } from "@/lib/transcript/disclosure";
import { cn } from "@/lib/utils";

function firstLine(text: string): string | undefined {
	const line = text
		.trimStart()
		.split(/\r?\n/, 1)[0]
		?.replace(/^[#>*\-\s]+/, "")
		.trim();
	return line ? (line.length > 80 ? `${line.slice(0, 80)}…` : line) : undefined;
}

/** A thought as one line ("Thought · heading") that opens into its text. `id`: its step key, for the open state. */
export function ThinkingBlock({ id, text, streaming }: { id: string; text: string; streaming: boolean }) {
	const { t } = useTranslation();
	const [open, setOpen] = useItemOpen(`thought:${id}`);
	// The latest bold heading the model wrote, or its first line: one glance at what it was thinking about.
	// Held steady while streaming: a new heading every few words would flicker.
	const heading = useSteady(thoughtTitle(text) ?? (streaming ? undefined : firstLine(text)), { immediate: !streaming });
	return (
		<div>
			<button
				type="button"
				onClick={() => setOpen(!open)}
				aria-expanded={open}
				className={cn("group/think", PROCESS_ROW, PROCESS_ROW_HOVER)}
			>
				<Sparkle
					aria-hidden="true"
					className={cn("size-[15px] shrink-0 transition-colors", streaming && "text-foreground")}
				/>
				<span className="shrink-0">{t(streaming ? "chat.thinkingInProgress" : "chat.thought")}</span>
				{heading && <span className="min-w-0 truncate text-muted-foreground/75">· {heading}</span>}
				<ChevronRight
					className={cn(
						"size-3.5 shrink-0 transition-transform",
						open ? "rotate-90" : "opacity-0 group-hover/think:opacity-100",
					)}
				/>
			</button>
			<Collapse
				open={open}
				className="mt-1.5 mb-1 ml-[7px] select-text border-l border-border/65 pl-3.5 text-sm leading-relaxed text-muted-foreground"
			>
				<Markdown text={text} streaming={streaming} />
			</Collapse>
		</div>
	);
}
