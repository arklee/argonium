import type { SessionScope } from "@argonium/gui-sdk";
import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { cn } from "cn";
import {
	ArrowDown,
	ArrowUp,
	Circle,
	CircleCheck,
	CircleDashed,
	CirclePause,
	CircleX,
	Contrast,
	Pencil,
	Plus,
	Trash2,
	X,
} from "lucide-react";
import { useState } from "react";
import { reportError } from "../common/report-error.ts";

export default function activate(host: BuiltinHost) {
	const drafts = new TodoDrafts();
	return host.gui.add("transcript.progress", {
		id: "todo",
		order: 10,
		component: ({ scope }) => {
			const state = scope.extension!.useState();
			if (!isTodo(state) || !state.items.length) return null;
			const cacheKey = drafts.key(scope, state.listId);
			return (
				<TodoCard
					key={JSON.stringify([scope.key, cacheKey])}
					host={host}
					scope={scope}
					state={state}
					drafts={drafts}
					cacheKey={cacheKey}
				/>
			);
		},
	});
}

interface TodoItem {
	id?: string;
	step: string;
	description?: string;
	status: "pending" | "in_progress" | "completed" | "skipped" | "failed";
}

function finished(item: TodoItem) {
	return item.status === "completed" || item.status === "skipped";
}

interface TodoState {
	listId?: string;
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

// Scope keys rotate on remount. Keep drafts within one plugin activation and
// never fall back to a call ID or session alone for legacy snapshots.
export class TodoDrafts {
	private entries = new Map<string, Draft>();

	key({ owner, display }: Pick<SessionScope, "owner" | "display">, listId?: string) {
		if (owner.readOnly || display.readOnly || !owner.id || !display.id || typeof listId !== "string" || !listId.trim())
			return undefined;
		return JSON.stringify([owner.id, display.id, listId]);
	}

	get(key?: string) {
		return key ? this.entries.get(key) : undefined;
	}

	update(key: string | undefined, previous: Draft | undefined, next: Draft | undefined) {
		if (!key) return;
		// A late save from an unmounted editor must not clear a newer draft.
		if (!next && this.entries.get(key) !== previous) return;
		this.entries.delete(key);
		if (next) this.entries.set(key, next);
		if (this.entries.size > 16) this.entries.delete(this.entries.keys().next().value!);
	}
}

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
				["pending", "in_progress", "completed", "skipped", "failed"].includes(item.status),
		)
	);
}

const control = "rounded-md p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40";

function ProgressRing({ done, total }: { done: number; total: number }) {
	return (
		<svg
			aria-hidden="true"
			className="size-3.5 shrink-0 text-primary"
			viewBox="0 0 16 16"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
		>
			<circle cx="8" cy="8" r="6" className="text-muted-foreground/30" />
			<circle
				cx="8"
				cy="8"
				r="6"
				transform="rotate(-90 8 8)"
				pathLength="1"
				strokeDasharray="1"
				strokeDashoffset={1 - done / total}
				className="transition-[stroke-dashoffset] duration-200 ease-out"
			/>
		</svg>
	);
}

function StatusIcon({ status }: { status: TodoItem["status"] | "paused" }) {
	const Icon = {
		pending: Circle,
		in_progress: Contrast,
		completed: CircleCheck,
		paused: CirclePause,
		skipped: CircleDashed,
		failed: CircleX,
	}[status];
	return (
		<span
			aria-hidden="true"
			className={cn(
				"block size-3.5 motion-safe:transition-[opacity,scale] motion-safe:duration-150",
				status === "pending" && "scale-90 opacity-60",
			)}
		>
			<Icon
				className={cn(
					"size-3.5",
					status === "in_progress" &&
						"motion-safe:animate-pulse text-primary [&>path]:fill-current [&>path]:stroke-none",
				)}
			/>
		</span>
	);
}

function TodoCard({
	host,
	scope,
	state,
	drafts,
	cacheKey,
}: {
	host: BuiltinHost;
	scope: SessionScope;
	state: TodoState;
	drafts: TodoDrafts;
	cacheKey?: string;
}) {
	const t = host.gui.useT();
	const port = scope.extension!;
	const running = scope.useOwnerStatus() === "running";
	const [busy, setBusy] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [draft, setLocalDraft] = useState(() => drafts.get(cacheKey));
	const setDraft = (next?: Draft) => {
		drafts.update(cacheKey, draft, next);
		setLocalDraft(next);
	};

	const items = state.items;
	const doneCount = items.filter((item) => item.status === "completed").length;
	const skipped = items.filter((item) => item.status === "skipped").length;
	const total = items.length - skipped;
	const activeItem = items.find((item) => item.status === "in_progress");
	const allDone = doneCount === total;

	const revision = state.actionRevision;
	const editable =
		!scope.owner.readOnly &&
		revision &&
		items.every(({ id }) => typeof id === "string" && id.length > 0) &&
		new Set(items.map(({ id }) => id)).size === items.length
			? revision
			: undefined;
	const original = items.find((item) => item.id === draft?.id);
	const stale = draft && (draft.revision !== editable || (draft.id && !original));
	const focus = activeItem ?? items.find((item) => !finished(item));
	const compact = draft ? draft.windowStart !== undefined : items.length > windowSize && !showAll;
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
		<section aria-label={t("todo.title")} className="my-2 rounded-xl border border-border/60 px-3 py-2 text-xs">
			<div className="mb-1 flex items-center gap-2 text-muted-foreground">
				{total > 0 && <ProgressRing done={doneCount} total={total} />}
				<span aria-live="polite" className="mr-auto tabular-nums">
					{total > 0 && t("todo.progress", { done: String(doneCount), total: String(total) })}
					{skipped > 0 && `${total ? " · " : ""}${t("todo.skipCount", { n: String(skipped) })}`}
				</span>
				{items.length > windowSize && !draft && (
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
			<div className="space-y-0.5 [overflow-wrap:anywhere]">
				{state.explanation && <p className="mb-1.5 text-2xs text-muted-foreground">{state.explanation}</p>}
				{visible.map((item, idx) => (
					<div
						key={item.id ?? start + idx}
						className={cn(
							"group/task flex items-start gap-2 leading-snug",
							finished(item) && "text-muted-foreground",
							item.status === "failed" && "text-destructive",
							item.status === "in_progress" && "font-medium",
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
							<StatusIcon status={item.status === "in_progress" && !running ? "paused" : item.status} />
						</span>
						<div className="min-w-0 flex-1 py-1">
							<span className={cn(finished(item) && "line-through", item.status === "skipped" && "decoration-dashed")}>
								{item.step}
							</span>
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
		</section>
	);

	function editor(value: Draft, index?: number) {
		const update = (patch: Partial<Draft>) => setDraft({ ...value, ...patch });
		const reopen = original && (finished(original) || original.status === "failed");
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
											update({ status: event.target.checked ? (reopen ? "pending" : "completed") : undefined })
										}
									/>
									{t(original?.status === "failed" ? "common.retry" : reopen ? "todo.reopen" : "todo.finish")}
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
