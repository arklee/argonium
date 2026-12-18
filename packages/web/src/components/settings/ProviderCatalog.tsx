import type { CustomModelConfig } from "@argonium/shared";
import { Brain, Plus, RefreshCw, Search, SlidersHorizontal, Trash2 } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatTokens } from "@/lib/format";
import { getClient } from "@/stores/app";
import { type CatalogSelection, catalogItems, selectItems } from "./provider-catalog";

interface Props {
	manual: string;
	setManual(value: string): void;
	type: string;
	providerId?: string;
	value: CatalogSelection;
	onChange(selection: CatalogSelection): void;
	connection?: { baseUrl: string; api: string; apiKey: string; headers: Record<string, string> };
}

export function ProviderCatalog({ manual, setManual, type, providerId, value, onChange, connection }: Props) {
	const { t } = useTranslation();
	const [builtin, setBuiltin] = useState<CustomModelConfig[]>([]);
	const [found, setFound] = useState<CustomModelConfig[]>();
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState("");
	const [query, setQuery] = useState("");
	const [editing, setEditing] = useState<string>();
	const [onlyEnabled, setOnlyEnabled] = useState(false);
	const pending = useRef(0);
	const inputId = useId();
	const url = connection?.baseUrl;
	const api = connection?.api;
	const apiKey = connection?.apiKey;
	const headers = JSON.stringify(connection?.headers);
	useEffect(() => {
		const seq = ++pending.current;
		setError("");
		setLoading(false);
		setFound(undefined);
		setBuiltin([]);
		if (url !== undefined) return;
		setLoading(true);
		getClient()
			.request("providers.catalog", providerId ? { id: providerId } : { type })
			.then(({ models }) => {
				if (seq === pending.current) setBuiltin(models);
			})
			.catch((e) => {
				if (seq === pending.current) setError(String(e));
			})
			.finally(() => {
				if (seq === pending.current) setLoading(false);
			});
	}, [providerId, type, url]);
	// A response from a previous credential or address must not populate this list.
	// biome-ignore lint/correctness/useExhaustiveDependencies: invalidate discovery on connection edits
	useEffect(() => {
		if (url === undefined) return;
		pending.current++;
		setFound(undefined);
		setLoading(false);
		setError("");
	}, [api, apiKey, headers, url]);

	async function discover() {
		if (!connection) return;
		const seq = ++pending.current;
		setLoading(true);
		setError("");
		try {
			const result = await getClient().request("providers.discoverModels", { ...connection, providerId });
			if (seq === pending.current) setFound(result.models);
		} catch (e) {
			if (seq === pending.current) setError(String(e));
		} finally {
			if (seq === pending.current) setLoading(false);
		}
	}

	const rows = useMemo(() => catalogItems(value, builtin, found ?? []), [value, builtin, found]);
	const filter = query.toLowerCase().trim();
	const visible = rows.filter(
		(m) => (!onlyEnabled || m.enabled) && (!filter || `${m.name ?? ""} ${m.id}`.toLowerCase().includes(filter)),
	);
	function edit(id: string, patch: Partial<CustomModelConfig>) {
		onChange({ ...value, models: value.models.map((m) => (m.id === id ? { ...m, ...patch } : m)) });
	}
	const all = visible.length > 0 && visible.every((m) => m.enabled);
	const add = () => {
		const ids = new Set(manual.split(/[,\s]+/).filter(Boolean));
		const selected = selectItems(
			value,
			rows.filter((m) => ids.has(m.id)),
			true,
		);
		for (const m of rows) ids.delete(m.id);
		onChange({
			models: [...selected.models, ...Array.from(ids, (id) => ({ id }))],
			hidden: selected.hidden.filter((id) => !ids.has(id)),
		});
		setManual("");
		setQuery("");
	};
	return (
		<section className="space-y-2 border-t pt-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<h4 className="text-[13px] font-medium">
					{t("settings.providers.offered", {
						shown: String(rows.filter((m) => m.enabled).length),
						total: String(rows.length),
					})}
				</h4>
				{connection && (
					<Button
						size="xs"
						variant="secondary"
						disabled={loading || !/^https?:\/\//.test(connection.baseUrl)}
						onClick={discover}
					>
						<RefreshCw className={loading ? "animate-spin" : ""} />
						{loading ? t("settings.providers.fetching") : t("settings.providers.fetchModels")}
					</Button>
				)}
			</div>
			{error && (
				<p role="alert" className="text-xs text-destructive">
					{error}
				</p>
			)}
			{found && (
				<p role="status" className="text-xs text-muted-foreground">
					{t("settings.providers.discovered", { count: found.length })}
				</p>
			)}
			{!connection && loading && <p className="text-xs text-muted-foreground">{t("settings.providers.fetching")}</p>}
			{rows.length > 0 && (
				<div className="overflow-hidden rounded-lg border">
					<div className="flex items-center gap-1 border-b bg-muted/30 px-2">
						<Search className="size-3.5 shrink-0 text-muted-foreground" />
						<input
							type="search"
							className="h-9 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
							placeholder={t("models.search")}
							aria-label={t("models.search")}
							value={query}
							onChange={(e) => setQuery(e.target.value)}
						/>
						<Button
							size="xs"
							variant={onlyEnabled ? "secondary" : "ghost"}
							aria-pressed={onlyEnabled}
							onClick={() => setOnlyEnabled(!onlyEnabled)}
						>
							{t("settings.providers.onlyEnabled")}
						</Button>
						<Button
							size="xs"
							variant="ghost"
							disabled={!visible.length}
							onClick={() => onChange(selectItems(value, visible, !all))}
						>
							{all ? t("settings.providers.offerNone") : t("settings.providers.offerAll")}
						</Button>
					</div>
					<div className="max-h-52 overflow-y-auto px-1 py-1">
						{visible.length === 0 && (
							<p className="py-3 text-center text-xs text-muted-foreground">{t("models.noMatch")}</p>
						)}
						{visible.map((m) => (
							<div key={m.id}>
								<div className="group flex items-center rounded-md pr-1 hover:bg-muted">
									<label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 py-2 text-[13px]">
										<input
											type="checkbox"
											checked={m.enabled}
											onChange={(e) => onChange(selectItems(value, [m], e.target.checked))}
											className="accent-primary"
										/>
										<span className="min-w-0 flex-1 truncate" title={m.id}>
											{m.name || m.id}
											{m.name && m.name !== m.id && (
												<small className="block truncate font-mono text-muted-foreground">{m.id}</small>
											)}
										</span>
										{m.reasoning && (
											<Brain
												className="size-3.5 text-muted-foreground"
												aria-label={t("settings.providers.reasoning")}
											/>
										)}
										{m.contextWindow && (
											<span className="text-xs text-muted-foreground">{formatTokens(m.contextWindow)}</span>
										)}
									</label>
									{m.source === "custom" && (
										<>
											<Button
												size="icon-xs"
												variant="ghost"
												aria-expanded={editing === m.id}
												aria-label={t("settings.providers.options", { id: m.id })}
												title={t("settings.providers.options", { id: m.id })}
												onClick={() => setEditing(editing === m.id ? undefined : m.id)}
											>
												<SlidersHorizontal />
											</Button>
											<Button
												variant="ghost"
												size="icon-xs"
												title={t("settings.providers.forget")}
												aria-label={t("settings.providers.forget")}
												onClick={() =>
													onChange({
														models: value.models.filter((x) => x.id !== m.id),
														hidden: value.hidden.filter((id) => id !== m.id),
													})
												}
											>
												<Trash2 />
											</Button>
										</>
									)}
								</div>
								{editing === m.id && m.source === "custom" && (
									<div className="grid grid-cols-2 gap-2 p-2 text-xs">
										<label htmlFor={`${inputId}-alias`}>
											{t("settings.providers.alias")}
											<Input
												id={`${inputId}-alias`}
												value={m.name ?? ""}
												placeholder={m.id}
												onChange={(e) => edit(m.id, { name: e.target.value || undefined })}
											/>
										</label>
										<label htmlFor={`${inputId}-window`}>
											{t("settings.providers.window")}
											<Input
												id={`${inputId}-window`}
												type="number"
												min={1}
												value={m.contextWindow ?? ""}
												onChange={(e) =>
													edit(m.id, { contextWindow: e.target.value ? Number(e.target.value) : undefined })
												}
											/>
										</label>
										<label className="flex items-center gap-2">
											<input
												type="checkbox"
												checked={!!m.reasoning}
												onChange={(e) => edit(m.id, { reasoning: e.target.checked })}
											/>
											{t("settings.providers.reasoning")}
										</label>
									</div>
								)}
							</div>
						))}
					</div>
				</div>
			)}
			<div className="flex gap-2">
				<Input
					value={manual}
					onChange={(e) => setManual(e.target.value)}
					placeholder={t("settings.providers.manualId")}
					aria-label={t("settings.providers.manualId")}
					onKeyDown={(e) => {
						if (e.key === "Enter" && !e.nativeEvent.isComposing) {
							e.preventDefault();
							add();
						}
					}}
				/>
				<Button
					variant="outline"
					size="icon"
					disabled={!manual.trim()}
					onClick={add}
					aria-label={t("settings.providers.addModel")}
				>
					<Plus />
				</Button>
			</div>
			{manual.trim() && <p className="text-xs text-muted-foreground">{t("settings.providers.confirmIds")}</p>}
		</section>
	);
}
