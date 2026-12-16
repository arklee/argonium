import type { ProviderChange, ProviderInfo, ProviderTypeInfo } from "@argonium/shared";
import { ArrowLeft, ChevronRight, MoreHorizontal, Plus, Search } from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { FlowPanel } from "@/components/settings/AuthFlowPanel";
import { Group } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { getClient } from "@/stores/app";
import { latestFlow, useSettings } from "@/stores/settings";

/**
 * Providers: the ones that were added, each its own thing. What one is made from (OpenAI, Anthropic, an
 * OpenAI-compatible address...) is its type, chosen when adding; any number can be of one type.
 */

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));
const APIS = ["openai-completions", "openai-responses", "anthropic-messages", "google-generative-ai"];

/** "a: b" lines to headers and back. */
const headersText = (headers: Record<string, string> | undefined) =>
	Object.entries(headers ?? {})
		.map(([name, value]) => `${name}: ${value}`)
		.join("\n");
const headersOf = (text: string) =>
	Object.fromEntries(
		text
			.split("\n")
			.map((line) => line.split(/:(.*)/s).map((part) => part.trim()))
			.filter(([name, value]) => name && value)
			.map(([name, value]) => [name!, value!]),
	);
const idsOf = (text: string) => [
	...new Set(
		text
			.split(/[\n,]/)
			.map((id) => id.trim())
			.filter(Boolean),
	),
];

export function ProvidersSection() {
	const { t } = useTranslation();
	const providers = useSettings((s) => s.providers);
	const refresh = useSettings((s) => s.refreshProviders);
	const flows = useSettings((s) => s.flows);
	const login = useSettings((s) => s.login);
	const logout = useSettings((s) => s.logout);
	const [types, setTypes] = useState<ProviderTypeInfo[]>([]);
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<ProviderInfo>();
	const [removing, setRemoving] = useState<ProviderInfo>();
	const [signingIn, setSigningIn] = useState<string>();

	useEffect(() => {
		void refresh();
		getClient()
			.request("providers.types", {})
			.then(({ types }) => setTypes(types))
			.catch((error) => toast.error(message(error)));
	}, [refresh]);

	const setEnabled = async (provider: ProviderInfo, enabled: boolean) => {
		try {
			await getClient().request("providers.setEnabled", { id: provider.id, enabled });
			await refresh();
		} catch (error) {
			toast.error(message(error));
		}
	};
	const signIn = (provider: ProviderInfo, type: "oauth" | "api_key") => {
		setSigningIn(provider.id);
		void login(provider.id, type);
	};

	return (
		<>
			<Group
				title={t("settings.providers.title")}
				actions={
					<Button size="xs" variant="secondary" onClick={() => setAdding(true)}>
						<Plus />
						{t("settings.providers.add")}
					</Button>
				}
			>
				{(providers ?? []).length === 0 && (
					<div className="py-8 text-center">
						<p className="text-sm text-muted-foreground">{t("settings.providers.empty")}</p>
						<Button className="mt-3" size="sm" onClick={() => setAdding(true)}>
							<Plus />
							{t("settings.providers.add")}
						</Button>
					</div>
				)}
				{(providers ?? []).map((provider) => {
					const flow = latestFlow(flows, provider.id);
					const showFlow = flow && signingIn === provider.id && flow.status !== "succeeded";
					const on = provider.enabled !== false;
					const state = !on
						? t("settings.providers.off")
						: provider.auth.configured
							? t("settings.providers.models", { count: provider.modelCount })
							: t("settings.providers.notSignedIn");
					return (
						<div key={provider.id} className="py-3.5">
							<div className="flex items-center gap-3">
								<span
									className={cn(
										"size-2 shrink-0 rounded-full",
										on && provider.auth.configured ? "bg-emerald-500" : "bg-foreground/20",
									)}
								/>
								<div className="min-w-0 flex-1">
									<div className="flex items-center gap-2">
										<span className={cn("truncate text-[14px] leading-5", !on && "text-muted-foreground")}>
											{provider.name}
										</span>
										{provider.typeName && provider.typeName !== provider.name && (
											<span className="shrink-0 rounded-full border px-2 py-px text-[11px] text-muted-foreground">
												{provider.typeName}
											</span>
										)}
									</div>
									<div className="mt-0.5 truncate text-[13px] text-muted-foreground">
										{[
											state,
											provider.config?.baseUrl,
											provider.auth.source === "environment"
												? t("settings.providers.fromEnvironment", { name: provider.auth.label ?? "" }).trim()
												: undefined,
										]
											.filter(Boolean)
											.join(" · ")}
									</div>
								</div>
								{on && !provider.auth.configured && provider.methods.length > 0 && (
									<Button size="xs" variant="secondary" onClick={() => signIn(provider, provider.methods[0]!.type)}>
										{t("settings.providers.signIn")}
									</Button>
								)}
								<Switch
									checked={on}
									onCheckedChange={(checked) => void setEnabled(provider, checked)}
									aria-label={t("settings.providers.enabled")}
								/>
								<DropdownMenu>
									<DropdownMenuTrigger asChild>
										<Button variant="ghost" size="icon-xs" aria-label={t("settings.accounts.more")}>
											<MoreHorizontal />
										</Button>
									</DropdownMenuTrigger>
									<DropdownMenuContent align="end" className="min-w-44">
										<DropdownMenuItem onSelect={() => setEditing(provider)}>
											{t("settings.providers.edit")}
										</DropdownMenuItem>
										{provider.methods.map((method) => (
											<DropdownMenuItem key={method.type} onSelect={() => signIn(provider, method.type)}>
												{method.type === "api_key"
													? provider.stored === "api_key"
														? t("settings.providers.changeKey")
														: t("settings.providers.useKey")
													: (method.label ?? t("settings.accounts.signInWith", { name: method.name }))}
											</DropdownMenuItem>
										))}
										{provider.stored && provider.methods.length > 0 && (
											<DropdownMenuItem onSelect={() => void logout(provider.id).then(refresh)}>
												{t("settings.providers.signOut")}
											</DropdownMenuItem>
										)}
										<DropdownMenuSeparator />
										<DropdownMenuItem variant="destructive" onSelect={() => setRemoving(provider)}>
											{t("settings.providers.remove")}
										</DropdownMenuItem>
									</DropdownMenuContent>
								</DropdownMenu>
							</div>
							{showFlow && <FlowPanel flow={flow} className="mt-3 ml-5" />}
						</div>
					);
				})}
			</Group>
			<AddDialog open={adding} types={types} onClose={() => setAdding(false)} />
			<EditDialog provider={editing} onClose={() => setEditing(undefined)} />
			<RemoveDialog provider={removing} onClose={() => setRemoving(undefined)} />
		</>
	);
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
	return (
		<div className="block space-y-1.5">
			<span className="text-[13px] font-medium">{label}</span>
			{children}
			{hint && <p className="text-xs leading-[1.45] text-muted-foreground">{hint}</p>}
		</div>
	);
}

