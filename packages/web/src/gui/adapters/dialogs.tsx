import type { ConfirmOptions, GuiDialogs, PromptOptions, Scope, SelectOption, SelectOptions } from "@argonium/gui-sdk";
import { Check } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { RenderBoundary } from "@/components/RenderBoundary";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { GuiError } from "../runtime/lifecycle";
import type { Bindings } from "./bindings";

type DialogRequest =
	| {
			id: number;
			kind: "confirm";
			options: ConfirmOptions;
			resolve: (value: boolean) => void;
	  }
	| {
			id: number;
			kind: "prompt";
			options: PromptOptions;
			resolve: (value: string | undefined) => void;
	  }
	| {
			id: number;
			kind: "select";
			options: SelectOptions;
			resolve: (value: string | undefined) => void;
	  };

let nextDialogId = 0;

export const useGuiDialogs = create<{ queue: DialogRequest[] }>(() => ({ queue: [] }));

function enqueueDialog<T>(
	scope: Scope,
	fallback: T,
	build: (id: number, settle: (value: T) => void) => DialogRequest,
): Promise<T> {
	return new Promise<T>((resolve) => {
		const id = ++nextDialogId;
		let settled = false;
		const cleanup = () => {
			scope.signal.removeEventListener("abort", onAbort);
			useGuiDialogs.setState((s) => ({ queue: s.queue.filter((item) => item.id !== id) }));
		};
		const settle = (value: T) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve(value);
		};
		const onAbort = () => settle(fallback);
		if (scope.signal.aborted) {
			resolve(fallback);
			return;
		}
		scope.signal.addEventListener("abort", onAbort, { once: true });
		const request = build(id, settle);
		useGuiDialogs.setState((s) => ({ queue: [...s.queue, request] }));
	});
}

function isOptionalText(value: unknown) {
	return value === undefined || typeof value === "string";
}

/** Snapshot extension-owned inputs before validation so queued dialogs cannot change afterwards. */
function checkedOptions<T extends ConfirmOptions | PromptOptions | SelectOptions>(
	options: T,
	strings: (keyof T)[],
	flags: (keyof T)[] = [],
): T {
	const copy = { ...options };
	if (typeof copy.title !== "string" || !copy.title.trim()) {
		throw new GuiError("invalid", "Dialog title must be a non-empty string");
	}
	if (
		!isOptionalText(copy.description) ||
		strings.some((key) => !isOptionalText(copy[key])) ||
		flags.some((key) => copy[key] !== undefined && typeof copy[key] !== "boolean")
	)
		throw new GuiError("invalid", "Invalid dialog option");
	return copy;
}

function checkedSelect(options: SelectOptions): SelectOptions {
	const copy = checkedOptions(options, ["current", "placeholder"]);
	if (!Array.isArray(copy.options) || !copy.options.length) throw new GuiError("invalid", "Expected select options");
	// Filtering, rendering and keyboard navigation must all use the same grouped order.
	const groups = new Map<string | undefined, SelectOption[]>();
	for (const item of copy.options) {
		const { value, label, description, group } = item ?? {};
		if (
			typeof value !== "string" ||
			typeof label !== "string" ||
			!isOptionalText(description) ||
			!isOptionalText(group)
		) {
			throw new GuiError("invalid", "Invalid select option");
		}
		const items = groups.get(group) ?? [];
		items.push({ value, label, description, group });
		groups.set(group, items);
	}
	return { ...copy, options: [...groups.values()].flat() };
}

export function createDialogs(bindings: Bindings): GuiDialogs {
	const api: GuiDialogs = {
		confirm(scope, input) {
			bindings.requireAlive(scope);
			const options = checkedOptions(input, ["confirmLabel", "cancelLabel"], ["danger"]);
			return enqueueDialog(scope, false, (id, resolve) => ({ id, kind: "confirm", options, resolve }));
		},
		prompt(scope, input) {
			bindings.requireAlive(scope);
			const options = checkedOptions(
				input,
				["placeholder", "defaultValue", "submitLabel", "cancelLabel"],
				["secret", "multiline"],
			);
			if (options.secret && options.multiline) throw new GuiError("invalid", "Secret prompts must be single-line");
			return enqueueDialog<string | undefined>(scope, undefined, (id, resolve) => ({
				id,
				kind: "prompt",
				options,
				resolve,
			}));
		},
		select(scope, input) {
			bindings.requireAlive(scope);
			const options = checkedSelect(input);
			return enqueueDialog<string | undefined>(scope, undefined, (id, resolve) => ({
				id,
				kind: "select",
				options,
				resolve,
			}));
		},
	};
	return Object.freeze(api);
}

