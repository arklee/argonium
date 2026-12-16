import type { Interaction, InteractionResponse } from "@argonium/shared";
import { Check, ChevronLeft, ChevronRight, MessageCircleQuestion, Plus, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Markdown } from "@/components/Markdown";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { ASK_TEXT_LIMIT, type AskDraft, prepareAskAnswer } from "@/lib/ask-answer";
import { cn } from "@/lib/utils";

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
	interaction,
	onRespond,
}: {
	interaction: Extract<Interaction, { kind: "ask" }>;
	onRespond: (response: InteractionResponse) => void;
}) {
	const { t } = useTranslation();
	const [answers, setAnswers] = useState<AskDraft[]>(() =>
		interaction.prompts.map((p) => ({
			id: p.id,
			selections: [],
			customAnswer: "",
			notes: "",
			other: false,
			notesOpen: false,
		})),
	);
	const [page, setPage] = useState(0);
	const sectionRef = useRef<HTMLElement>(null);
	const prompt = interaction.prompts[page]!;
	const answer = answers[page]!;
	const inputId = `${interaction.id}-${prompt.id}`;
	const lastPage = page === answers.length - 1;
	const prepared = answers.map((draft, i) => prepareAskAnswer(interaction.prompts[i]!, draft));
	const canSubmit = prepared.every((a) => a.complete && !a.tooLong);

	const submit = () => {
		if (canSubmit) onRespond({ answers: prepared.map((a) => a.answer) });
	};

	const update = (id: string, patch: Partial<(typeof answers)[number]>) =>
		setAnswers((items) => items.map((a) => (a.id === id ? { ...a, ...patch } : a)));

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
			if (event.isComposing || event.keyCode === 229) return;
			const target = event.target as HTMLElement | null;
			const inTextInput =
				target?.tagName === "INPUT" || target?.tagName === "TEXTAREA" || target?.isContentEditable === true;

			if (inTextInput) {
				if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
					event.preventDefault();
					if (lastPage) {
						if (canSubmit) onRespond({ answers: prepared.map((a) => a.answer) });
					} else {
						setPage((p) => Math.min(answers.length - 1, p + 1));
					}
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
				setPage((p) => Math.max(0, p - 1));
				return;
			}
			if (event.key === "ArrowRight" && !lastPage) {
				event.preventDefault();
				setPage((p) => Math.min(answers.length - 1, p + 1));
				return;
			}
			if (event.key === "Enter" && !event.shiftKey) {
				event.preventDefault();
				if (lastPage) {
					if (canSubmit) onRespond({ answers: prepared.map((a) => a.answer) });
				} else if (prepared[page]?.complete && !prepared[page]?.tooLong) {
					setPage((p) => Math.min(answers.length - 1, p + 1));
				}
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
			className="rounded-xl border bg-card p-3 shadow-sm outline-none"
			aria-label={t("ask.title")}
		>
			<div className="mb-2 flex flex-wrap items-center gap-2">
				<div className="flex items-center gap-2 text-sm font-medium">
					<MessageCircleQuestion className="size-4 shrink-0 text-primary" />
					<span>{t("ask.title")}</span>
					{prompt.choices.length > 0 && (
						<span className="text-xs font-normal text-muted-foreground">
							· {t(prompt.multiple ? "ask.multiple" : "ask.single")}
						</span>
					)}
				</div>
				{answers.length > 1 ? (
					<div className="ml-auto flex items-center gap-1" role="tablist" aria-label={t("ask.title")}>
						{interaction.prompts.map((item, idx) => {
							const done = prepared[idx]?.complete && !prepared[idx]?.tooLong;
							const current = idx === page;
							return (
								<button
									key={item.id}
									type="button"
									role="tab"
									aria-selected={current}
									onClick={() => setPage(idx)}
									className={cn(
										"inline-flex h-6 min-w-6 items-center justify-center gap-1 rounded-full border px-2 text-xs font-medium transition-colors",
										current
											? "border-primary bg-primary text-primary-foreground"
											: done
												? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
												: "border-border bg-muted/40 text-muted-foreground hover:bg-muted",
									)}
								>
									<span>{idx + 1}</span>
									{done && !current && <Check className="size-3" />}
								</button>
							);
						})}
					</div>
				) : null}
			</div>

			<div key={prompt.id} className="max-h-[45vh] overflow-y-auto overscroll-contain pr-1">
				<fieldset key={prompt.id} className="min-w-0 space-y-2">
					<legend className="mb-1 select-text whitespace-pre-wrap break-words text-sm font-medium leading-snug">
						{prompt.title}
					</legend>
					{prompt.body && (
						<div className="select-text text-xs leading-relaxed text-muted-foreground">
							<Markdown text={prompt.body} />
						</div>
					)}

					{prompt.choices.length > 0 && (
						<div
							className="divide-y divide-border/60 overflow-hidden rounded-lg border border-border/80 bg-background/40"
							role="listbox"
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
											"group flex w-full cursor-pointer select-text items-start gap-2.5 px-2.5 py-2 text-left text-sm transition-colors outline-none focus-visible:bg-accent/60",
											selected ? "bg-primary/8 text-foreground" : "hover:bg-accent/50",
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
										<span className="min-w-0 flex-1 select-text whitespace-pre-wrap break-words">
											<span className="flex flex-wrap items-center gap-1.5">
												<span className="font-medium leading-snug">{label}</span>
												{recommended && (
													<span className="inline-flex items-center rounded-md bg-primary/12 px-1.5 py-0.5 text-[10px] font-medium text-primary">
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
											<kbd className="mt-0.5 hidden shrink-0 rounded border bg-muted/60 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground sm:inline-block">
												{idx + 1}
											</kbd>
										)}
									</div>
								);
							})}

							<div
								className={cn(
									"flex items-center gap-2.5 px-2.5 py-2 transition-colors",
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
									onFocus={() =>
										update(prompt.id, {
											other: true,
											selections: prompt.multiple ? answer.selections : [],
										})
									}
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
								autoFocus
							/>
						</div>
					)}

					{prompt.choices.length > 0 && (
						<div className="pt-0.5">
							{!answer.notesOpen ? (
								<button
									type="button"
									onClick={() => update(prompt.id, { notesOpen: true })}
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
										autoFocus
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
				<span className="hidden text-[11px] text-muted-foreground sm:inline">{t("ask.shortcutHint")}</span>
				<span className="flex-1" />
				{page > 0 && (
					<Button variant="outline" size="sm" onClick={() => setPage(page - 1)}>
						<ChevronLeft className="mr-1 size-3.5" />
						{t("ask.previous")}
					</Button>
				)}
				{lastPage ? (
					<Button size="sm" disabled={!canSubmit} onClick={submit}>
						{t("common.submit")}
					</Button>
				) : (
					<Button size="sm" onClick={() => setPage(page + 1)}>
						{t("ask.next")}
						<ChevronRight className="ml-1 size-3.5" />
					</Button>
				)}
			</div>
		</section>
	);
}
