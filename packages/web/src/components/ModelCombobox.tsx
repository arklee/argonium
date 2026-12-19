import type { ModelInfo, ModelRef, ThinkingLevel } from "@argonium/shared";
import { Brain, Check, ChevronDown, Search, Settings2, Star, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatTokens } from "@/lib/format";
import { modelKey as key, modelGroups, modelRows, providerLabels } from "@/lib/model-picker";
import { cn } from "@/lib/utils";
import { useApp, useModelScope } from "@/stores/app";
import { openSettings } from "@/stores/settings";
import { useMe } from "@/stores/users";

function readStars(storage: string): string[] {
	try {
		const value = JSON.parse(localStorage.getItem(storage) ?? "[]");
		return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
	} catch {
		return [];
	}
}

// Radix settles the available height after mounting. Keep the active row visible as the pane resizes.
function reveal(node: HTMLElement | null) {
	if (!node?.parentElement) return;
	const observer = new ResizeObserver(() => node.scrollIntoView({ block: "nearest" }));
	observer.observe(node.parentElement);
	return () => observer.disconnect();
}

function ProviderList({
	groups,
	labels,
	provider,
	onChange,
}: {
	groups: Map<string, ModelInfo[]>;
	labels: Map<string, string>;
	provider: string;
	onChange: (id: string) => void;
}) {
	const { t } = useTranslation();
	const accounts = [...groups].map(([id, models]) => ({ id, name: labels.get(id), count: models.length }));
	accounts.unshift({ id: "", name: t("models.allAccounts"), count: accounts.reduce((sum, a) => sum + a.count, 0) });
	return (
		<>
			<div className="argon-scroll-fade hidden w-40 shrink-0 scroll-py-5 overflow-y-auto overscroll-contain border-r bg-muted/35 p-1.5 sm:block">
				{accounts.map(({ id, name, count }) => (
					<button
						type="button"
						key={id}
						ref={id === provider ? reveal : undefined}
						title={name}
						aria-pressed={id === provider}
						onClick={() => onChange(id)}
						className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left text-sm text-muted-foreground hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:font-medium aria-pressed:text-primary"
					>
						<span className="min-w-0 flex-1 wrap-anywhere">{name}</span>
						<span className="text-xs tabular-nums opacity-75">{count}</span>
					</button>
				))}
			</div>
			<div className="flex shrink-0 items-center gap-3 border-b px-3 text-xs text-muted-foreground sm:hidden">
				{t("models.providers")}
				<select
					aria-label={t("models.providers")}
					className="h-10 min-w-0 flex-1 truncate bg-popover text-right font-medium text-foreground"
					value={provider}
					onChange={(e) => onChange(e.target.value)}
				>
					{accounts.map(({ id, name, count }) => (
						<option key={id} value={id}>
							{name} · {count}
						</option>
					))}
				</select>
			</div>
		</>
	);
}

