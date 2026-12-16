import type { NotificationContent } from "./protocol.ts";

function plainText(value: unknown, max: number): value is string {
	return typeof value === "string" && value.length <= max && !/\p{Cc}/u.test(value);
}

export function isNotificationKey(value: unknown): value is string {
	return plainText(value, 128) && value.trim().length > 0;
}

export function isNotificationContent(value: unknown): value is NotificationContent {
	if (!value || typeof value !== "object" || Array.isArray(value)) return false;
	const { title, body, level, silent } = value as Record<string, unknown>;
	return (
		Object.keys(value).every((key) => ["title", "body", "level", "silent"].includes(key)) &&
		plainText(title, 120) &&
		title.trim().length > 0 &&
		(body === undefined || plainText(body, 500)) &&
		(level === undefined || level === "info" || level === "success" || level === "warning" || level === "error") &&
		(silent === undefined || typeof silent === "boolean")
	);
}
