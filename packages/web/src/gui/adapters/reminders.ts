import type { GuiReminders, ReminderHandlers } from "@argonium/gui-sdk";
import { useContext, useEffect, useRef } from "react";
import { t } from "@/i18n";
import { registerChannel } from "@/lib/notifications/channels";
import { GuiError } from "../runtime/lifecycle";
import { OverlayEntryContext } from "../surfaces/overlay";

/** D59: an overlay offers itself as a reminder channel while mounted. Identity and kind come from the host. */
export const reminders: GuiReminders = Object.freeze({
	useChannel(handlers: ReminderHandlers) {
		const info = useContext(OverlayEntryContext);
		if (!info) throw new GuiError("invalid", "useChannel() is only available inside an overlay");
		const latest = useRef(handlers);
		latest.current = handlers;
		const { id, kind, title } = info;
		useEffect(
			() =>
				registerChannel({
					id,
					kind,
					title: () => {
						try {
							return title(t);
						} catch {
							return id;
						}
					},
					show: (reminder) => latest.current.show(Object.freeze({ ...reminder })),
					close: (key) => latest.current.close(key),
				}),
			[id, kind, title],
		);
	},
});