/** The fields of a provider, for adding one and for changing one. */
function ProviderFields({
	generic,
	typeBaseUrl,
	value,
	onChange,
	hasKey,
	keyField,
	providerId,
}: {
	generic: boolean;
	typeBaseUrl?: string;
	value: FormState;
	onChange(next: FormState): void;
	hasKey: boolean;
	keyField: boolean;
	providerId?: string;
}) {
	const { t } = useTranslation();
	const [fetching, setFetching] = useState(false);
	const set = (patch: Partial<FormState>) => onChange({ ...value, ...patch });
	const fetchModels = async () => {
		setFetching(true);
		try {
			const { models } = await getClient().request("providers.discoverModels", {
				baseUrl: value.baseUrl.trim(),
				api: value.api,
				...(value.apiKey ? { apiKey: value.apiKey } : {}),
				...(providerId ? { providerId } : {}),
			});
			set({ models: [...new Set([...idsOf(value.models), ...models.map((model) => model.id)])].join("\n") });
		} catch (error) {
			toast.error(message(error));
		} finally {
			setFetching(false);
		}
	};
	return (
		<div className="space-y-4">
			<Field label={t("settings.providers.name")}>
				<Input value={value.name} onChange={(e) => set({ name: e.target.value })} />
			</Field>
			<Field
				label={t("settings.providers.baseUrl")}
				hint={generic ? undefined : t("settings.providers.baseUrlHint", { url: typeBaseUrl ?? "" })}
			>
				<Input
					value={value.baseUrl}
					onChange={(e) => set({ baseUrl: e.target.value })}
					placeholder={generic ? "https://example.com/v1" : typeBaseUrl}
					spellCheck={false}
				/>
			</Field>
			{generic && (
				<Field label={t("settings.providers.api")}>
					<Select value={value.api} onValueChange={(api) => set({ api })}>
						<SelectTrigger className="w-full">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{APIS.map((api) => (
								<SelectItem key={api} value={api}>
									{api}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				</Field>
			)}
			{keyField && (
				<Field label={t("settings.providers.apiKey")} hint={hasKey ? t("settings.providers.apiKeyKeep") : undefined}>
					<Input
						type="password"
						value={value.apiKey}
						onChange={(e) => set({ apiKey: e.target.value })}
						autoComplete="off"
						placeholder={hasKey ? "••••••••" : undefined}
					/>
				</Field>
			)}
			<Field
				label={generic ? t("settings.providers.modelsField") : t("settings.providers.extraModels")}
				hint={generic ? t("settings.providers.modelsHint") : t("settings.providers.extraModelsHint")}
			>
				<Textarea
					value={value.models}
					onChange={(e) => set({ models: e.target.value })}
					rows={generic ? 4 : 2}
					spellCheck={false}
					className="font-mono text-[13px]"
				/>
				{generic && (
					<Button
						type="button"
						size="xs"
						variant="secondary"
						disabled={fetching || !/^https?:\/\//.test(value.baseUrl.trim())}
						onClick={() => void fetchModels()}
					>
						{fetching ? t("settings.providers.fetching") : t("settings.providers.fetchModels")}
					</Button>
				)}
			</Field>
			<Field label={t("settings.providers.headers")} hint={t("settings.providers.headersHint")}>
				<Textarea
					value={value.headers}
					onChange={(e) => set({ headers: e.target.value })}
					rows={2}
					spellCheck={false}
					className="font-mono text-[13px]"
				/>
			</Field>
		</div>
	);
}

interface FormState {
	name: string;
	baseUrl: string;
	api: string;
	apiKey: string;
	models: string;
	headers: string;
}
const changeOf = (form: FormState, generic: boolean, known: ProviderInfo | undefined): ProviderChange => {
	const before = new Map((known?.config?.models ?? []).map((model) => [model.id, model]));
	return {
		name: form.name.trim(),
		baseUrl: form.baseUrl.trim(),
		headers: headersOf(form.headers),
		...(generic ? { api: form.api } : {}),
		...(form.apiKey ? { apiKey: form.apiKey } : {}),
		// What was set on a model before (its window, say) stays with it.
		models: idsOf(form.models).map((id) => before.get(id) ?? { id }),
	};
};

function AddDialog({ open, types, onClose }: { open: boolean; types: ProviderTypeInfo[]; onClose(): void }) {
	const { t } = useTranslation();
	const refresh = useSettings((s) => s.refreshProviders);
	const login = useSettings((s) => s.login);
	const flows = useSettings((s) => s.flows);
	const providers = useSettings((s) => s.providers);
	const [query, setQuery] = useState("");
	const [type, setType] = useState<ProviderTypeInfo>();
	const [form, setForm] = useState<FormState>({ name: "", baseUrl: "", api: "", apiKey: "", models: "", headers: "" });
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	/** Added and now signing in: the dialog stays until that is over. */
	const [added, setAdded] = useState<string>();

	const reset = useCallback(() => {
		setQuery("");
		setType(undefined);
		setError(undefined);
		setAdded(undefined);
	}, []);
	useEffect(() => {
		if (!open) reset();
	}, [open, reset]);
	const signedIn = added ? providers?.find((provider) => provider.id === added)?.auth.configured : false;
	useEffect(() => {
		if (signedIn) onClose();
	}, [signedIn, onClose]);

	const matches = useMemo(() => {
		const q = query.trim().toLowerCase();
		return types.filter((kind) => !q || kind.name.toLowerCase().includes(q) || kind.id.includes(q));
	}, [types, query]);
	const choose = (kind: ProviderTypeInfo) => {
		setType(kind);
		setForm({ name: kind.name, baseUrl: "", api: kind.api ?? APIS[0]!, apiKey: "", models: "", headers: "" });
	};
	const keyed = type ? type.generic || type.methods.some((method) => method.type === "api_key") : false;
	const oauth = type?.methods.find((method) => method.type === "oauth");

	const add = async (then?: "oauth") => {
		if (!type) return;
		setBusy(true);
		setError(undefined);
		try {
			const { id } = await getClient().request("providers.add", {
				type: type.id,
				provider: changeOf(then ? { ...form, apiKey: "" } : form, type.generic, undefined),
			});
			await refresh();
			if (then) {
				setAdded(id);
				await login(id, "oauth");
			} else onClose();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	};
	const flow = added ? latestFlow(flows, added) : undefined;
	const rowClass =
		"flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none";

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="flex max-h-[min(680px,88vh)] flex-col gap-0 p-0 sm:max-w-lg">
				{!type ? (
					<>
						<div className="space-y-1 px-5 pt-5 pb-3">
							<DialogTitle>{t("settings.providers.add")}</DialogTitle>
							<DialogDescription>{t("settings.providers.addBody")}</DialogDescription>
						</div>
						<div className="relative px-5 pb-3">
							<Search className="pointer-events-none absolute top-[18px] left-7.5 size-4 -translate-y-1/2 text-muted-foreground" />
							<Input
								value={query}
								onChange={(e) => setQuery(e.target.value)}
								placeholder={t("settings.accounts.search")}
								className="h-9 pl-8"
								autoFocus
							/>
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto border-t px-2 py-2">
							{matches.map((kind) => (
								<button key={kind.id} type="button" className={rowClass} onClick={() => choose(kind)}>
									<div className="min-w-0 flex-1">
										<div className="truncate text-sm font-medium">{kind.name}</div>
										<div className="truncate text-xs text-muted-foreground">
											{kind.generic
												? t("settings.providers.genericBody")
												: kind.methods
														.map((method) =>
															method.type === "api_key" ? t("settings.accounts.apiKey") : (method.label ?? method.name),
														)
														.join(" · ")}
										</div>
									</div>
									<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
								</button>
							))}
							{matches.length === 0 && (
								<p className="px-3 py-6 text-center text-sm text-muted-foreground">
									{t("settings.accounts.noMatch", { query })}
								</p>
							)}
						</div>
					</>
				) : (
					<>
						<div className="flex items-start gap-2 px-5 pt-5 pr-12 pb-3">
							{!added && (
								<Button
									type="button"
									variant="ghost"
									size="icon-xs"
									className="mt-0.5 -ml-1.5 shrink-0"
									aria-label={t("common.back")}
									onClick={() => setType(undefined)}
								>
									<ArrowLeft />
								</Button>
							)}
							<div className="min-w-0 space-y-1">
								<DialogTitle>{t("settings.providers.addOf", { type: type.name })}</DialogTitle>
								<DialogDescription>{t("settings.providers.addOfBody")}</DialogDescription>
							</div>
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-4">
							{added ? (
								flow ? (
									<FlowPanel flow={flow} className="mt-0" />
								) : (
									<p className="text-sm text-muted-foreground">{t("settings.providers.startingSignIn")}</p>
								)
							) : (
								<ProviderFields
									generic={type.generic}
									typeBaseUrl={type.baseUrl}
									value={form}
									onChange={setForm}
									hasKey={false}
									keyField={keyed}
								/>
							)}
							{error && <p className="mt-3 text-xs whitespace-pre-wrap text-destructive">{error}</p>}
						</div>
						<div className="flex justify-end gap-2 border-t px-5 py-3">
							{added ? (
								<Button variant="ghost" onClick={onClose}>
									{t("common.close")}
								</Button>
							) : (
								<>
									{oauth && (
										<Button variant="secondary" disabled={busy} onClick={() => void add("oauth")}>
											{oauth.label ?? t("settings.accounts.signInWith", { name: oauth.name })}
										</Button>
									)}
									{(keyed || !oauth) && (
										<Button disabled={busy || (type.generic && !form.baseUrl.trim())} onClick={() => void add()}>
											{t("settings.providers.add")}
										</Button>
									)}
								</>
							)}
						</div>
					</>
				)}
			</DialogContent>
		</Dialog>
	);
}

function EditDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const refresh = useSettings((s) => s.refreshProviders);
	const [form, setForm] = useState<FormState>({ name: "", baseUrl: "", api: "", apiKey: "", models: "", headers: "" });
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();
	const generic = provider ? provider.methods.length === 0 && provider.config?.api !== undefined : false;
	const [catalog, setCatalog] = useState<{ id: string; name: string }[]>([]);
	const [hidden, setHidden] = useState<Set<string>>(new Set());

	useEffect(() => {
		if (!provider) return;
		setError(undefined);
		setForm({
			name: provider.name,
			baseUrl: provider.config?.baseUrl ?? "",
			api: provider.config?.api ?? APIS[0]!,
			apiKey: "",
			models: (provider.config?.models ?? []).map((model) => model.id).join("\n"),
			headers: headersText(provider.config?.headers),
		});
		setHidden(new Set(provider.hidden ?? []));
		setCatalog([]);
		getClient()
			.request("providers.catalog", { id: provider.id })
			.then(({ models }) => setCatalog(models))
			.catch(() => undefined);
	}, [provider]);

	const save = async () => {
		if (!provider) return;
		setBusy(true);
		setError(undefined);
		try {
			await getClient().request("providers.update", {
				id: provider.id,
				provider: { ...changeOf(form, generic, provider), ...(generic ? {} : { hidden: [...hidden] }) },
			});
			await refresh();
			onClose();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex max-h-[min(680px,88vh)] flex-col gap-0 p-0 sm:max-w-lg">
				<div className="space-y-1 px-5 pt-5 pb-3">
					<DialogTitle>{t("settings.providers.editTitle", { name: provider?.name ?? "" })}</DialogTitle>
					<DialogDescription>
						{t("settings.providers.editBody", { type: provider?.typeName ?? "", id: provider?.id ?? "" })}
					</DialogDescription>
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto px-5 pt-2 pb-4">
					<ProviderFields
						generic={generic}
						value={form}
						onChange={setForm}
						hasKey={provider?.stored === "api_key" || provider?.auth.source === "environment"}
						keyField={generic || Boolean(provider?.methods.some((method) => method.type === "api_key"))}
						providerId={provider?.id}
					/>
					{catalog.length > 0 && (
						<div className="mt-4 space-y-1.5">
							<div className="flex items-center justify-between">
								<span className="text-[13px] font-medium">
									{t("settings.providers.offered", {
										shown: String(catalog.length - hidden.size),
										total: String(catalog.length),
									})}
								</span>
								<Button
									type="button"
									size="xs"
									variant="ghost"
									onClick={() => setHidden(hidden.size === 0 ? new Set(catalog.map((model) => model.id)) : new Set())}
								>
									{hidden.size === 0 ? t("settings.providers.offerNone") : t("settings.providers.offerAll")}
								</Button>
							</div>
							<div className="max-h-48 overflow-y-auto rounded-md border px-1 py-1">
								{catalog.map((model) => (
									<label
										key={model.id}
										className="flex cursor-pointer items-center gap-2 rounded px-2 py-1 text-[13px] hover:bg-muted"
									>
										<input
											type="checkbox"
											checked={!hidden.has(model.id)}
											onChange={(e) => {
												const next = new Set(hidden);
												if (e.target.checked) next.delete(model.id);
												else next.add(model.id);
												setHidden(next);
											}}
										/>
										<span className="truncate">{model.name}</span>
										<span className="ml-auto shrink-0 truncate font-mono text-[11px] text-muted-foreground">
											{model.id}
										</span>
									</label>
								))}
							</div>
						</div>
					)}
					{error && <p className="mt-3 text-xs whitespace-pre-wrap text-destructive">{error}</p>}
				</div>
				<div className="flex justify-end gap-2 border-t px-5 py-3">
					<Button variant="ghost" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button disabled={busy || !form.name.trim()} onClick={() => void save()}>
						{t("common.save")}
					</Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function RemoveDialog({ provider, onClose }: { provider: ProviderInfo | undefined; onClose(): void }) {
	const { t } = useTranslation();
	const refresh = useSettings((s) => s.refreshProviders);
	const refreshSettings = useSettings((s) => s.refreshSettings);
	const [naming, setNaming] = useState<string[]>([]);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		setNaming([]);
		setError(undefined);
		if (!provider) return;
		getClient()
			.request("providers.references", { id: provider.id })
			.then(({ settings }) => setNaming(settings))
			.catch(() => undefined);
	}, [provider]);

	const remove = async () => {
		if (!provider) return;
		setBusy(true);
		try {
			await getClient().request("providers.remove", { id: provider.id });
			await Promise.all([refresh(), refreshSettings()]);
			onClose();
		} catch (e) {
			setError(message(e));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={provider !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogTitle>{t("settings.providers.removeTitle", { name: provider?.name ?? "" })}</DialogTitle>
				<DialogDescription>{t("settings.providers.removeBody")}</DialogDescription>
				{naming.length > 0 && (
					<div className="text-sm">
						<p className="text-muted-foreground">{t("settings.providers.removeClears")}</p>
						<ul className="mt-1 list-disc pl-5">
							{naming.map((label) => (
								<li key={label}>{label}</li>
							))}
						</ul>
					</div>
				)}
				{error && <p className="text-xs whitespace-pre-wrap text-destructive">{error}</p>}
				<DialogFooter>
					<Button variant="ghost" onClick={onClose}>
						{t("common.cancel")}
					</Button>
					<Button variant="destructive" disabled={busy} onClick={() => void remove()}>
						{t("settings.providers.remove")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
