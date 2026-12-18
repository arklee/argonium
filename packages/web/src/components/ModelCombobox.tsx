import type { ModelInfo, ModelRef, ThinkingLevel } from "@argonium/shared";
import { Brain, Check, ChevronDown, Search, Settings2, Star } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { formatTokens } from "@/lib/format";
import { cn } from "@/lib/utils";
import { useApp, useModelScope } from "@/stores/app";
import { openSettings } from "@/stores/settings";
import { useMe } from "@/stores/users";

const key = ({ provider, id }: ModelRef) => JSON.stringify([provider, id]);
function readStars(storage: string): string[] {
	try {
		const value = JSON.parse(localStorage.getItem(storage) ?? "[]");
		return Array.isArray(value) ? value.filter((v) => typeof v === "string") : [];
	} catch {
		return [];
	}
}

export function ModelCombobox({
	value,
	onChange,
	placeholder,
	align = "end",
	className,
	manageProviders = true,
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
	const [provider, setProvider] = useState("");
	const [onlyStars, setOnlyStars] = useState(false);
	const [stars, setStars] = useState<string[]>([]);
	const [sessionOnly, setSessionOnly] = useState(false);
	const [showAll, setShowAll] = useState(false);
	const [focus, setFocus] = useState<string>();
	const listId = useId();
	const list = useRef<HTMLDivElement>(null);
	const search = useRef<HTMLInputElement>(null);
	const current = value && all.find((m) => key(m) === key(value));
	const models = useMemo(() => (filter ? all.filter(filter) : all), [all, filter]);
	const labels = useMemo(() => {
		const names = new Map(models.map((m) => [m.provider, m.providerName || m.provider]));
		const counts = new Map<string, number>();
		for (const name of names.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
		for (const [id, name] of names) if (counts.get(name)! > 1) names.set(id, `${name} · ${id}`);
		return names;
	}, [models]);
	const enabled = useMemo(() => new Map(scope?.scoped.map((m) => [key(m), m])), [scope]);
	const scoped = enabled.size > 0 && models.some((m) => enabled.has(key(m)));
	const rows = useMemo(() => {
		const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
		const groups = new Map<string, ModelInfo[]>();
		for (const m of models) {
			if (provider && m.provider !== provider) continue;
			if (onlyStars && !stars.includes(key(m))) continue;
			if (scoped && !showAll && !terms.length && !enabled.has(key(m))) continue;
			const haystack = [m.name, m.id, m.provider, labels.get(m.provider)].join(" ").toLowerCase();
			if (!terms.every((term) => haystack.includes(term))) continue;
			const group = groups.get(m.provider) ?? [];
			group.push(m);
			groups.set(m.provider, group);
		}
		return [...groups.values()].flat();
	}, [models, query, provider, onlyStars, stars, scoped, showAll, enabled, labels]);
	const active = Math.max(
		0,
		rows.findIndex((m) => key(m) === focus),
	);
	useEffect(() => {
		if (open) setStars(readStars(storage));
	}, [storage, open]);
	useEffect(() => {
		if (!open) return;
		list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
	}, [open, active]);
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
		current && all.some((m) => m.provider !== current.provider && (m.name === current.name || m.id === current.id));
	const label = current?.name ?? value?.id ?? placeholder ?? t("models.select");
	const account = value && (labels.get(value.provider) ?? value.provider);
	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) {
					setQuery("");
					setProvider("");
					setOnlyStars(false);
					setSessionOnly(false);
					setFocus(value ? key(value) : undefined);
					setShowAll(!!value && !enabled.has(key(value)));
				}
			}}
		>
			<PopoverTrigger
				className={cn(
					"flex h-8 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted",
					className,
				)}
				title={account ? `${label} · ${account}` : label}
			>
				<span className="truncate">{label}</span>
				{account && (ambiguous || !current) && (
					<span className="max-w-[42%] shrink-0 truncate text-muted-foreground">· {account}</span>
				)}
				<ChevronDown className="size-4 shrink-0 opacity-60" />
			</PopoverTrigger>
			<PopoverContent
				align={align}
				collisionPadding={10}
				className="flex max-h-[min(31rem,var(--radix-popover-content-available-height))] w-[23rem] max-w-[94vw] flex-col overflow-hidden p-0"
				onOpenAutoFocus={(e) => {
					e.preventDefault();
					search.current?.focus();
				}}
			>
				<div className="flex items-center gap-2 border-b px-3">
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
						onChange={(e) => {
							setQuery(e.target.value);
							setFocus(undefined);
						}}
						onKeyDown={(e) => {
							if (e.nativeEvent.isComposing || !rows.length) return;
							if (e.key === "ArrowUp" || e.key === "ArrowDown") {
								e.preventDefault();
								setFocus(key(rows[(active + rows.length + (e.key === "ArrowDown" ? 1 : -1)) % rows.length]!));
							} else if (e.key === "Enter") {
								e.preventDefault();
								choose(rows[active]!);
							}
						}}
					/>
					<button
						type="button"
						aria-pressed={onlyStars}
						title={t("models.starred")}
						onClick={() => setOnlyStars(!onlyStars)}
						className={cn(
							"flex items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground hover:bg-muted",
							onlyStars && "bg-primary/10 text-primary",
						)}
					>
						<Star className={cn("size-3.5", onlyStars && "fill-current")} />
						{t("models.starred")}
					</button>
				</div>
				{labels.size > 1 && (
					<div className="flex gap-1 overflow-x-auto border-b px-2 py-1.5">
						{[["", t("models.allAccounts")] as const, ...labels].map(([id, name]) => (
							<button
								type="button"
								key={id}
								title={name}
								aria-pressed={id === provider}
								onClick={() => {
									setProvider(id);
									setFocus(undefined);
								}}
								className={cn(
									"max-w-40 shrink-0 truncate rounded-md px-2.5 py-1 text-xs text-muted-foreground hover:bg-muted",
									id === provider && "bg-muted font-medium text-foreground",
								)}
							>
								{name}
							</button>
						))}
					</div>
				)}
				<div
					ref={list}
					id={listId}
					role="listbox"
					aria-label={t("models.select")}
					className="min-h-0 flex-1 overflow-y-auto p-1.5"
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
						const selected = !!value && key(m) === key(value);
						const starred = stars.includes(key(m));
						const account = labels.get(m.provider);
						return (
							<div key={key(m)}>
								{rows[i - 1]?.provider !== m.provider && (
									<div className="truncate px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{account}</div>
								)}
								<div
									data-index={i}
									className={cn(
										"flex items-center gap-1 rounded-lg px-2",
										i === active && "bg-accent text-accent-foreground",
									)}
								>
									<button
										type="button"
										role="option"
										onMouseMove={() => setFocus(key(m))}
										id={`${listId}-${i}`}
										aria-selected={selected}
										aria-label={`${m.name} · ${account}`}
										title={`${m.id} · ${account}`}
										tabIndex={-1}
										onClick={() => choose(m)}
										className="flex min-w-0 flex-1 items-center gap-2 py-2 text-left text-sm"
									>
										<Check className={cn("size-3.5 shrink-0 text-primary", !selected && "invisible")} />
										<span className="min-w-0 flex-1 truncate">{m.name}</span>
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
				{scoped && !query.trim() && (
					<button type="button" className="border-t p-2 text-xs" onClick={() => setShowAll(!showAll)}>
						{showAll ? t("models.showEnabled") : t("models.showAll")}
					</button>
				)}
				{(allowTemporary || manageProviders) && (
					<div className="flex items-center justify-between gap-2 border-t px-3 py-2 text-xs text-muted-foreground">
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
				{running && <p className="px-3 pb-3 text-xs text-muted-foreground">{t("models.nextTurn")}</p>}
			</PopoverContent>
		</Popover>
	);
}
