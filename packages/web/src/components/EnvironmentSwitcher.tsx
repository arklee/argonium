import { Check, ChevronsUpDown, Laptop, Plus, Server, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import {
	activeGatewayUrl,
	forgetGateway,
	gatewayHealth,
	gatewayHost,
	isLoopbackGateway,
	looksLikePairingCode,
	pairDevice,
	rememberGateway,
	type SavedGateway,
	savedGateways,
	switchGateway,
} from "@/lib/connection";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";

type Health = Record<string, { online: boolean; name?: string } | undefined>;

/** Green when connected, red when the connection failed for good, pulsing amber while (re)connecting. */
export function ConnectionDot() {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	return (
		<span
			className={cn(
				"size-2 shrink-0 rounded-full",
				connection?.status === "connected"
					? "bg-emerald-500"
					: connection?.status === "failed"
						? "bg-destructive"
						: "animate-pulse bg-amber-500",
			)}
			title={connection && t(`connection.status.${connection.status}`)}
		/>
	);
}

function GatewayIcon({ url, className }: { url?: string; className?: string }) {
	const Icon = url && isLoopbackGateway(url) ? Laptop : Server;
	return <Icon className={cn("size-3.5 shrink-0", className)} />;
}

function useGatewayHealth(gateways: SavedGateway[], enabled: boolean): Health {
	const [health, setHealth] = useState<Health>({});
	const urls = gateways.map((gateway) => gateway.url).join("\n");
	useEffect(() => {
		if (!enabled) return;
		let stale = false;
		for (const url of urls ? urls.split("\n") : []) {
			void gatewayHealth(url).then((result) => {
				if (!stale) setHealth((current) => ({ ...current, [url]: result }));
			});
		}
		return () => {
			stale = true;
		};
	}, [urls, enabled]);
	return health;
}

/**
 * Sidebar footer: which gateway this window shows, and the others this device is paired with. A gateway is started
 * by the user on its machine; from here one can only pair with a running one, switch between them, or forget one.
 */
export function EnvironmentSwitcher() {
	const { t } = useTranslation();
	const environment = useApp((s) => s.environment);
	const connected = useApp((s) => s.connection?.status === "connected");
	const [open, setOpen] = useState(false);
	const [managing, setManaging] = useState(false);
	const [gateways, setGateways] = useState(savedGateways);
	const active = activeGatewayUrl();
	const health = useGatewayHealth(gateways, open || managing);

	// Keep the name the gateway gives itself, so the list reads well while it is offline.
	useEffect(() => {
		if (!connected || !environment?.name || !active) return;
		const known = savedGateways().find((gateway) => gateway.url === active);
		if (!known || known.name === environment.name) return;
		rememberGateway(known, environment.name);
		setGateways(savedGateways());
	}, [connected, environment?.name, active]);

	const name = environment?.name ?? (active ? gatewayHost(active) : "—");

	return (
		<>
			<GatewaysDialog
				open={managing}
				onOpenChange={setManaging}
				gateways={gateways}
				health={health}
				active={active}
				changed={() => setGateways(savedGateways())}
			/>
			<DropdownMenu open={open} onOpenChange={setOpen}>
				<DropdownMenuTrigger asChild>
					<button
						type="button"
						className="-mx-1.5 flex min-w-0 flex-1 items-center gap-2 rounded-md px-1.5 py-1 text-left outline-none hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
						title={t("gateways.switch")}
					>
						<GatewayIcon url={active} />
						<span className="min-w-0 flex-1 truncate">{name}</span>
						<ConnectionDot />
						<ChevronsUpDown className="size-3 shrink-0 opacity-60" />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="start" side="top" className="w-72">
					<DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
						{t("gateways.title")}
					</DropdownMenuLabel>
					{gateways.map((gateway) => {
						const state = health[gateway.url];
						return (
							<DropdownMenuItem
								key={gateway.url}
								onSelect={() => gateway.url !== active && switchGateway(gateway)}
								className="gap-2"
							>
								<GatewayIcon url={gateway.url} />
								<span className="min-w-0 flex-1">
									<span className="block truncate">{gateway.name ?? state?.name ?? gatewayHost(gateway.url)}</span>
									<span className="block truncate text-xs text-muted-foreground">{gatewayHost(gateway.url)}</span>
								</span>
								<GatewayState state={state} probed={gateway.url in health} />
								{gateway.url === active && <Check className="size-3.5 shrink-0" />}
							</DropdownMenuItem>
						);
					})}
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => setManaging(true)} className="gap-2">
						<Plus className="size-3.5" />
						{t("gateways.manage")}
					</DropdownMenuItem>
				</DropdownMenuContent>
			</DropdownMenu>
		</>
	);
}

