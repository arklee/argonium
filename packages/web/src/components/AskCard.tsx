import type { Interaction, InteractionResponse } from "@argonium/shared";
import { Check, ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ASK_TEXT_LIMIT, type AskDraft, prepareAskAnswer } from "@/lib/ask-answer";
import { cn } from "@/lib/utils";
import { useInteractionDraft } from "@/stores/interaction-drafts";

function isRecommendedChoice(choice: { label: string; recommended?: boolean }): boolean {
	if (choice.recommended) return true;
	const trimmed = choice.label.trim();
	return (
		/^\(Recommended\)\s*/i.test(trimmed) ||
		/\s*\(Recommended\)$/i.test(trimmed) ||
		/^（推荐）\s*/.test(trimmed) ||
		/\s*（推荐）$/.test(trimmed)
	);
}

function stripRecommendedMarker(label: string): string {
	return label
		.trim()
		.replace(/^\(Recommended\)\s*/i, "")
		.replace(/\s*\(Recommended\)$/i, "")
		.replace(/^（推荐）\s*/, "")
		.replace(/\s*（推荐）$/, "");
}

export function AskCard({
	sessionId,
	interaction,
	onRespond,
}: {
	sessionId: string;
	interaction: Extract<Interaction, { kind: "ask" }>;
	onRespond: (response: InteractionResponse) => void;
}) {
	const { t } = useTranslation();
	const { draft, patch } = useInteractionDraft(sessionId, interaction);
	const answers =
		draft.answers ??
		interaction.prompts.map(
			(p): AskDraft => ({
				id: p.id,
				selections: [],
				customAnswer: "",
				notes: "",
				other: false,
				notesOpen: false,
			}),
		);
	const page = draft.page ?? 0;
	const setPage = (next: number) => patch({ page: next });
	const sectionRef = useRef<HTMLElement>(null);
	const prompt = interaction.prompts[page]!;
	const answer = answers[page]!;
	const inputId = `${interaction.id}-${prompt.id}`;
	const lastPage = page === answers.length - 1;
	const prepared = answers.map((draft, i) => prepareAskAnswer(interaction.prompts[i]!, draft));
	const canSubmit = prepared.every((a) => a.complete && !a.tooLong);

	const ready = prepared[page]!.complete && !prepared[page]!.tooLong;
	const advance = () => {
		if (!ready) return;
		if (!lastPage) setPage(page + 1);
		else if (canSubmit) onRespond({ answers: prepared.map((a) => a.answer) });
		else setPage(prepared.findIndex((a) => !a.complete || a.tooLong));
	};

	const update = (id: string, change: Partial<(typeof answers)[number]>) =>
		patch({ answers: answers.map((a) => (a.id === id ? { ...a, ...change } : a)) });

	const toggleChoice = (choiceId: string) => {
		if (prompt.multiple) {
			const selected = answer.selections.includes(choiceId);
			update(prompt.id, {
				selections: selected ? answer.selections.filter((id) => id !== choiceId) : [...answer.selections, choiceId],
			});
		} else {
			update(prompt.id, {
				other: false,
				selections: [choiceId],
			});
		}
	};

	useEffect(() => {
		const el = sectionRef.current;
		if (!el) return;
		const onKeyDown = (event: KeyboardEvent) => {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				event.keyCode === 229 ||
				event.repeat ||
				el.closest("fieldset:disabled")
			)
				return;
			const target = event.target as HTMLElement | null;
			const inTextInput =
				target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable === true;

			if (inTextInput) {
				if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
					event.preventDefault();
					advance();
				}
				return;
			}

			if (event.key === "Escape") {
				event.preventDefault();
				onRespond({ cancelled: true });
				return;
			}
			if (event.key === "ArrowLeft" && page > 0) {
				event.preventDefault();
				setPage(Math.max(0, page - 1));
				return;
			}
			if (event.key === "ArrowRight" && !lastPage) {
				event.preventDefault();
				setPage(Math.min(answers.length - 1, page + 1));
				return;
			}
			if (event.key === "Enter" && !event.shiftKey && !target?.closest("button")) {
				event.preventDefault();
				advance();
				return;
			}
			if (!event.metaKey && !event.ctrlKey && !event.altKey && /^[1-9]$/.test(event.key)) {
				const index = Number(event.key) - 1;
				const choice = prompt.choices[index];
				if (choice) {
					event.preventDefault();
					toggleChoice(choice.id);
				}
			}
		};
		el.addEventListener("keydown", onKeyDown);
		return () => el.removeEventListener("keydown", onKeyDown);
	});

	return (
		<section
			ref={sectionRef}
			tabIndex={-1}
			className="p-3 @min-[28rem]/request:px-4 outline-none"
			aria-label={t("ask.title")}
		>
			{answers.length > 1 && (
				<div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
					<span className="shrink-0 tabular-nums" aria-live="polite">
						{t("ask.page", { current: String(page + 1), total: String(answers.length) })}
					</span>
					<div
						className="ml-auto flex min-w-0 items-center gap-1 overflow-x-auto"
						role="tablist"
						aria-label={t("ask.title")}
					>
						{interaction.prompts.map((item, idx) => {
							const done = prepared[idx]?.complete && !prepared[idx]?.tooLong;
							const current = idx === page;
							return (
								<button
									key={item.id}
									type="button"
									role="tab"
									aria-label={t("ask.page", { current: String(idx + 1), total: String(answers.length) })}
									aria-selected={current}
									onClick={() => setPage(idx)}
									className={cn(
										"inline-flex h-6 min-w-6 shrink-0 items-center justify-center gap-1 rounded-md px-1.5 font-medium transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
										current
											? "bg-primary text-primary-foreground"
											: done
												? "bg-primary/10 text-primary hover:bg-primary/15"
												: "hover:bg-muted",
									)}
								>
									<span>{idx + 1}</span>
									{done && !current && <Check className="size-3" />}
								</button>
							);
						})}
					</div>
				</div>
			)}

			<div key={prompt.id} className="max-h-[min(38dvh,21rem)] overflow-y-auto overscroll-contain">
				<fieldset className="min-w-0 space-y-2 [overflow-wrap:anywhere]">
					<legend className="mb-1 w-full">
						<span className="flex items-start justify-between gap-2">
							<span className="min-w-0 select-text whitespace-pre-wrap text-[length:var(--content-font-size)] font-semibold leading-snug">
								{prompt.title}
							</span>
							{prompt.choices.length > 0 && (
								<span className="shrink-0 text-xs leading-5 text-muted-foreground">
									{t(prompt.multiple ? "ask.multiple" : "ask.single")}
								</span>
							)}
						</span>
					</legend>
					{prompt.body && (
						<div className="select-text text-xs leading-relaxed text-muted-foreground">
							<Markdown text={prompt.body} />
						</div>
					)}

					{prompt.choices.length > 0 && (
						<div className="overflow-hidden rounded-xl border border-border/80">
							<div
								className="divide-y divide-border/60"
								role="listbox"
								aria-label={prompt.title}
								aria-multiselectable={prompt.multiple}
							>
								{prompt.choices.map((choice, idx) => {
									const selected = answer.selections.includes(choice.id);
									const recommended = isRecommendedChoice(choice);
									const label = stripRecommendedMarker(choice.label);
									return (
										<div
											key={choice.id}
											role="option"
											aria-selected={selected}
											aria-keyshortcuts={idx < 9 ? String(idx + 1) : undefined}
											tabIndex={0}
											onClick={() => {
												if (window.getSelection()?.toString()) return;
												toggleChoice(choice.id);
											}}
											onKeyDown={(event) => {
												if (event.key === " ") {
													event.preventDefault();
													toggleChoice(choice.id);
												}
											}}
											className={cn(
												"group flex w-full cursor-pointer select-text items-start gap-2.5 px-3 py-2.5 text-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring",
												selected ? "bg-primary/10" : "hover:bg-accent/50",
											)}
										>
											<span
												aria-hidden
												className={cn(
													"mt-0.5 flex size-4 shrink-0 items-center justify-center border transition-colors",
													prompt.multiple ? "rounded-[4px]" : "rounded-full",
													selected
														? "border-primary bg-primary text-primary-foreground"
														: "border-muted-foreground/40 bg-background group-hover:border-muted-foreground",
												)}
											>
												{selected &&
													(prompt.multiple ? (
														<Check className="size-3 stroke-[2.5]" />
													) : (
														<span className="size-1.5 rounded-full bg-primary-foreground" />
													))}
											</span>
											<span className="min-w-0 flex-1 select-text whitespace-pre-wrap">
												<span className="flex flex-wrap items-center gap-1.5">
													<span className="font-medium leading-snug">{label}</span>
													{recommended && (
														<span className="rounded-md bg-primary/10 px-1.5 text-2xs font-medium text-primary">
															{t("ask.recommended")}
														</span>
													)}
												</span>
												{choice.description && (
													<span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
														{choice.description}
													</span>
												)}
											</span>
											{idx < 9 && (
												<kbd
													aria-hidden
													className="hidden shrink-0 rounded bg-muted px-1.5 text-xs leading-5 text-muted-foreground @min-[25rem]/request:inline-block"
												>
													{idx + 1}
												</kbd>
											)}
										</div>
									);
								})}
							</div>

							<div
								className={cn(
									"flex items-center gap-2.5 border-t border-border/60 px-3 py-2.5 transition-colors focus-within:ring-2 focus-within:ring-inset focus-within:ring-ring",
									answer.other ? "bg-primary/8" : "hover:bg-accent/50",
								)}
							>
								<button
									type="button"
									aria-pressed={answer.other}
									aria-label={t("ask.other")}
									onClick={() =>
										update(prompt.id, {
											other: !answer.other,
											selections: prompt.multiple ? answer.selections : [],
										})
									}
									className={cn(
										"flex size-4 shrink-0 items-center justify-center border transition-colors",
										prompt.multiple ? "rounded-[4px]" : "rounded-full",
										answer.other
											? "border-primary bg-primary text-primary-foreground"
											: "border-muted-foreground/40 bg-background",
									)}
								>
									{answer.other &&
										(prompt.multiple ? (
											<Check className="size-3 stroke-[2.5]" />
										) : (
											<span className="size-1.5 rounded-full bg-primary-foreground" />
										))}
								</button>
								<input
									type="text"
									id={`${inputId}-other`}
									aria-label={t("ask.other")}
									value={answer.customAnswer}
									maxLength={ASK_TEXT_LIMIT}
									placeholder={prompt.placeholder ?? t("ask.otherPlaceholder")}
									onChange={(event) =>
										update(prompt.id, {
											other: true,
											selections: prompt.multiple ? answer.selections : [],
											customAnswer: event.target.value,
										})
									}
									className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
								/>
							</div>
						</div>
					)}

					{prompt.choices.length === 0 && (
						<div className="space-y-1.5">
							<label htmlFor={`${inputId}-answer`} className="sr-only">
								{t("ask.text")}
							</label>
							<Textarea
								id={`${inputId}-answer`}
								value={answer.customAnswer ?? ""}
								maxLength={ASK_TEXT_LIMIT}
								placeholder={prompt.placeholder ?? t("ask.text")}
								onChange={(event) => update(prompt.id, { customAnswer: event.target.value })}
								className="min-h-20 rounded-lg text-sm"
							/>
						</div>
					)}

					{prompt.choices.length > 0 && (
						<div className="pt-0.5">
							{!answer.notesOpen ? (
								<button
									type="button"
									onClick={() => {
										update(prompt.id, { notesOpen: true });
										requestAnimationFrame(() => document.getElementById(`${inputId}-notes`)?.focus());
									}}
									className="inline-flex items-center gap-1 rounded-md px-1.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
								>
									<Plus className="size-3" />
									<span>{t("ask.addNotes")}</span>
								</button>
							) : (
								<div className="space-y-1.5 rounded-lg border bg-muted/20 p-2">
									<div className="flex items-center justify-between">
										<label htmlFor={`${inputId}-notes`} className="text-xs font-medium text-muted-foreground">
											{t("ask.notes")}
										</label>
										<button
											type="button"
											onClick={() => update(prompt.id, { notesOpen: false, notes: "" })}
											className="rounded p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground"
											aria-label={t("common.close")}
										>
											<X className="size-3" />
										</button>
									</div>
									<Textarea
										id={`${inputId}-notes`}
										value={answer.notes ?? ""}
										maxLength={ASK_TEXT_LIMIT}
										onChange={(event) => update(prompt.id, { notes: event.target.value })}
										className="min-h-14 bg-background text-sm"
									/>
								</div>
							)}
						</div>
					)}

					{prepared[page]!.tooLong && (
						<p role="alert" className="text-xs text-destructive">
							{t("ask.tooLong", { limit: String(ASK_TEXT_LIMIT) })}
						</p>
					)}
				</fieldset>
			</div>

			<div className="mt-2.5 flex flex-wrap items-center gap-2 border-t pt-2.5">
				<Button variant="ghost" size="sm" onClick={() => onRespond({ cancelled: true })}>
					{t("common.cancel")}
				</Button>
				{prompt.choices.length > 0 && (
					<span className="hidden text-2xs text-muted-foreground @min-[38rem]/request:inline">
						{t("ask.shortcutHint")}
					</span>
				)}
				<span className="flex-1" />
				{page > 0 && (
					<Button variant="outline" size="sm" onClick={() => setPage(page - 1)}>
						<ChevronLeft className="mr-1 size-3.5" />
						{t("ask.previous")}
					</Button>
				)}
				<Button size="sm" disabled={!ready} onClick={advance}>
					{lastPage ? (ready && !canSubmit ? t("ask.unanswered") : t("common.submit")) : t("ask.next")}
					{!lastPage && <ChevronRight className="ml-1 size-3.5" />}
				</Button>
			</div>
		</section>
	);
}
