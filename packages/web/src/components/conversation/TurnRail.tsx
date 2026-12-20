import { ChevronUp } from "lucide-react";
import { memo, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Virtualizer, type VirtualizerHandle } from "virtua";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { extractLeadingFileRefs } from "@/lib/file-attachments";
import type { TurnMark as Mark } from "@/lib/transcript/rows";
import { cn } from "@/lib/utils";

const MARK_HEIGHT = 12;

const TurnMark = memo(function TurnMark({
	item,
	index,
	number,
	total,
	current,
	locate,
}: Omit<Mark, "key"> & {
	number: number;
	total: number;
	current: boolean;
	locate: (index: number) => void;
}) {
	const { t } = useTranslation();
	const { body, refs } = extractLeadingFileRefs(item.text);
	const preview = body.trim() || refs.map((ref) => ref.name).join(", ") || t("images.alt");
	const title = t("chat.turnPosition", { number, total });
	const text = preview.length > 140 ? `${preview.slice(0, 140)}…` : preview;
	return (
		<Tooltip delayDuration={100} disableHoverableContent>
			<TooltipTrigger asChild>
				<button
					type="button"
					data-turn={number}
					aria-label={`${title} · ${text}`}
					aria-current={current ? "location" : undefined}
					tabIndex={current ? 0 : -1}
					onClick={() => locate(index)}
					style={{ height: MARK_HEIGHT }}
					className="group flex w-full items-center rounded-sm pl-1.5 focus-visible:outline-1 focus-visible:-outline-offset-1"
				>
					<span
						className={cn(
							"h-0.5 rounded-full bg-foreground/30 group-hover:w-4 group-hover:bg-foreground/75 group-focus-visible:w-4 motion-safe:transition-[width,background-color]",
							number % 5 === 0 ? "w-3" : "w-2",
							current && "w-4 bg-foreground group-hover:bg-foreground",
						)}
					/>
				</button>
			</TooltipTrigger>
			<TooltipContent side="right" sideOffset={4} className="block max-w-64 py-2">
				<div className="mb-1 text-[11px] tabular-nums opacity-70">{title}</div>
				<div className="line-clamp-3 wrap-anywhere">{text}</div>
			</TooltipContent>
		</Tooltip>
	);
});

export const TurnRail = memo(function TurnRail({
	turns,
	current,
	omitted,
	locate,
	loadEarlier,
}: {
	turns: readonly Mark[];
	current: number;
	omitted: number;
	locate: (index: number) => void;
	loadEarlier?: () => void;
}) {
	const { t } = useTranslation();
	const list = useRef<VirtualizerHandle>(null);
	const total = omitted + turns.length;
	const header = Number(!!loadEarlier);
	const active = current + header;
	const loadingEarlier = useRef(0);
	useLayoutEffect(() => {
		// Loading from the rail is browsing, not a request to return to the current question.
		if (omitted < loadingEarlier.current) {
			loadingEarlier.current = 0;
			return;
		}
		list.current?.scrollToIndex(active, { align: "nearest" });
	}, [active, omitted]);
	const height = useRef(0);

	return (
		<nav
			aria-label={t("chat.turnNavigation")}
			// Center in the window below the 3rem header, but stay inside a short transcript.
			className="absolute top-[clamp(50%,50dvh_-_3rem,65%)] left-0 hidden max-h-[64%] w-6 -translate-y-1/2 overflow-y-auto overscroll-contain [overflow-anchor:none] [scrollbar-width:none] @[38rem]/transcript:block @[50rem]/transcript:left-2 @[54rem]/transcript:left-5"
			onKeyDown={(event) => {
				if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
				const target = event.target;
				if (!(target instanceof HTMLButtonElement)) return;
				event.preventDefault();
				const next = Number(target.dataset.turn) + (event.key === "ArrowUp" ? -1 : 1);
				event.currentTarget.querySelector<HTMLButtonElement>(`[data-turn="${next}"]`)?.focus();
			}}
		>
			<Virtualizer
				ref={list}
				data={{ length: turns.length + header }}
				itemSize={MARK_HEIGHT}
				keepMounted={[active]}
				onResize={() => {
					const handle = list.current;
					if (!handle || height.current === handle.viewportSize) return;
					height.current = handle.viewportSize;
					if (height.current) handle.scrollToIndex(active, { align: "nearest" });
				}}
			>
				{(_: unknown, i: number) => {
					if (i === 0 && loadEarlier)
						return (
							<button
								key="earlier"
								type="button"
								data-turn={omitted}
								title={t("common.earlierHistory")}
								tabIndex={-1}
								onClick={() => {
									loadingEarlier.current = omitted;
									loadEarlier();
								}}
								className="flex size-6 items-center justify-center text-muted-foreground hover:text-foreground"
							>
								<ChevronUp className="size-3.5" />
							</button>
						);
					const mark = turns[i - header]!;
					return (
						<TurnMark
							key={mark.key}
							index={mark.index}
							item={mark.item}
							number={omitted + i - header + 1}
							total={total}
							current={i === active}
							locate={locate}
						/>
					);
				}}
			</Virtualizer>
		</nav>
	);
});