function GatewayState({ state, probed }: { state?: { online: boolean }; probed: boolean }) {
	const { t } = useTranslation();
	if (!probed) return <span className="size-2 shrink-0 animate-pulse rounded-full bg-muted-foreground/40" />;
	// Through a relay there is nothing to ask without connecting.
	if (!state) return <span className="shrink-0 text-xs text-muted-foreground">{t("gateways.viaRelay")}</span>;
	return (
		<span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
			<span className={cn("size-2 rounded-full", state.online ? "bg-emerald-500" : "bg-muted-foreground/40")} />
			{state.online ? t("gateways.online") : t("gateways.offline")}
		</span>
	);
}

function GatewaysDialog({
	open,
	onOpenChange,
	gateways,
	health,
	active,
	changed,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	gateways: SavedGateway[];
	health: Health;
	active?: string;
	changed(): void;
}) {
	const { t } = useTranslation();
	const [url, setUrl] = useState("");
	const [code, setCode] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string>();

	const add = async () => {
		const address = url.trim().replace(/^http/, "ws");
		const target = /^(wss?|relay):/.test(address) ? address : `ws://${address}`;
		setBusy(true);
		setError(undefined);
		try {
			if (!looksLikePairingCode(code)) throw new Error(t("gateways.needCode"));
			switchGateway(await pairDevice({ url: target, code: code.trim() }));
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
			setBusy(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="max-w-md">
				<DialogHeader>
					<DialogTitle>{t("gateways.title")}</DialogTitle>
					<DialogDescription>{t("gateways.description")}</DialogDescription>
				</DialogHeader>
				<ul className="divide-y rounded-md border text-sm">
					{gateways.map((gateway) => (
						<li key={gateway.url} className="flex items-center gap-2 px-3 py-2">
							<GatewayIcon url={gateway.url} />
							<span className="min-w-0 flex-1">
								<span className="block truncate">
									{gateway.name ?? health[gateway.url]?.name ?? gatewayHost(gateway.url)}
								</span>
								<span className="block truncate text-xs text-muted-foreground">{gatewayHost(gateway.url)}</span>
							</span>
							<GatewayState state={health[gateway.url]} probed={gateway.url in health} />
							{gateway.url === active ? (
								<span className="shrink-0 text-xs text-muted-foreground">{t("gateways.current")}</span>
							) : (
								<>
									<Button variant="outline" size="xs" onClick={() => switchGateway(gateway)}>
										{t("gateways.open")}
									</Button>
									<Button
										variant="ghost"
										size="icon-xs"
										title={t("gateways.forget")}
										aria-label={t("gateways.forget")}
										onClick={() => {
											forgetGateway(gateway.url);
											changed();
										}}
									>
										<Trash2 />
									</Button>
								</>
							)}
						</li>
					))}
				</ul>
				<form
					className="space-y-2"
					onSubmit={(event) => {
						event.preventDefault();
						if (url.trim() && code.trim() && !busy) void add();
					}}
				>
					<p className="text-sm font-medium">{t("gateways.add")}</p>
					<p className="text-xs text-muted-foreground">
						<Trans
							t={t}
							i18nKey="gateways.addHint"
							components={{ command: <code className="rounded bg-muted px-1" /> }}
						/>
					</p>
					{error && <p className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-destructive">{error}</p>}
					<Input
						value={url}
						onChange={(event) => setUrl(event.target.value)}
						placeholder={t("gateways.addressPlaceholder")}
						aria-label={t("connection.backendUrl")}
						autoCapitalize="off"
						autoCorrect="off"
						spellCheck={false}
					/>
					<div className="flex gap-2">
						<Input
							value={code}
							onChange={(event) => setCode(event.target.value)}
							placeholder={t("gateways.codePlaceholder")}
							aria-label={t("gateways.codePlaceholder")}
							autoCapitalize="characters"
							autoCorrect="off"
							autoComplete="off"
							spellCheck={false}
						/>
						<Button type="submit" disabled={!url.trim() || !code.trim() || busy}>
							{busy ? t("connection.pairing") : t("gateways.pair")}
						</Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}