export function ModelCombobox({
	value,
	onChange,
	placeholder,
	align = "end",
	className,
	manageProviders = true,
	compact = false,
	cwd,
	filter,
	allowTemporary = false,
	running = false,
}: {
	value: ModelRef | undefined;
	onChange: (model: ModelRef, thinkingLevel?: ThinkingLevel, sessionOnly?: boolean) => void;
	cwd?: string;
	placeholder?: string;
	align?: "start" | "end";
	className?: string;
	manageProviders?: boolean;
	compact?: boolean;
	filter?: (model: ModelInfo) => boolean;
	allowTemporary?: boolean;
	running?: boolean;
}) {
	const { t } = useTranslation();
	const all = useApp((s) => s.models);
	const env = useApp((s) => s.environment?.id);
	const me = useMe();
	const storage = JSON.stringify(["argonium.modelStars", env, me?.id]);
	const scope = useModelScope(cwd);
	const [open, setOpen] = useState(false);
	const [query, setQuery] = useState("");
	const [browseProvider, setBrowseProvider] = useState<string>();
	const [resultProvider, setResultProvider] = useState("");
	const [onlyStars, setOnlyStars] = useState(false);
	const [stars, setStars] = useState<string[]>([]);
	const [sessionOnly, setSessionOnly] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [focus, setFocus] = useState<{ id: string; pointer?: boolean }>();
	const listId = useId();
	const search = useRef<HTMLInputElement>(null);
	const current = value && all.find((m) => m.provider === value.provider && m.id === value.id);
	const models = useMemo(() => (filter ? all.filter(filter) : all), [all, filter]);
	const labels = useMemo(() => providerLabels(models), [models]);
	const enabled = useMemo(() => new Map(scope?.scoped.map((m) => [key(m), m])), [scope]);
	const scoped = enabled.size > 0 && models.some((m) => enabled.has(key(m)));
	const filtering = !!query.trim() || onlyStars;
	const groups = useMemo(
		() =>
			modelGroups(models, labels, query, {
				currentProvider: value?.provider,
				enabled: scoped && !showAll ? enabled : undefined,
				favorites: onlyStars ? new Set(stars) : undefined,
			}),
		[models, labels, query, value?.provider, scoped, showAll, enabled, onlyStars, stars],
	);
	// Clearing search or favorites returns to the account the user was browsing.
	const preferred = filtering ? resultProvider : browseProvider;
	const { provider, rows } = useMemo(() => modelRows(groups, preferred), [groups, preferred]);
	const active = focus
		? Math.max(
				0,
				rows.findIndex((m) => key(m) === focus.id),
			)
		: 0;
	const selection = value && { id: key(value) };
	useEffect(() => {
		if (open) setStars(readStars(storage));
	}, [storage, open]);
	function searchFor(text: string) {
		setQuery(text);
		setResultProvider("");
		setFocus(!text.trim() && !onlyStars ? selection : undefined);
	}
	function choose(m: ModelInfo) {
		setOpen(false);
		onChange({ provider: m.provider, id: m.id }, enabled.get(key(m))?.thinkingLevel, sessionOnly);
	}
	function toggleStar(m: ModelInfo) {
		const id = key(m);
		const next = stars.includes(id) ? stars.filter((k) => k !== id) : [...stars, id];
		setStars(next);
		try {
			localStorage.setItem(storage, JSON.stringify(next));
		} catch {
			/* Private browsing can disable storage. */
		}
	}
	const ambiguous =
		!compact &&
		current &&
		all.some((m) => m.provider !== current.provider && (m.name === current.name || m.id === current.id));
	const label = current?.name ?? value?.id ?? placeholder ?? t("models.select");
	const account = value && (labels.get(value.provider) ?? value.provider);
	const title = account ? `${label} · ${account}` : label;
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) {
					setQuery("");
					setBrowseProvider(value?.provider);
					setResultProvider("");
					setOnlyStars(false);
					setSessionOnly(false);
					setFocus(selection);
					setShowAll(!!value && !enabled.has(key(value)));
				}
			}}
		>
			<PopoverTrigger
				className={cn(
					"flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted",
					className,
				)}
				title={title}
				aria-label={title}
			>
				<span className="truncate">{label}</span>
				{!compact && account && (ambiguous || !current) && (
					<span className="max-w-[42%] shrink-0 truncate text-muted-foreground">· {account}</span>
				)}
				<ChevronDown className="size-4 shrink-0 opacity-60" />
			</PopoverTrigger>
			<PopoverContent
				align={align}
				collisionPadding={10}
				aria-label={t("models.select")}
				className={cn(
					"flex max-h-[min(27rem,var(--radix-popover-content-available-height))] w-[23rem] max-w-[calc(100vw-1.25rem)] flex-col overflow-hidden p-0",
					labels.size > 1 && "sm:w-[33rem]",
					(scoped && !showAll && !query.trim() ? enabled.size : models.length) > 10 && "h-[27rem]",
				)}
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					search.current?.focus();
				}}
			>
				<div className="flex shrink-0 items-center gap-2 border-b px-3">
					<Search className="size-4 shrink-0 text-muted-foreground" />
					<input
						ref={search}
						role="combobox"
						aria-expanded
						aria-controls={listId}
						aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
						aria-label={t("models.search")}
						placeholder={t("models.search")}
						className="h-10 min-w-0 flex-1 bg-transparent text-sm outline-none"
						value={query}
						onChange={(e) => searchFor(e.target.value)}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing || !rows.length) return;
							if (e.key === "ArrowUp" || e.key === "ArrowDown") {
								e.preventDefault();
								const next = (active + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length;
								setFocus({ id: key(rows[next]!) });
							} else if (e.key === "Enter") {
								e.preventDefault();
								choose(rows[active]!);
							}
						}}
					/>
					{query && (
						<button
							type="button"
							aria-label={t("models.clearSearch")}
							className="rounded-md p-1 text-muted-foreground hover:bg-muted"
							onClick={() => {
								searchFor("");
								search.current?.focus();
							}}
						>
							<X className="size-3.5" />
						</button>
					)}
					<button
						type="button"
						aria-pressed={onlyStars}
						title={t("models.starred")}
						onClick={() => {
							setOnlyStars(!onlyStars);
							setResultProvider("");
							setFocus(onlyStars && !query.trim() ? selection : undefined);
							search.current?.focus();
						}}
						className={cn(
							"flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted",
							onlyStars && "bg-primary/10 text-primary",
						)}
					>
						<Star className={cn("size-3.5", onlyStars && "fill-current")} />
						{t("models.starred")}
					</button>
				</div>
				{labels.size === 1 && rows.length > 0 && (
					<div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-2 text-xs font-medium text-muted-foreground">
						<span className="wrap-anywhere">{labels.get(rows[0]!.provider)}</span>
						<span className="tabular-nums">{rows.length}</span>
					</div>
				)}
				<div className="flex min-h-0 flex-1 flex-col sm:flex-row">
					{labels.size > 1 && provider !== undefined && (
						<ProviderList
							groups={groups}
							labels={labels}
							provider={provider}
							onChange={(id) => {
								if (filtering) setResultProvider(id);
								else setBrowseProvider(id);
								setFocus(value?.provider === id ? selection : undefined);
								search.current?.focus();
							}}
						/>
					)}
					<div
						id={listId}
						role="listbox"
						aria-label={t("models.select")}
						className="argon-scroll-fade min-h-0 min-w-0 flex-1 scroll-py-5 overflow-y-auto overscroll-contain p-1.5"
					>
						{!rows.length && (
							<p className="px-3 py-6 text-center text-sm text-muted-foreground">
								{!models.length
									? t("models.empty")
									: onlyStars && !stars.length
										? t("models.noStars")
										: t("models.noMatch")}
							</p>
						)}
						{rows.map((m, i) => {
							const id = key(m);
							const selected = id === selection?.id;
							const starred = stars.includes(id);
							const account = labels.get(m.provider);
							return (
								<div key={id} ref={i === active && !focus?.pointer ? reveal : undefined}>
									{!provider && labels.size > 1 && rows[i - 1]?.provider !== m.provider && (
										<div className="wrap-anywhere px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">
											{account}
										</div>
									)}
									<div
										className={cn(
											"flex items-center gap-1 rounded-lg px-2",
											i === active && "bg-accent text-accent-foreground",
											selected && "font-medium text-primary",
										)}
									>
										<button
											type="button"
											role="option"
											onMouseMove={() => {
												if (i !== active) setFocus({ id, pointer: true });
											}}
											id={`${listId}-${i}`}
											aria-selected={selected}
											aria-label={`${m.name} · ${account}`}
											title={`${m.id} · ${account}`}
											tabIndex={-1}
											onClick={() => choose(m)}
											className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left text-sm"
										>
											<Check className={cn("size-3.5 shrink-0 text-primary", !selected && "invisible")} />
											<span className="min-w-0 flex-1 wrap-anywhere">{m.name}</span>
											{m.reasoning && (
												<Brain
													aria-label={t("settings.providers.reasoning")}
													className="size-3.5 shrink-0 text-muted-foreground"
												/>
											)}
											{m.contextWindow && (
												<span className="text-xs text-muted-foreground">{formatTokens(m.contextWindow)}</span>
											)}
										</button>
										<button
											type="button"
											aria-pressed={starred}
											aria-label={t("models.star", { name: `${m.name} · ${account}` })}
											onClick={() => toggleStar(m)}
											className="rounded p-1.5 hover:bg-background/75"
										>
											<Star
												className={cn("size-3.5", starred ? "fill-primary text-primary" : "text-muted-foreground/60")}
											/>
										</button>
									</div>
								</div>
							);
						})}
					</div>
				</div>
				{scoped && !query.trim() && (
					<button type="button" className="shrink-0 border-t p-2 text-xs" onClick={() => setShowAll(!showAll)}>
						{showAll ? t("models.showEnabled") : t("models.showAll")}
					</button>
				)}
				{(allowTemporary || manageProviders) && (
					<div className="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
						{allowTemporary && (
							<label className="flex cursor-pointer items-center gap-1.5" title={t("models.temporaryHint")}>
								<input
									type="checkbox"
									checked={sessionOnly}
									onChange={(e) => {
										setSessionOnly(e.target.checked);
										search.current?.focus();
									}}
									className="accent-primary"
								/>
								{t("models.temporary")}
							</label>
						)}
						{manageProviders && (
							<button
								type="button"
								onClick={() => {
									setOpen(false);
									openSettings("accounts");
								}}
								className="flex items-center gap-1 rounded p-1.5 hover:bg-muted hover:text-foreground"
							>
								<Settings2 className="size-3.5" />
								{models.length ? t("models.manageProviders") : t("models.connectProvider")}
							</button>
						)}
					</div>
				)}
				{running && <p className="shrink-0 px-3 pb-3 text-xs text-muted-foreground">{t("models.nextTurn")}</p>}
			</PopoverContent>
		</Popover>
	);
}
