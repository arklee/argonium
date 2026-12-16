import { useTranslation } from "react-i18next";
import { Group, Row } from "@/components/settings/parts";
import { Switch } from "@/components/ui/switch";
import { setOverlayHidden, setOverlaysSuspended, useHiddenOverlays, useOverlaysSuspended } from "@/gui/surfaces/hidden";
import { useSlot } from "@/slots/hooks";

/** Floating UIs from Argon and extensions (D59). The user can turn any of them off here; hidden stays hidden. */
export function OverlaySettingsGroup() {
	const { t } = useTranslation();
	const hidden = useHiddenOverlays();
	const inWindow = useSlot("overlay.window", "global");
	const onDesktop = useSlot("overlay.desktop", "global");
	const items = new Map<string, { title: string; window: boolean; desktop: boolean }>();
	for (const [list, where] of [
		[inWindow, "window"],
		[onDesktop, "desktop"],
	] as const) {
		for (const entry of list) {
			let title = entry.id;
			try {
				title = entry.title(t);
			} catch {
				/* Keep the id. */
			}
			const item = items.get(entry.id) ?? { title, window: false, desktop: false };
			item[where] = true;
			items.set(entry.id, item);
		}
	}
	const suspended = useOverlaysSuspended();
	if (!items.size) return null;
	return (
		<Group title={t("overlays.title")}>
			<Row label={t("overlays.all")} description={t("overlays.allDescription")}>
				<Switch
					aria-label={t("overlays.all")}
					checked={!suspended}
					onCheckedChange={(on) => setOverlaysSuspended(!on)}
				/>
			</Row>
			{[...items].map(([id, item]) => (
				<Row
					key={id}
					label={item.title}
					description={[item.window && t("overlays.window"), item.desktop && t("overlays.desktop")]
						.filter(Boolean)
						.join(" · ")}
				>
					<Switch
						aria-label={t("overlays.allow", { name: item.title })}
						disabled={suspended}
						checked={!hidden.has(id)}
						onCheckedChange={(on) => setOverlayHidden(id, !on)}
					/>
				</Row>
			))}
		</Group>
	);
}
