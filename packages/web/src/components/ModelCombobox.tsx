import type { ModelInfo, ModelRef, ProviderInfo, ThinkingLevel } from "@argonium/shared";
import { ArrowLeft, Check, ChevronDown, ChevronRight, Search, Shuffle } from "lucide-react";
import { type KeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { useApp, useModelScope } from "@/stores/app";
import { openSettings, useSettings } from "@/stores/settings";

/** Models offered through an account pool carry this provider prefix inside the picker only. */
const POOL = "pool:";
const key = (m: ModelRef) => `${m.pool ? POOL : ""}${m.provider}/${m.id}`;
const poolBase = (provider: string) => (provider.startsWith(POOL) ? provider.slice(POOL.length) : undefined);
/**
 * Menu aim: while the pointer heads for the model column, hovering another provider row on the way
 * doesn't switch it; the switch is retried after this long and happens once the pointer settles.
 */
const AIM_DELAY = 80;
type Point = { x: number; y: number };
const slope = (a: Point, b: Point) => (b.y - a.y) / (b.x - a.x);

/**
 * "enabled": the project's enabled models (pi's enabledModels), flat.
 * "browse": providers / accounts on the left, the hovered one's models on the right.
 * "search": every model matching the query, flat, grouped by provider.
 */
type View = "enabled" | "browse" | "search";

interface ProviderGroup {
	id: string;
	name: string;
	/** Account label, or a generic "Account" for an unnamed extra account. */
	account?: string;
	/** An account pool group: its models pick an account per session. */
	pool?: boolean;
	models: ModelInfo[];
}

/** Display name and account of a provider id; extra accounts take their base provider's name. */
function describe(id: string, providers: ProviderInfo[] | undefined, unnamed: string): Omit<ProviderGroup, "models"> {
	const pooled = poolBase(id);
	if (pooled) {
		const info = providers?.find((p) => p.id === pooled);
		return { id, name: info?.name ?? pooled, pool: true };
	}
	const info = providers?.find((p) => p.id === id);
	const base = info?.baseProvider ? providers?.find((p) => p.id === info.baseProvider) : undefined;
	const name = base?.name ?? info?.name ?? info?.baseProvider ?? id;
	const account = info?.accountLabel || (info?.baseProvider ? unnamed : undefined);
	return { id, name, account };
}

/** Order key that keeps a provider's accounts right after it. */
const groupOrder = (id: string, providers: ProviderInfo[] | undefined) =>
	poolBase(id) ?? providers?.find((p) => p.id === id)?.baseProvider ?? id;

/** Base providers whose pool is in effect, with the signed-in accounts it picks from. */
function activePools(providers: ProviderInfo[] | undefined): Map<string, string[]> {
	const pools = new Map<string, string[]>();
	for (const base of providers ?? []) {
		if (!base.pool?.enabled) continue;
		const members = (providers ?? []).filter(
			(p) =>
				(p.id === base.id || p.baseProvider === base.id) && p.auth.configured && !base.pool?.exclude.includes(p.id),
		);
		if (members.length >= 2)
			pools.set(
				base.id,
				members.map((p) => p.id),
			);
	}
	return pools;
}

/**
 * Model picker. With no query it browses providers (each account its own row) and shows the hovered
 * one's models beside them, so a long catalog needs no scrolling; typing searches every model: each
 * whitespace-separated term has to match the provider (id, name or account), the model name or id.
 */
export function ModelCombobox({
	value,
	onChange,
	placeholder,
	align = "end",
	className,
	manageProviders = true,
	cwd,
	filter,
}: {
	value: ModelRef | undefined;
	/** `thinkingLevel`: set by an enabledModels pattern such as `sonnet:high`. */
	onChange: (model: ModelRef, thinkingLevel?: ThinkingLevel) => void;
	/** Project whose enabled models are offered first (none: list every model). */
	cwd?: string;
	placeholder?: string;
	align?: "start" | "end";
	className?: string;
	/** Offer "Manage providers…" (opens settings). */
	manageProviders?: boolean;
	/** Only offer models it accepts (the current value still shows). Keep it stable (module-level). */
	filter?: (model: ModelInfo) => boolean;
}) {
	const { t } = useTranslation();
	const allModels = useApp((s) => s.models);
	const models = useMemo(() => (filter ? allModels.filter(filter) : allModels), [allModels, filter]);
	const providers = useSettings((s) => s.providers);
	const scope = useModelScope(cwd);
	const [open, setOpen] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [query, setQuery] = useState("");
	/** Highlighted row of the flat list (enabled / search) or of the model column (browse). */
	const [active, setActive] = useState(0);
	/** Browse: the provider whose models show, and whether the keyboard is in the model column. */
	const [activeProvider, setActiveProvider] = useState<string | undefined>();
	const [inModels, setInModels] = useState(false);
	const listRef = useRef<HTMLDivElement>(null);
	const hoverTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
	/** Recent pointer positions over the provider column (newest last). */
	const trail = useRef<Point[]>([]);

	// Display names ("OpenAI Codex") and accounts come from providers.list; loaded once, on first open.
	useEffect(() => {
		if (open && !providers) void useSettings.getState().refreshProviders();
	}, [open, providers]);
	useEffect(() => () => clearTimeout(hoverTimer.current), []);

	const unnamed = t("models.account");
	const pools = useMemo(() => activePools(providers), [providers]);
	const label = (id: string) => {
		const d = describe(id, providers, unnamed);
		if (d.pool) return `${d.name} · ${t("models.pool")}`;
		return d.account ? `${d.name} · ${d.account}` : d.name;
	};

	const enabled = useMemo(() => {
		if (!scope?.scoped.length) return [];
		const byKey = new Map(models.map((m) => [key(m), m]));
		return scope.scoped.flatMap((ref) => byKey.get(key(ref)) ?? []);
	}, [models, scope]);
	const view: View = query.trim() ? "search" : showAll || enabled.length === 0 ? "browse" : "enabled";

	// Every provider with models, accounts after their base provider.
	const browseGroups = useMemo((): ProviderGroup[] => {
		const map = new Map<string, ModelInfo[]>();
		for (const m of models) map.set(m.provider, [...(map.get(m.provider) ?? []), m]);
		// A pool offers the models of its first account that lists any, ahead of its accounts.
		for (const [base, members] of pools) {
			const source = members.map((id) => map.get(id)).find((list) => list?.length);
			if (!source) continue;
			const id = `${POOL}${base}`;
			const list = source.map((m) => ({ ...m, provider: id }));
			const at = [...map.keys()].indexOf(members.includes(base) ? base : (members[0] ?? base));
			const entries = [...map.entries()];
			entries.splice(Math.max(at, 0), 0, [id, list]);
			map.clear();
			for (const [k, v] of entries) map.set(k, v);
		}
		const ids = [...map.keys()];
		const firstSeen = new Map(ids.map((id, i) => [id, i]));
		const order = (id: string) => firstSeen.get(groupOrder(id, providers)) ?? firstSeen.get(id) ?? 0;
		ids.sort((a, b) => {
			const byBase = order(a) - order(b);
			if (byBase) return byBase;
			// Within one provider: its pool, the base (default account), then accounts in listing order.
			const rank = (id: string) => (poolBase(id) ? 0 : groupOrder(id, providers) !== id ? 2 : 1);
			return rank(a) - rank(b) || (firstSeen.get(a) ?? 0) - (firstSeen.get(b) ?? 0);
		});
		return ids.map((id) => ({ ...describe(id, providers, unnamed), models: map.get(id) ?? [] }));
	}, [models, providers, pools, unnamed]);

	// The flat list of the enabled / search views, grouped under headings.
	const flatGroups = useMemo((): [string | undefined, ModelInfo[]][] => {
		if (view === "enabled") return [[undefined, enabled]];
		if (view !== "search") return [];
		const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
		const out: [string, ModelInfo[]][] = [];
		for (const group of browseGroups) {
			const provider =
				`${group.id} ${group.name} ${group.account ?? ""} ${group.pool ? t("models.pool") : ""}`.toLowerCase();
			const hits = group.models.filter((m) => {
				const haystack = `${provider} ${m.name} ${m.id}`.toLowerCase();
				return terms.every((term) => haystack.includes(term));
			});
			if (hits.length) out.push([group.id, hits]);
		}
		return out;
	}, [view, enabled, query, browseGroups, t]);

	const providerGroup = browseGroups.find((g) => g.id === activeProvider) ?? browseGroups[0];
	/** Rows the arrow keys move through and Enter picks from. */
	const rows = useMemo(
		() => (view === "browse" ? (providerGroup?.models ?? []) : flatGroups.flatMap(([, list]) => list)),
		[view, providerGroup, flatGroups],
	);

	// On open and on each new query: highlight the current model (no query) or the first match.
	useEffect(() => {
		if (!open) return;
		const current = value ? rows.findIndex((m) => key(m) === key(value)) : -1;
		setActive(view === "search" ? 0 : Math.max(current, 0));
	}, [open, view, rows, value]);
	// biome-ignore lint/correctness/useExhaustiveDependencies: rows: re-scroll when another provider's models show
	useEffect(() => {
		if (!open) return;
		// The list mounts with the popover: wait a frame before scrolling.
		const frame = requestAnimationFrame(() =>
			listRef.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" }),
		);
		return () => cancelAnimationFrame(frame);
	}, [open, active, rows]);

	const choose = (model: ModelInfo) => {
		setOpen(false);
		const thinkingLevel = scope?.scoped.find((ref) => key(ref) === key(model))?.thinkingLevel;
		const base = poolBase(model.provider);
		const ref: ModelRef = base
			? { provider: base, id: model.id, pool: true }
			: { provider: model.provider, id: model.id };
		if (!value || key(ref) !== key(value) || thinkingLevel) onChange(ref, thinkingLevel);
	};
	const showProvider = (id: string) => {
		clearTimeout(hoverTimer.current);
		setActiveProvider(id);
	};
	/** Whether the pointer is moving into the triangle between it and the model column's left edge. */
	const aiming = () => {
		const column = listRef.current?.getBoundingClientRect();
		const cur = trail.current.at(-1);
		const prev = trail.current[0];
		if (!column || !cur || !prev || cur === prev || cur.x >= column.left) return false;
		const upper = { x: column.left, y: column.top - 20 };
		const lower = { x: column.left, y: column.bottom + 20 };
		return slope(cur, upper) < slope(prev, upper) && slope(cur, lower) > slope(prev, lower);
	};
	const hoverProvider = (id: string) => {
		clearTimeout(hoverTimer.current);
		if (!aiming()) return setActiveProvider(id);
		const at = trail.current.at(-1);
		// Still heading over: check again; stopped (no new position): switch.
		hoverTimer.current = setTimeout(() => {
			if (trail.current.at(-1) === at) setActiveProvider(id);
			else hoverProvider(id);
		}, AIM_DELAY);
	};
	const moveProvider = (step: number) => {
		const count = browseGroups.length;
		if (!count) return;
		const at = Math.max(
			browseGroups.findIndex((g) => g.id === providerGroup?.id),
			0,
		);
		const next = browseGroups[(at + step + count) % count];
		if (next) showProvider(next.id);
	};
	const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
		if (e.nativeEvent.isComposing) return;
		const browsing = view === "browse";
		if (e.key === "ArrowDown" || e.key === "ArrowUp") {
			e.preventDefault();
			const step = e.key === "ArrowDown" ? 1 : -1;
			if (browsing && !inModels) return moveProvider(step);
			if (rows.length) setActive((i) => (i + step + rows.length) % rows.length);
		} else if (browsing && e.key === "ArrowRight" && !inModels && (e.currentTarget.value === "" || e.altKey)) {
			e.preventDefault();
			setInModels(true);
		} else if (browsing && e.key === "ArrowLeft" && inModels && e.currentTarget.value === "") {
			e.preventDefault();
			setInModels(false);
		} else if (e.key === "Enter") {
			e.preventDefault();
			if (browsing && !inModels) return setInModels(true);
			const model = rows[active];
			if (model) choose(model);
		}
	};

	const current = value
		? allModels.find(
				(m) =>
					m.id === value.id &&
					(m.provider === value.provider || (value.pool && m.provider.startsWith(`${value.provider}@`))),
			)
		: undefined;
	const optionRow = (m: ModelInfo, i: number, caption?: ReactNode) => {
		const selected = value !== undefined && key(m) === key(value);
		const highlighted = i === active && (view !== "browse" || inModels);
		return (
			<div
				key={key(m)}
				id={`model-option-${i}`}
				data-index={i}
				role="option"
				aria-selected={selected}
				tabIndex={-1}
				onMouseMove={() => {
					setActive(i);
					if (view === "browse") setInModels(true);
				}}
				onClick={() => choose(m)}
				onKeyDown={() => undefined}
				className={cn(
					"flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm",
					highlighted && "bg-accent text-accent-foreground",
				)}
			>
				<span className="min-w-0 flex-1 truncate" title={m.id}>
					{m.name}
				</span>
				{caption && <span className="max-w-32 shrink-0 truncate text-xs text-muted-foreground">{caption}</span>}
				{selected && <Check className="size-4 shrink-0" />}
			</div>
		);
	};

	let index = -1;
	const empty = (
		<p className="px-2 py-6 text-center text-sm text-muted-foreground">
			{models.length === 0 ? t("models.empty") : t("models.noMatch")}
		</p>
	);

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) {
					setQuery("");
					setInModels(false);
					setActiveProvider(value ? (value.pool ? `${POOL}${value.provider}` : value.provider) : undefined);
					// Start with the enabled models, unless the current model is not one of them.
					setShowAll(value !== undefined && !enabled.some((m) => key(m) === key(value)));
				}
			}}
		>
			<PopoverTrigger
				className={cn(
					"flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50 data-[state=open]:bg-muted",
					className,
				)}
			>
				<span className={cn("truncate", !current && !value && "text-muted-foreground")}>
					{current?.name ?? value?.id ?? placeholder ?? t("models.select")}
				</span>
				<ChevronDown className="size-4 shrink-0 opacity-50" />
			</PopoverTrigger>
			<PopoverContent align={align} className={cn("p-0", view === "browse" ? "w-[36rem] max-w-[95vw]" : "w-80")}>
				<div className="flex items-center gap-2 border-b px-3">
					<Search className="size-4 shrink-0 text-muted-foreground" />
					<input
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						onKeyDown={onKeyDown}
						placeholder={t("models.search")}
						aria-label={t("models.search")}
						role="combobox"
						aria-expanded
						aria-controls="model-combobox-list"
						aria-activedescendant={rows[active] ? `model-option-${active}` : undefined}
						className="h-10 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
						autoFocus
					/>
				</div>
				{view === "browse" ? (
					<div className="flex h-80">
						<div
							role="listbox"
							aria-label={t("models.providers")}
							className="w-56 shrink-0 overflow-y-auto border-r p-1"
							onMouseMove={(e) => {
								trail.current = [...trail.current.slice(-2), { x: e.clientX, y: e.clientY }];
							}}
							onMouseLeave={() => clearTimeout(hoverTimer.current)}
						>
							{browseGroups.length === 0 && empty}
							{browseGroups.map((group) => {
								const shown = group.id === providerGroup?.id;
								const holdsValue = value !== undefined && key({ ...value, id: "" }) === `${group.id}/`;
								return (
									<div
										key={group.id}
										role="option"
										aria-selected={shown}
										tabIndex={-1}
										onMouseEnter={() => hoverProvider(group.id)}
										onClick={() => {
											showProvider(group.id);
											setInModels(true);
										}}
										onKeyDown={() => undefined}
										className={cn(
											"flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm",
											shown ? (inModels ? "bg-muted" : "bg-accent text-accent-foreground") : "hover:bg-muted/60",
										)}
									>
										<span className="min-w-0 flex-1">
											<span className={cn("block truncate", holdsValue && "font-medium")}>{group.name}</span>
											{group.pool ? (
												<span className="flex items-center gap-1 truncate text-xs text-muted-foreground">
													<Shuffle className="size-3 shrink-0" />
													{t("models.poolAccounts", { count: pools.get(poolBase(group.id) ?? "")?.length ?? 0 })}
												</span>
											) : (
												group.account && (
													<span className="block truncate text-xs text-muted-foreground">{group.account}</span>
												)
											)}
										</span>
										<span className="shrink-0 text-xs text-muted-foreground tabular-nums">{group.models.length}</span>
										<ChevronRight className="size-3.5 shrink-0 opacity-50" />
									</div>
								);
							})}
						</div>
						<div ref={listRef} id="model-combobox-list" role="listbox" className="min-w-0 flex-1 overflow-y-auto p-1">
							{providerGroup && (
								<div className="flex items-center gap-1 px-2 pt-1.5 pb-1 text-xs text-muted-foreground">
									{inModels && (
										<button
											type="button"
											onClick={() => setInModels(false)}
											aria-label={t("models.backToProviders")}
											className="-ml-1 rounded p-0.5 hover:bg-accent hover:text-accent-foreground"
										>
											<ArrowLeft className="size-3" />
										</button>
									)}
									<span className="truncate">{label(providerGroup.id)}</span>
								</div>
							)}
							{providerGroup?.models.map((m, i) => optionRow(m, i))}
						</div>
					</div>
				) : (
					<div ref={listRef} id="model-combobox-list" role="listbox" className="max-h-80 overflow-y-auto p-1">
						{rows.length === 0 && empty}
						{flatGroups.map(([provider, list]) => (
							<div key={provider ?? "enabled"}>
								<div className="px-2 pt-2 pb-1 text-xs text-muted-foreground">
									{provider === undefined ? t("models.enabled") : label(provider)}
								</div>
								{list.map((m) => {
									index += 1;
									return optionRow(m, index, provider === undefined ? label(m.provider) : undefined);
								})}
							</div>
						))}
					</div>
				)}
				{enabled.length > 0 && !query.trim() && (
					<div className="border-t p-1">
						<button
							type="button"
							onClick={() => setShowAll((all) => !all)}
							className="w-full rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
						>
							{showAll ? t("models.showEnabled") : t("models.showAll")}
						</button>
					</div>
				)}
				{manageProviders && (
					<div className="border-t p-1">
						<button
							type="button"
							onClick={() => {
								setOpen(false);
								openSettings("accounts");
							}}
							className="w-full rounded-md px-2 py-1.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground"
						>
							{models.length > 0 ? t("models.manageProviders") : t("models.connectProvider")}
						</button>
					</div>
				)}
			</PopoverContent>
		</Popover>
	);
}
