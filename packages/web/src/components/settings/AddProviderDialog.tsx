import type { ProviderInfo } from "@argonium/shared";
import { ArrowLeft, ChevronRight, Plus, Puzzle, Search } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { FlowPanel } from "@/components/settings/AuthFlowPanel";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { latestFlow, useSettings } from "@/stores/settings";

function methodsText(provider: ProviderInfo, t: (key: string) => string): string {
	if (provider.methods.length === 0) return t("settings.accounts.setupEnvironment");
	return provider.methods
		.map((m) => (m.type === "api_key" ? t("settings.accounts.apiKey") : (m.label ?? m.name)))
		.join(" · ");
}

/**
 * Pick a provider that is not set up yet (built-in ones pi knows) and sign in right inside the
 * dialog, or jump to adding a custom endpoint / magpie community plugins.
 */
export function AddProviderDialog({
	open,
	onOpenChange,
	providers,
	onEditEndpoint,
	onCustom,
	onPlugins,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	providers: ProviderInfo[];
	onEditEndpoint(provider: ProviderInfo): void;
	onCustom(): void;
	onPlugins(): void;
}) {
	const { t } = useTranslation();
	const allProviders = useSettings((s) => s.providers);
	const flows = useSettings((s) => s.flows);
	const login = useSettings((s) => s.login);
	const [query, setQuery] = useState("");
	const [selected, setSelected] = useState<{ id: string; at: number }>();

	const reset = useCallback(() => {
		setQuery("");
		setSelected(undefined);
	}, []);

	useEffect(() => {
		if (!open) reset();
	}, [open, reset]);

	const provider = selected ? allProviders?.find((p) => p.id === selected.id) : undefined;

	useEffect(() => {
		if (open && provider?.auth.configured) {
			reset();
			onOpenChange(false);
		}
	}, [open, provider?.auth.configured, reset, onOpenChange]);

	const q = query.trim().toLowerCase();
	const matches = providers
		.filter((p) => !q || p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q))
		.sort((a, b) => a.name.localeCompare(b.name));
	const rowClass =
		"flex w-full items-center gap-3 rounded-md px-3 py-2 text-left transition-colors hover:bg-muted focus-visible:bg-muted focus-visible:outline-none";

	const flow = provider ? latestFlow(flows, provider.id) : undefined;
	const showFlow = Boolean(
		flow && selected && (flow.status === "running" || (flow.status === "failed" && flow.startedAt >= selected.at)),
	);

	return (
		<Dialog
			open={open}
			onOpenChange={(next) => {
				if (!next) reset();
				onOpenChange(next);
			}}
		>
			<DialogContent className="flex max-h-[min(640px,85vh)] flex-col gap-0 p-0 sm:max-w-lg">
				{!provider ? (
					<>
						<div className="space-y-1 px-5 pt-5 pb-3">
							<DialogTitle>{t("settings.accounts.addProvider")}</DialogTitle>
							<DialogDescription>{t("settings.accounts.addProviderBody")}</DialogDescription>
						</div>
						<div className="px-5 pb-3">
							<div className="relative">
								<Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
								<Input
									value={query}
									onChange={(e) => setQuery(e.target.value)}
									placeholder={t("settings.accounts.search")}
									className="h-9 pl-8"
									autoFocus
								/>
							</div>
						</div>
						<div className="min-h-0 flex-1 overflow-y-auto border-t px-2 py-2">
							{matches.map((p) => (
								<button
									key={p.id}
									type="button"
									className={rowClass}
									onClick={() => {
										setSelected({ id: p.id, at: Date.now() });
										const [only] = p.methods;
										if (only && p.methods.length === 1) void login(p.id, only.type);
									}}
								>
									<div className="min-w-0 flex-1">
										<div className="truncate text-sm font-medium">{p.name}</div>
										<div className="truncate text-xs text-muted-foreground">{methodsText(p, t)}</div>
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
						<div className="space-y-0.5 border-t px-2 py-2">
							<button
								type="button"
								className={rowClass}
								onClick={() => {
									reset();
									onCustom();
								}}
							>
								<Plus className="size-4 shrink-0 text-muted-foreground" />
								<div className="min-w-0 flex-1">
									<div className="text-sm font-medium">{t("settings.accounts.addCustom")}</div>
									<div className="text-xs text-muted-foreground">{t("settings.accounts.addCustomBody")}</div>
								</div>
							</button>
							<button
								type="button"
								className={rowClass}
								onClick={() => {
									reset();
									onPlugins();
								}}
							>
								<Puzzle className="size-4 shrink-0 text-muted-foreground" />
								<div className="min-w-0 flex-1">
									<div className="text-sm font-medium">{t("settings.accounts.communityProviders")}</div>
									<div className="text-xs text-muted-foreground">{t("settings.accounts.communityProvidersBody")}</div>
								</div>
								<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
							</button>
						</div>
					</>
				) : (
					<>
						<div className="flex items-start gap-2 px-5 pt-5 pr-12 pb-3">
							<Button
								type="button"
								variant="ghost"
								size="icon-xs"
								className="mt-0.5 -ml-1.5 shrink-0"
								aria-label={t("common.back")}
								onClick={() => setSelected(undefined)}
							>
								<ArrowLeft />
							</Button>
							<div className="min-w-0 space-y-1">
								<DialogTitle>{provider.name}</DialogTitle>
								<DialogDescription>{t("settings.accounts.addProviderBody")}</DialogDescription>
							</div>
						</div>
						<div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 pt-2 pb-5">
							{showFlow && flow ? (
								<FlowPanel flow={flow} className="mt-0" />
							) : (
								<>
									{provider.methods.length > 0 ? (
										<div className="space-y-2">
											{provider.methods.map((method) => (
												<button
													key={method.type}
													type="button"
													onClick={() => void login(provider.id, method.type)}
													className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border px-3 py-2.5 text-left text-sm transition-colors hover:bg-muted"
												>
													<span className="font-medium">
														{method.type === "api_key"
															? t("settings.accounts.addKey")
															: (method.label ?? t("settings.accounts.signInWith", { name: method.name }))}
													</span>
													<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
												</button>
											))}
										</div>
									) : (
										<p className="text-sm text-muted-foreground">{t("settings.accounts.setupEnvironment")}</p>
									)}
									{provider.origin !== "plugin" && (
										<Button
											type="button"
											variant="link"
											size="xs"
											className="px-0 text-muted-foreground"
											onClick={() => {
												reset();
												onEditEndpoint(provider);
											}}
										>
											{t("settings.accounts.editEndpoint")}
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
