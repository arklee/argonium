import type { DeviceInfo, Methods } from "@argonium/shared";
import { Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Group } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { relativeTime } from "@/lib/format";
import { getClient, useApp } from "@/stores/app";

/** Devices paired with the gateway: make a pairing code for a new one, revoke one that is lost. */
export function DevicesSection() {
	const { t } = useTranslation();
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("devices"),
	);
	const [devices, setDevices] = useState<DeviceInfo[]>([]);
	const [pairing, setPairing] = useState<Methods["devices.createPairing"]["result"]>();
	const [error, setError] = useState<string>();

	const load = useCallback(async () => {
		try {
			setDevices((await getClient().request("devices.list", {})).devices);
			setError(undefined);
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	}, []);

	useEffect(() => {
		if (!supported) return;
		void load();
		// A device that redeems the code shows up without anyone pressing refresh.
		const timer = setInterval(() => void load(), 3000);
		return () => clearInterval(timer);
	}, [supported, load]);

	if (!supported) return <p className="text-sm text-muted-foreground">{t("settings.devices.unsupported")}</p>;

	// A link for the new device: through the relay when the gateway is on one, else to the gateway's own page.
	const servedByGateway = /^https?:$/.test(window.location.protocol) && !import.meta.env.DEV;
	const link = !pairing
		? undefined
		: pairing.relay
			? `${pairing.relay.url.replace(/^ws/, "http")}/#pair=${pairing.linkCode}&gateway=${pairing.relay.gatewayId}&relay=${encodeURIComponent(pairing.relay.url)}`
			: servedByGateway
				? `${window.location.origin}/#pair=${pairing.linkCode}`
				: undefined;
	return (
		<>
			{error && <p className="mb-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
			<Group
				title={t("settings.devices.pairTitle")}
				actions={
					<Button
						size="sm"
						variant="outline"
						onClick={async () => {
							try {
								setPairing(await getClient().request("devices.createPairing", {}));
							} catch (cause) {
								setError(cause instanceof Error ? cause.message : String(cause));
							}
						}}
					>
						{t("settings.devices.newCode")}
					</Button>
				}
			>
				<div className="py-3 text-sm">
					{pairing ? (
						<div className="space-y-2">
							<div className="font-mono text-2xl tracking-[0.3em] select-all">{pairing.code}</div>
							<p className="text-xs text-muted-foreground">{t("settings.devices.codeHint")}</p>
							{link && (
								<>
									<p className="pt-1 text-xs text-muted-foreground">
										{t(pairing.relay ? "settings.devices.relayLinkHint" : "settings.devices.linkHint")}
									</p>
									<p className="font-mono text-xs break-all text-muted-foreground select-all">{link}</p>
								</>
							)}
						</div>
					) : (
						<p className="text-muted-foreground">{t("settings.devices.pairHint")}</p>
					)}
				</div>
			</Group>
			<Group title={t("settings.devices.listTitle")}>
				{devices.length === 0 && (
					<div className="py-3 text-sm text-muted-foreground">{t("settings.devices.empty")}</div>
				)}
				{devices.map((device) => (
					<div key={device.id} className="flex items-center gap-3 py-2.5">
						<span
							className={`size-2 shrink-0 rounded-full ${device.connected ? "bg-emerald-500" : "bg-muted-foreground/30"}`}
						/>
						<div className="min-w-0 flex-1">
							<div className="truncate text-sm">
								{device.name}
								{device.current && (
									<span className="ml-2 text-xs text-muted-foreground">{t("settings.devices.thisDevice")}</span>
								)}
							</div>
							<div className="text-xs text-muted-foreground">
								{device.connected
									? t(device.connected === "relay" ? "settings.devices.viaRelay" : "settings.devices.direct")
									: device.lastSeenAt
										? relativeTime(device.lastSeenAt)
										: t("settings.devices.neverSeen")}
							</div>
						</div>
						<Button
							variant="ghost"
							size="icon-xs"
							className="text-muted-foreground hover:text-destructive"
							aria-label={`${t("settings.devices.revoke")}: ${device.name}`}
							title={t("settings.devices.revoke")}
							onClick={async () => {
								if (!window.confirm(t("settings.devices.confirmRevoke", { name: device.name }))) return;
								await getClient()
									.request("devices.revoke", { deviceId: device.id })
									.catch(() => undefined);
								void load();
							}}
						>
							<Trash2 />
						</Button>
					</div>
				))}
			</Group>
		</>
	);
}
