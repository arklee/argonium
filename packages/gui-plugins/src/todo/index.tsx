import type { SessionScope } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { cn } from "cn";
import {
	ArrowDown,
	ArrowUp,
	ChevronDown,
	ChevronRight,
	Circle,
	CircleCheck,
	CirclePause,
	Contrast,
	ListChecks,
	Pencil,
	Plus,
	Trash2,
	X,
} from "lucide-react";
import { useState } from "react";
import { reportError } from "../common/report-error.ts";

export default function activate(host: BuiltinHost) {
	return host.gui.add("transcript.progress", {
		id: "todo",
		order: 10,
		component: ({ scope }) => <TodoCard key={scope.key} host={host} scope={scope} />,
	});
}

interface TodoItem {
	id?: string;
	step: string;
	description?: string;
	status: "pending" | "in_progress" | "completed";
}

interface TodoState {
	items: TodoItem[];
	explanation?: string;
	actionRevision?: string;
	callId?: string;
}

type Draft = {
	revision: string;
	base: TodoItem[];
	windowStart?: number;
	id?: string;
	step: string;
	description: string;
	status?: "completed" | "pending";
	move?: "up" | "down";
	removing?: boolean;
};

// Rebase only when another task advanced. Never silently move across a reorder,
// discard an edit to this item, or reuse a revision rotated on a branch switch.
export function canRebase(base: TodoItem[], items: TodoItem[], id?: string) {
	if (!id || base.length !== items.length) return false;
	let changed = false;
	for (const [i, before] of base.entries()) {
		const after = items[i]!;
		if (before.id !== after.id) return false;
		if (before.status !== after.status || before.step !== after.step || before.description !== after.description) {
			if (before.id === id) return false;
			changed = true;
		}
	}
	return changed && items.some((item) => item.id === id);
}

const windowSize = 5;

function isTodo(value: unknown): value is TodoState {
	if (!value || typeof value !== "object" || !("items" in value) || !Array.isArray(value.items)) return false;
	return (
		(!("actionRevision" in value) || value.actionRevision === undefined || typeof value.actionRevision === "string") &&
		(!("explanation" in value) || value.explanation === undefined || typeof value.explanation === "string") &&
		value.items.every(
			(item) =>
				item &&
				typeof item.step === "string" &&
				(item.description === undefined || typeof item.description === "string") &&
				["pending", "in_progress", "completed"].includes(item.status),
		)
	);
}

const control = "rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40";