function ConfirmView({ request }: { request: Extract<DialogRequest, { kind: "confirm" }> }) {
	const { t } = useTranslation();
	const { options, resolve } = request;
	const cancelRef = useRef<HTMLButtonElement>(null);
	const confirmRef = useRef<HTMLButtonElement>(null);

	return (
		<Dialog open onOpenChange={(open) => !open && resolve(false)}>
			<DialogContent
				className="sm:max-w-md"
				{...(options.description ? {} : { "aria-describedby": undefined })}
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					(options.danger ? cancelRef : confirmRef).current?.focus();
				}}
			>
				<DialogTitle>{options.title}</DialogTitle>
				{options.description && <DialogDescription>{options.description}</DialogDescription>}
				<DialogFooter>
					<Button ref={cancelRef} variant="outline" onClick={() => resolve(false)}>
						{options.cancelLabel ?? t("common.cancel")}
					</Button>
					<Button ref={confirmRef} variant={options.danger ? "destructive" : "default"} onClick={() => resolve(true)}>
						{options.confirmLabel ?? t("gui.dialogs.confirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function PromptView({ request }: { request: Extract<DialogRequest, { kind: "prompt" }> }) {
	const { t } = useTranslation();
	const { options, resolve } = request;
	const [value, setValue] = useState(options.defaultValue ?? "");

	const submit = () => resolve(value);

	return (
		<Dialog open onOpenChange={(open) => !open && resolve(undefined)}>
			<DialogContent className="sm:max-w-md" {...(options.description ? {} : { "aria-describedby": undefined })}>
				<DialogTitle>{options.title}</DialogTitle>
				{options.description && <DialogDescription>{options.description}</DialogDescription>}
				{options.multiline ? (
					<Textarea
						autoFocus
						rows={4}
						value={value}
						placeholder={options.placeholder}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
								e.preventDefault();
								submit();
							}
						}}
					/>
				) : (
					<Input
						autoFocus
						type={options.secret ? "password" : "text"}
						value={value}
						placeholder={options.placeholder}
						onChange={(e) => setValue(e.target.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing) return;
							if (e.key === "Enter") {
								e.preventDefault();
								submit();
							}
						}}
					/>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={() => resolve(undefined)}>
						{options.cancelLabel ?? t("common.cancel")}
					</Button>
					<Button onClick={submit}>{options.submitLabel ?? t("common.submit")}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function SelectView({ request }: { request: Extract<DialogRequest, { kind: "select" }> }) {
	const { t } = useTranslation();
	const { options, resolve } = request;
	const [query, setQuery] = useState("");
	const [activeIndex, setActiveIndex] = useState(0);
	const listRef = useRef<HTMLDivElement>(null);

	const filtered = useMemo(() => {
		const q = query.trim().toLowerCase();
		if (!q) return options.options;
		return options.options.filter(
			(item) =>
				item.label.toLowerCase().includes(q) ||
				item.description?.toLowerCase().includes(q) ||
				item.group?.toLowerCase().includes(q),
		);
	}, [options.options, query]);

	useEffect(() => {
		if (!query.trim() && options.current !== undefined) {
			const currentIdx = filtered.findIndex((o) => o.value === options.current);
			setActiveIndex(Math.max(currentIdx, 0));
			return;
		}
		setActiveIndex(0);
	}, [filtered, options.current, query]);

	useEffect(() => {
		listRef.current?.querySelector(`[data-index="${activeIndex}"]`)?.scrollIntoView({ block: "nearest" });
	}, [activeIndex]);

	return (
		<Dialog open onOpenChange={(open) => !open && resolve(undefined)}>
			<DialogContent className="sm:max-w-md" {...(options.description ? {} : { "aria-describedby": undefined })}>
				<DialogTitle>{options.title}</DialogTitle>
				{options.description && <DialogDescription>{options.description}</DialogDescription>}
				<Input
					autoFocus
					value={query}
					placeholder={options.placeholder ?? t("gui.dialogs.searchPlaceholder")}
					onChange={(e) => setQuery(e.target.value)}
					onKeyDown={(e) => {
						if (e.nativeEvent.isComposing) return;
						if (e.key === "ArrowDown" && filtered.length > 0) {
							e.preventDefault();
							setActiveIndex((i) => (i + 1) % filtered.length);
						} else if (e.key === "ArrowUp" && filtered.length > 0) {
							e.preventDefault();
							setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
						} else if (e.key === "Enter" && filtered.length > 0) {
							e.preventDefault();
							const picked = filtered[Math.min(activeIndex, filtered.length - 1)];
							if (picked) resolve(picked.value);
						}
					}}
				/>
				<div ref={listRef} role="listbox" className="max-h-64 overflow-y-auto rounded-lg border p-1">
					{filtered.length === 0 ? (
						<div className="px-3 py-6 text-center text-xs text-muted-foreground">{t("gui.dialogs.noMatches")}</div>
					) : (
						filtered.map((option, index) => {
							const selected = index === activeIndex;
							const isCurrent = options.current === option.value;
							return (
								<div key={option.value}>
									{option.group && option.group !== filtered[index - 1]?.group && (
										<div className="px-2 py-1 text-[11px] font-medium text-muted-foreground">{option.group}</div>
									)}
									<button
										type="button"
										role="option"
										aria-selected={selected}
										data-index={index}
										onMouseEnter={() => setActiveIndex(index)}
										onClick={() => resolve(option.value)}
										className={cn(
											"flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm",
											selected && "bg-accent text-accent-foreground",
										)}
									>
										<div className="min-w-0 flex-1">
											<div className="truncate font-medium">{option.label}</div>
											{option.description && (
												<div className="truncate text-xs text-muted-foreground">{option.description}</div>
											)}
										</div>
										{isCurrent && <Check className="size-4 shrink-0 text-primary" />}
									</button>
								</div>
							);
						})
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}

export function GuiDialogHost() {
	const current = useSyncExternalStore(
		useGuiDialogs.subscribe,
		() => useGuiDialogs.getState().queue[0],
		() => useGuiDialogs.getState().queue[0],
	);
	if (!current) return null;
	const cancel = () => {
		if (current.kind === "confirm") current.resolve(false);
		else current.resolve(undefined);
	};
	return (
		<RenderBoundary key={current.id} fallback={() => null} onError={cancel}>
			{current.kind === "confirm" ? (
				<ConfirmView request={current} />
			) : current.kind === "prompt" ? (
				<PromptView request={current} />
			) : (
				<SelectView request={current} />
			)}
		</RenderBoundary>
	);
}
