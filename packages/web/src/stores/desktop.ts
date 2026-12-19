import { toast } from "sonner";
import { create } from "zustand";
import { gatewayHost, isLoopbackGateway } from "@/lib/connection";
import { useApp } from "@/stores/app";

interface DesktopState {
	/**
	 * Pick a project folder via the host OS dialog when running on desktop in the local environment.
	 * Returns `undefined` when unavailable (browser or remote environment) so callers fall back to the
	 * in-app folder browser, or `null` when the user canceled the native dialog.
	 */
	pickLocalDirectory(defaultPath?: string): Promise<string | null | undefined>;
	openLocalPath(path: string): Promise<boolean>;
	/** Move a local path to the OS trash; throws with a readable message on failure. */
	trashLocalPath(path: string): Promise<void>;
	revealLocalPath(path: string): Promise<boolean>;
}

const desktopBridge = typeof window === "undefined" ? undefined : window.argonDesktop;

export function localFiles() {
	if (desktopBridge?.isLocalGateway?.() === false) return;
	return desktopBridge;
}

export function useDesktopActions() {
	const files = localFiles();
	const openLocalPath = useDesktop((s) => s.openLocalPath);
	const revealLocalPath = useDesktop((s) => s.revealLocalPath);
	return { canOpenLocal: !!files?.openPath && !!files.showItemInFolder, openLocalPath, revealLocalPath };
}

function cleanIpcError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export const useDesktop = create<DesktopState>(() => ({
	async pickLocalDirectory(defaultPath) {
		const files = localFiles();
		if (!files?.pickDirectory) return undefined;
		try {
			return await files.pickDirectory(defaultPath);
		} catch (error) {
			toast.error(cleanIpcError(error));
			return null;
		}
	},
	async openLocalPath(path) {
		const files = localFiles();
		if (!files?.openPath) return false;
		try {
			await files.openPath(path);
			return true;
		} catch (error) {
			toast.error(cleanIpcError(error));
			return false;
		}
	},
	async trashLocalPath(path) {
		const files = localFiles();
		if (!files?.trashItem) throw new Error("The trash is only available for the local environment");
		try {
			await files.trashItem(path);
		} catch (error) {
			throw new Error(cleanIpcError(error));
		}
	},
	async revealLocalPath(path) {
		const files = localFiles();
		if (!files?.showItemInFolder) return false;
		try {
			await files.showItemInFolder(path);
			return true;
		} catch (error) {
			toast.error(cleanIpcError(error));
			return false;
		}
	},
}));

/** The active environment's name when it is another machine (not "local"); undefined on this computer or in a browser. */
export function useRemoteEnvironmentName(): string | undefined {
	const environmentName = useApp((s) => s.environment?.name);
	const url = useApp((s) => s.gatewayUrl);
	return desktopBridge && url && !isLoopbackGateway(url) ? (environmentName ?? gatewayHost(url)) : undefined;
}