function TodoCard({ host, scope }: { host: BuiltinHost; scope: SessionScope }) {
	const t = host.gui.useT();
	const port = scope.extension!;
	const state = port.useState();
	const running = scope.useOwnerStatus() === "running";
	const [busy, setBusy] = useState(false);
	const [disclosure, setDisclosure] = useState<{ completed: boolean; open: boolean }>();
	const [showAll, setShowAll] = useState(false);
	const [draft, setDraft] = useState<Draft>();

	if (!isTodo(state) || state.items.length === 0) return null;

	const items = state.items;
	const doneCount = items.filter((item) => item.status === "completed").length;
	const activeItem = items.find((item) => item.status === "in_progress");
	const allDone = doneCount === items.length;

	const revision = state.actionRevision;
	const editable =
		!scope.owner.readOnly &&
		revision &&
		items.every(({ id }) => typeof id === "string" && id.length > 0) &&
		new Set(items.map(({ id }) => id)).size === items.length
			? revision
			: undefined;
	const expanded = !!draft || (disclosure?.completed === allDone ? disclosure.open : !allDone);
	const original = items.find((item) => item.id === draft?.id);
	const stale = draft && (draft.revision !== editable || (draft.id && !original));
	const focus = activeItem ?? items.find((item) => item.status === "pending");
	const compact = draft ? draft.windowStart !== undefined : items.length > windowSize && !showAll && !allDone;
	const start =
		draft?.windowStart ??
		(compact && focus ? Math.max(0, Math.min(items.indexOf(focus) - 1, items.length - windowSize)) : 0);
	const visible = compact ? items.slice(start, start + windowSize) : items;

	const submit = async (edit?: Draft) => {
		if (busy || scope.owner.readOnly || (edit && stale)) return;
		setBusy(true);
		try {
			if (!edit) {
				await port.call("clear", revision === undefined ? {} : { expectedRevision: revision });
			} else {
				const { id, step, description, status, move } = edit;
				const change: Record<string, string | true> = {};
				if (id) change.id = id;
				if (edit.removing) change.remove = true;
				else {
					if (step.trim() !== original?.step) change.step = step.trim();
					if (description.trim() !== (original?.description ?? "")) change.description = description.trim();
					if (status) change.status = status;
					if (move) change.move = move;
				}
				await port.call("edit", { expectedRevision: edit.revision, changes: [change] });
				setDraft(undefined);
			}
		} catch (error) {
			if (!scope.signal.aborted && (error as { code?: string })?.code === "conflict")
				host.notify("warning", t("todo.stale"));
			else reportError(host, t, scope, error);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="my-2 overflow-hidden rounded-xl border bg-muted/20 text-xs">
			<div className="flex items-center gap-2 px-3 py-1.5">
				<button
					type="button"
					disabled={!!draft}
					onClick={() => setDisclosure({ completed: allDone, open: !expanded })}
					aria-expanded={expanded}
					title={expanded ? t("todo.collapse") : t("todo.expand")}
					className="flex min-w-0 flex-1 items-center gap-2 text-left"
				>
					{expanded ? (
						<ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
					) : (
						<ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
					)}
					{allDone ? (
						<CircleCheck className="size-3.5 shrink-0 text-muted-foreground" />
					) : activeItem && !running ? (
						<CirclePause className="size-3.5 shrink-0 text-muted-foreground" />
					) : activeItem && !expanded ? (
						<Contrast className="size-3.5 shrink-0 text-primary [&>path]:fill-current [&>path]:stroke-none" />
					) : (
						<ListChecks className="size-3.5 shrink-0 text-muted-foreground" />
					)}
					<span className="shrink-0 font-medium tabular-nums text-foreground">
						{t("todo.progress", { done: String(doneCount), total: String(items.length) })}
					</span>
					<span className="min-w-0 flex-1 truncate text-muted-foreground">
						{allDone
							? t("todo.completed")
							: expanded
								? t(activeItem && !running ? "todo.unfinished" : "todo.title")
								: focus?.step}
					</span>
				</button>
				{expanded && !allDone && items.length > windowSize && !draft && (
					<button
						type="button"
						className={cn(control, "shrink-0")}
						aria-expanded={showAll}
						onClick={() => setShowAll(!showAll)}
					>
						{t(showAll ? "todo.focus" : "todo.all")}
					</button>
				)}
				{allDone && !scope.owner.readOnly && !draft && (
					<button
						type="button"
						onClick={() => void submit()}
						disabled={busy}
						title={t("todo.clear")}
						aria-label={t("todo.clear")}
						className="rounded p-0.5 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
					>
						<X className="size-3.5" />
					</button>
				)}
			</div>
			{expanded && (
				<div className="space-y-1 border-t bg-background/50 px-3 py-2 [overflow-wrap:anywhere]">
					{state.explanation && <p className="mb-1.5 text-2xs text-muted-foreground">{state.explanation}</p>}
					{visible.map((item, idx) => (
						<div
							key={item.id ?? start + idx}
							className={cn(
								"group/task flex items-start gap-2 leading-snug text-muted-foreground",
								item.status === "in_progress" && "font-medium text-foreground",
								item.status === "in_progress" && running && "-mx-1.5 rounded-md bg-primary/5 px-1.5",
							)}
						>
							{compact && <span className="w-4 shrink-0 py-1 text-right tabular-nums">{start + idx + 1}</span>}
							<span className="mt-1.5 shrink-0">
								<span className="sr-only">
									{t(
										item.status === "completed"
											? "todo.done"
											: item.status === "in_progress" && !running
												? "todo.unfinished"
												: `todo.${item.status}`,
									)}
								</span>
								{item.status === "completed" ? (
									<CircleCheck className="size-3.5" />
								) : item.status === "in_progress" && !running ? (
									<CirclePause className="size-3.5" />
								) : item.status === "in_progress" ? (
									<Contrast className="size-3.5 text-primary [&>path]:fill-current [&>path]:stroke-none" />
								) : (
									<Circle className="size-3.5 text-muted-foreground/60" />
								)}
							</span>
							<div className="min-w-0 flex-1 py-1">
								<span className={cn(item.status === "completed" && "line-through")}>{item.step}</span>
								{item.description && (!compact || item === focus) && (
									<p className="mt-0.5 whitespace-pre-wrap font-normal text-muted-foreground">{item.description}</p>
								)}
								{draft && draft.id === item.id && !stale && editor(draft, start + idx)}
							</div>
							{editable && !draft && (
								<button
									type="button"
									className={cn(
										control,
										"opacity-0 group-hover/task:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100",
									)}
									disabled={busy}
									aria-label={t("todo.edit", { step: item.step })}
									onClick={() =>
										setDraft({
											revision: editable,
											base: items,
											windowStart: compact ? start : undefined,
											id: item.id,
											step: item.step,
											description: item.description ?? "",
										})
									}
								>
									<Pencil className="size-3.5" />
								</button>
							)}
						</div>
					))}
					{editable && !draft && items.length < 50 && (
						<button
							type="button"
							disabled={busy}
							className={cn(control, "flex items-center gap-1")}
							onClick={() =>
								setDraft({
									revision: editable,
									base: items,
									windowStart: compact ? start : undefined,
									step: "",
									description: "",
								})
							}
						>
							<Plus className="size-3.5" /> {t("todo.add")}
						</button>
					)}
					{draft && !draft.id && !stale && editor(draft)}
					{stale && !busy && (
						<div role="alert" className="space-y-1">
							{t("todo.stale")}
							{!draft.removing && (
								<p className="select-text whitespace-pre-wrap">
									{[draft.step, draft.description].filter(Boolean).join("\n")}
								</p>
							)}
							{editable && !draft.removing && !draft.move && canRebase(draft.base, items, draft.id) && (
								<button
									type="button"
									className={control}
									onClick={() => setDraft({ ...draft, base: items, revision: editable })}
								>
									{t("todo.resumeEdit")}
								</button>
							)}
							<button type="button" className={control} onClick={() => setDraft(undefined)}>
								{t("todo.cancel")}
							</button>
						</div>
					)}
				</div>
			)}
		</div>
	);

	function editor(value: Draft, index?: number) {
		const update = (patch: Partial<Draft>) => setDraft({ ...value, ...patch });
		const done = original?.status === "completed";
		const field = "w-full rounded-md border bg-background px-2 py-1.5";
		return (
			<fieldset disabled={busy} className="mt-2 min-w-0 space-y-2 font-normal text-foreground">
				{value.removing ? (
					<p role="alert">{t("todo.confirmRemove")}</p>
				) : (
					<>
						<input
							autoFocus
							maxLength={1000}
							className={field}
							aria-label={t("todo.step")}
							placeholder={t("todo.step")}
							value={value.step}
							onChange={(event) => update({ step: event.target.value })}
						/>
						<textarea
							maxLength={2000}
							className={field}
							rows={2}
							aria-label={t("todo.description")}
							placeholder={t("todo.description")}
							value={value.description}
							onChange={(event) => update({ description: event.target.value })}
						/>
						{index !== undefined && (
							<div className="flex flex-wrap items-center gap-1">
								<label className="mr-auto flex items-center gap-1">
									<input
										type="checkbox"
										checked={!!value.status}
										onChange={(event) =>
											update({ status: event.target.checked ? (done ? "pending" : "completed") : undefined })
										}
									/>
									{done ? t("todo.reopen") : t("todo.finish")}
								</label>
								{(["up", "down"] as const).map((move) => (
									<button
										key={move}
										type="button"
										className={cn(control, "aria-pressed:bg-primary/15 aria-pressed:text-primary")}
										aria-label={t(`todo.${move}`)}
										title={t(`todo.${move}`)}
										aria-pressed={value.move === move}
										disabled={move === "up" ? index === 0 : index === items.length - 1}
										onClick={() => update({ move: value.move === move ? undefined : move })}
									>
										{move === "up" ? <ArrowUp className="size-4" /> : <ArrowDown className="size-4" />}
									</button>
								))}
								<button
									type="button"
									className={control}
									aria-label={t("todo.remove")}
									onClick={() => update({ removing: true })}
								>
									<Trash2 className="size-4" />
								</button>
							</div>
						)}
					</>
				)}
				<p className="text-muted-foreground">{t("todo.notice")}</p>
				<div className="flex justify-end gap-2">
					<button
						type="button"
						className={control}
						onClick={() => (value.removing ? update({ removing: false }) : setDraft(undefined))}
					>
						{t("todo.cancel")}
					</button>
					<button
						type="button"
						className={cn(
							"rounded-md px-3 py-1 disabled:opacity-40",
							value.removing ? "bg-destructive text-white" : "bg-primary text-primary-foreground",
						)}
						disabled={
							!value.removing &&
							(!value.step.trim() ||
								(value.step.trim() === original?.step &&
									value.description.trim() === (original.description ?? "") &&
									!value.move &&
									!value.status))
						}
						onClick={() => void submit(value)}
					>
						{value.removing ? t("todo.remove") : t("todo.save")}
					</button>
				</div>
			</fieldset>
		);
	}
}
