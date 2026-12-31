import type { ArgonDesktopBridge, ConnectionState } from "@argonium/shared";

/**
 * A shell feature follows the person at the keyboard. A local path follows the
 * active gateway. Automation additionally needs a gateway owned by this shell.
 * Re-evaluate at use time: a Desktop can switch to a remote environment.
 */
export function hostFeatures(shell: ArgonDesktopBridge | undefined = globalThis.window?.argonDesktop) {
	const local = shell?.edition !== "client" && shell?.isLocalGateway?.() === true;
	return {
		edition: shell ? (shell.edition ?? "legacy") : "web",
		overlays: shell?.overlays,
		saveFile: shell?.saveFile,
		files: local ? shell : undefined,
	} as const;
}

export function automationFeatures(connection?: ConnectionState, shell = globalThis.window?.argonDesktop) {
	const host = hostFeatures(shell);
	const managed = !!host.files && shell?.edition === "desktop" && shell.managed === true;
	const skydive = managed && connection?.status === "connected" && connection.capabilities.includes("skydive.offer");
	return {
		...host,
		skydive,
		pointer: skydive ? shell.skydivePointer : undefined,
	} as const;
}
