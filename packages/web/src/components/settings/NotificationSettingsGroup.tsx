import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Choice, Group, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { listChannels, subscribeChannels } from "@/lib/notifications/channels";
import { type Availability, availability, platform } from "@/lib/notifications/platform";
import { updateNotifications, useNotificationPreferences } from "@/lib/notifications/preferences";
import { useApp } from "@/stores/app";

let testId: string | undefined;
export function NotificationSettingsGroup() {
	const { t } = useTranslation();
	const prefs = useNotificationPreferences();
	const needsUpgrade = useApp(
		(s) => s.connection?.status === "connected" && !s.connection.capabilities.includes("system.notifications"),
	);
	const [status, setStatus] = useState<Availability>();
	useEffect(() => {
		const refresh = () => void availability().then(setStatus);
		refresh();
		window.addEventListener("focus", refresh);
		return () => window.removeEventListener("focus", refresh);
	}, []);
	const blocked = !status || status === "unsupported" || status === "upgrade";
	// Overlays that can show reminders (D59): only listed while they are on.
	const channels = useSyncExternalStore(subscribeChannels, listChannels, listChannels);
	const system = !blocked && prefs.enabled;
	const routed = channels.some((c) => c.id === prefs.channel);
	const delivery = routed ? `${prefs.channel}\n${prefs.channelMode}` : "system";
	const switches = ["completed", "input", "error", "extension", ...(system ? ["sound" as const] : [])] as const;
	async function authorize() {
		const result = await availability(true);
		setStatus(result);
		if (result === "granted") return true;
		toast.error(t(`systemNotifications.${result}`));
		return false;
	}
	async function toggle(enabled: boolean) {
		if (enabled && !(await authorize())) return;
		if (!enabled && testId) void platform.close(testId);
		updateNotifications({ enabled });
	}
	async function test() {
		if (!(await authorize())) return;
		if (testId) void platform.close(testId);
		testId = crypto.randomUUID();
		const sent = await platform.show(
			{ id: testId, title: "Argonium", body: t("systemNotifications.sample"), silent: !prefs.sound },
			"argon-test",
		);
		if (sent) toast(t("systemNotifications.submitted"));
		else toast.error(t("systemNotifications.failed"));
	}
	return (
		<Group
			title={t("systemNotifications.title")}
			actions={
				<Button size="sm" variant="outline" disabled={blocked} onClick={test}>
					{t("systemNotifications.test")}
				</Button>
			}
		>
			<Row
				label={t("systemNotifications.enabled")}
				description={
					<>
						{status && status !== "granted" && <p>{t(`systemNotifications.${status}`)}</p>}
						{needsUpgrade && <p>{t("systemNotifications.backend")}</p>}
					</>
				}
			>
				<Switch
					aria-label={t("systemNotifications.enabled")}
					checked={!blocked && prefs.enabled}
					disabled={blocked}
					onCheckedChange={toggle}
				/>
			</Row>
			{channels.length > 0 && (
				<Row label={t("systemNotifications.delivery")} description={t("systemNotifications.deliveryDescription")}>
					<Choice
						value={delivery}
						ariaLabel={t("systemNotifications.delivery")}
						options={[
							...channels.flatMap((c) => [
								{ value: `${c.id}\nfirst`, label: t("systemNotifications.channelFirst", { name: c.title() }) },
								{ value: `${c.id}\nboth`, label: t("systemNotifications.channelBoth", { name: c.title() }) },
							]),
							{ value: "system", label: t("systemNotifications.systemOnly") },
						]}
						onChange={(value) => {
							if (value === "system") return updateNotifications({ channel: null });
							const [channel, mode] = value.split("\n");
							if (channel) updateNotifications({ channel, channelMode: mode === "both" ? "both" : "first" });
						}}
					/>
				</Row>
			)}
			{system && (
				<Row label={t("systemNotifications.timing")}>
					<Choice
						value={prefs.timing}
						ariaLabel={t("systemNotifications.timing")}
						options={(["background", "unviewed", "always"] as const).map((value) => ({
							value,
							label: t(`systemNotifications.${value}`),
						}))}
						onChange={(timing) => updateNotifications({ timing })}
					/>
				</Row>
			)}
			{(system || routed) && (
				<>
					{switches.map((key) => (
						<Row key={key} label={t(`systemNotifications.${key}`)}>
							<Switch
								aria-label={t(`systemNotifications.${key}`)}
								checked={prefs[key]}
								onCheckedChange={(value) => updateNotifications({ [key]: value })}
							/>
						</Row>
					))}
					<Row label={t("systemNotifications.preview")} description={t("systemNotifications.privacy")}>
						<Choice
							value={prefs.preview}
							ariaLabel={t("systemNotifications.preview")}
							options={(["name", "full", "hidden"] as const).map((value) => ({
								value,
								label: t(`systemNotifications.${value}`),
							}))}
							onChange={(preview) => updateNotifications({ preview })}
						/>
					</Row>
				</>
			)}
		</Group>
	);
}
