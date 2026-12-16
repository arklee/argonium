import type { DesktopNotificationInput, DesktopNotificationTarget } from "@argonium/shared";

export type Availability = NotificationPermission | "unsupported" | "upgrade";
export async function availability(request = false): Promise<Availability> {
	try {
		const shell = window.argonDesktop;
		if (shell) {
			if (!shell.notifications) return "upgrade";
			return (await shell.notifications.isSupported()) ? "granted" : "unsupported";
		}
		if (!window.isSecureContext || !window.Notification) return "unsupported";
		return request && Notification.permission === "default"
			? await Notification.requestPermission()
			: Notification.permission;
	} catch {
		return "unsupported";
	}
}

type Click = (id: string, target?: DesktopNotificationTarget) => void;
const browser = new Map<string, Notification>();
let click: Click | undefined;
export const platform = {
	onClick(listener: Click) {
		const bridge = window.argonDesktop?.notifications;
		if (bridge) return bridge.onClick(listener);
		click = listener;
		return () => {
			if (click === listener) click = undefined;
		};
	},
	async show(input: DesktopNotificationInput, tag: string): Promise<boolean> {
		try {
			if (window.argonDesktop) return (await window.argonDesktop.notifications?.show(input)) ?? false;
			if (!window.isSecureContext || !window.Notification || Notification.permission !== "granted") return false;
			const { id, title, body, silent, target } = input;
			const instance = new Notification(title, { body, silent, tag });
			browser.set(id, instance);
			instance.onclose = instance.onerror = () => browser.delete(id);
			instance.onclick = () => {
				if (browser.get(id) !== instance) return;
				window.focus();
				click?.(id, target);
				instance.close();
				browser.delete(id);
			};
			return true;
		} catch {
			return false;
		}
	},
	async close(id: string) {
		try {
			if (window.argonDesktop) {
				await window.argonDesktop.notifications?.close(id);
				return;
			}
			const instance = browser.get(id);
			browser.delete(id);
			instance?.close();
		} catch {
			/* Delivery is best effort. */
		}
	},
};
