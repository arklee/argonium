import type { Reminder } from "@argonium/gui-sdk";

// The host bounds live reminders and withdraws them on resolution. Limit only transient bubbles here.
export function enqueueReminder(list: readonly Reminder[], reminder: Reminder) {
	const next = list.filter((item) => item.key !== reminder.key);
	next.push(reminder);
	if (reminder.kind !== "input" && next.filter((item) => item.kind !== "input").length > 8)
		next.splice(
			next.findIndex((item) => item.kind !== "input"),
			1,
		);
	return next;
}
