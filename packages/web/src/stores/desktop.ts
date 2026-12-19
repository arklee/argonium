/**
 * Environments the desktop shell offers (local, SSH, WSL), read through the preload bridge.
 * Switching reloads the whole page onto the other environment (docs/remote.md "切换环境"), so this
 * store only describes the current window; nothing here survives a switch. In a plain browser the
 * bridge is absent and `available` stays false.
 */

import type {
	CreateSshHostInput,
	DesktopConnection,
	DesktopFixConsent,
	DesktopIdentityChange,
	DesktopInstallState,
	DesktopLinkState,
	DesktopReleaseSource,
	DesktopRemedy,
	DesktopRemoteStatus,
	DesktopRuntimeInfo,
	DesktopSshHost,
	DesktopSshPrompt,
	DesktopSshPromptReply,
	DesktopUpdateState,
	DesktopWslDistribution,
	ParsedSshHostPreview,
	WslTarget,
} from "@argonium/shared";
import { toast } from "sonner";
import { create } from "zustand";
import { gatewayHost, isLoopbackGateway } from "@/lib/connection";
import { useApp } from "@/stores/app";

interface DesktopState {
	/** Whether this shell manages SSH / WSL connections. Independent of file operations. */
	available: boolean;
	/** The shell can list and add SSH connections (not on Windows in 3.2). */
	sshAvailable: boolean;
	/** The shell supports creating new SSH hosts directly from the GUI. */
	sshCreateAvailable: boolean;
	wslAvailable: boolean;
	updatesAvailable: boolean;
	update?: DesktopUpdateState;
	updateDialogOpen: boolean;
	dismissedUpdateVersion?: string;
	autoPromptedUpdateVersion?: string;
	setUpdateDialogOpen(open: boolean): void;
	dismissUpdateVersion(version: string): void;
	markUpdateAutoPrompted(version: string): void;
	checkUpdates(): Promise<void>;
	downloadUpdate(): Promise<void>;
	installAndRestartUpdate(): Promise<void>;
	openUpdateInstaller(): Promise<void>;
	revealUpdateInstaller(): Promise<void>;
	setUpdatePreferences(patch: { autoCheck?: boolean; source?: DesktopReleaseSource }): Promise<void>;
	wslDistributions(): Promise<DesktopWslDistribution[]>;
	wslUsers(distro: string): Promise<{ users: string[]; defaultUser: string }>;
	addWsl(target: WslTarget): Promise<void>;
	stopRuntime(): Promise<void>;
	connections: DesktopConnection[];
	activeId?: string;
	link?: DesktopLinkState;
	identityChange?: DesktopIdentityChange;
	runtime?: DesktopRuntimeInfo;
	/** What main diagnosed for the active SSH / WSL connection and how to fix it (docs/remote-lifecycle.md). */
	remote?: DesktopRemoteStatus;
	/** Latest install / restart progress of the active connection (byte counts for the fix steps). */
	install?: DesktopInstallState;
	/** Pending interactive SSH prompt (host key, password, passphrase, OTP). */
	sshPrompt?: DesktopSshPrompt;
	switching?: string;
	manageOpen: boolean;
	switchTo(id: string): Promise<void>;
	retryConnection(): Promise<void>;
	refresh(): Promise<void>;
	refreshRuntime(): Promise<void>;
	sshHosts(): Promise<DesktopSshHost[]>;
	addSsh(alias: string): Promise<DesktopConnection | undefined>;
	previewSshCommand(spec: string, alias?: string): Promise<ParsedSshHostPreview>;
	createSshHost(input: CreateSshHostInput): Promise<DesktopConnection | undefined>;
	respondSshPrompt(id: string, reply: DesktopSshPromptReply): Promise<void>;
	remove(id: string): Promise<void>;
	confirmIdentity(): Promise<void>;
	/** Run `remedy` for the active connection; failures land in `remote.failed`, not in a toast. */
	fix(remedy: DesktopRemedy, consent?: DesktopFixConsent): Promise<void>;
	/** The tail of the active remote's backend log. */
	remoteLog(): Promise<string>;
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
const bridge = desktopBridge?.connections;
const updatesBridge = desktopBridge?.updates;

// Tauri supplies local methods directly. Older hosts also track the active environment.
export function localFiles({ activeId }: Pick<DesktopState, "activeId">) {
	if ((bridge && activeId !== "local") || desktopBridge?.isLocalGateway?.() === false) return;
	return desktopBridge;
}

export function useDesktopActions() {
	const files = useDesktop(localFiles);
	const openLocalPath = useDesktop((s) => s.openLocalPath);
	const revealLocalPath = useDesktop((s) => s.revealLocalPath);
	return { canOpenLocal: !!files?.openPath && !!files.showItemInFolder, openLocalPath, revealLocalPath };
}

const DISMISSED_UPDATE_VERSION_KEY = "argon:update:dismissedVersion";

function readDismissedUpdateVersion(): string | undefined {
	try {
		return typeof window === "undefined"
			? undefined
			: (window.localStorage.getItem(DISMISSED_UPDATE_VERSION_KEY) ?? undefined);
	} catch {
		return undefined;
	}
}

function writeDismissedUpdateVersion(version: string): void {
	try {
		if (typeof window !== "undefined") window.localStorage.setItem(DISMISSED_UPDATE_VERSION_KEY, version);
	} catch {
		// Ignore storage errors (private mode / quota).
	}
}

export function hasDesktopUpdate(update?: DesktopUpdateState): boolean {
	return update?.status === "available" || update?.status === "downloading" || update?.status === "downloaded";
}

export function cleanIpcError(error: unknown): string {
	return error instanceof Error
		? error.message.replace(/^Error invoking remote method '[^']+': ([A-Za-z]*Error: )?/, "")
		: String(error);
}

export const useDesktop = create<DesktopState>((set, get) => ({
	available: bridge !== undefined,
	sshAvailable: bridge?.sshHosts !== undefined && bridge.addSsh !== undefined,
	sshCreateAvailable: bridge?.createSshHost !== undefined && bridge.previewSshCommand !== undefined,
	wslAvailable: bridge?.wslDistributions !== undefined,
	updatesAvailable: updatesBridge !== undefined,
	updateDialogOpen: false,
	dismissedUpdateVersion: readDismissedUpdateVersion(),
	setUpdateDialogOpen(open) {
		set({ updateDialogOpen: open });
	},
	dismissUpdateVersion(version) {
		writeDismissedUpdateVersion(version);
		set({ dismissedUpdateVersion: version, updateDialogOpen: false });
	},
	markUpdateAutoPrompted(version) {
		set({ autoPromptedUpdateVersion: version });
	},
	async checkUpdates() {
		if (!updatesBridge) return;
		try {
			const update = await updatesBridge.check();
			set({ update });
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async downloadUpdate() {
		if (!updatesBridge) return;
		try {
			const update = await updatesBridge.download();
			set({ update });
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async installAndRestartUpdate() {
		if (!updatesBridge?.installAndRestart) return;
		try {
			await updatesBridge.installAndRestart();
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async openUpdateInstaller() {
		if (!updatesBridge) return;
		try {
			await updatesBridge.openInstaller();
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async revealUpdateInstaller() {
		if (!updatesBridge) return;
		try {
			await updatesBridge.revealInstaller();
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async setUpdatePreferences(patch) {
		if (!updatesBridge) return;
		try {
			const update = await updatesBridge.setPreferences(patch);
			set({ update });
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	wslDistributions: async () => (await bridge?.wslDistributions?.()) ?? [],
	wslUsers: async (distro) => (await bridge?.wslUsers?.(distro)) ?? { users: [], defaultUser: "" },
	async addWsl(target) {
		await bridge?.addWsl?.(target);
		await get().refresh();
	},
	async stopRuntime() {
		const id = get().activeId;
		if (!id || !bridge?.stopRuntime) return;
		set({ install: { connectionId: id, phase: "stopping" } });
		try {
			await bridge.stopRuntime(id);
		} catch (error) {
			const message = cleanIpcError(error);
			set({ install: { connectionId: id, phase: "failed", message } });
			toast.error(message);
		}
	},
	connections: [],
	manageOpen: false,
	async switchTo(id) {
		if (!bridge || get().switching || id === get().activeId) return;
		set({ switching: id });
		try {
			// The window reloads onto the new environment; this page is discarded.
			await bridge.switchTo(id);
		} catch (error) {
			toast.error(cleanIpcError(error));
		} finally {
			set({ switching: undefined });
		}
	},
	async retryConnection() {
		const id = get().activeId;
		if (!bridge?.retry || !id) {
			window.location.reload();
			return;
		}
		try {
			await bridge.retry(id);
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async refresh() {
		if (!bridge) return;
		const { activeId, connections, link, identityChange, runtime, remote, sshPrompt } = await bridge.list();
		set((s) => ({
			activeId,
			connections,
			link: link ?? s.link,
			identityChange,
			runtime,
			remote,
			sshPrompt,
			install: runtime?.install ?? s.install,
		}));
	},
	async refreshRuntime() {
		if (!bridge?.refreshRuntime) return;
		try {
			await bridge.refreshRuntime();
			await get().refresh();
		} catch (error) {
			toast.error(cleanIpcError(error));
			await get().refresh();
		}
	},
	async sshHosts() {
		return (await bridge?.sshHosts?.()) ?? [];
	},
	async addSsh(alias) {
		try {
			const added = await bridge?.addSsh?.(alias);
			await get().refresh();
			return added;
		} catch (error) {
			toast.error(cleanIpcError(error));
			return undefined;
		}
	},
	async previewSshCommand(spec, alias) {
		if (!bridge?.previewSshCommand) throw new Error("SSH preview unavailable");
		return await bridge.previewSshCommand(spec, alias);
	},
	async createSshHost(input) {
		if (!bridge?.createSshHost) return undefined;
		try {
			const created = await bridge.createSshHost(input);
			await get().refresh();
			return created;
		} catch (error) {
			toast.error(cleanIpcError(error));
			return undefined;
		}
	},
	async respondSshPrompt(id, reply) {
		if (!bridge?.respondSshPrompt) return;
		try {
			await bridge.respondSshPrompt(id, reply);
			set((s) => (s.sshPrompt?.id === id ? { sshPrompt: undefined } : {}));
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async remove(id) {
		try {
			await bridge?.remove?.(id);
			await get().refresh();
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async fix(remedy, consent = {}) {
		const id = get().activeId;
		if (!id) return;
		if (remedy === "update_app") {
			set({ updateDialogOpen: true });
			void get().checkUpdates();
			return;
		}
		if (!bridge?.fix) return;
		try {
			await bridge.fix(id, remedy, consent);
		} catch (error) {
			// main records failures inside the pipeline in `remote.failed`; only a refusal before it starts needs a toast.
			if (!get().remote?.failed) toast.error(cleanIpcError(error));
		}
	},
	async remoteLog() {
		const id = get().activeId;
		if (!id || !bridge?.remoteLog) return "";
		return await bridge.remoteLog(id);
	},
	async confirmIdentity() {
		const id = get().activeId;
		if (!id) return;
		try {
			// Reloads the window onto the accepted identity.
			await bridge?.confirmIdentity?.(id);
		} catch (error) {
			toast.error(cleanIpcError(error));
		}
	},
	async pickLocalDirectory(defaultPath) {
		if (!desktopBridge?.pickDirectory) return undefined;
		let { activeId } = get();
		if (!activeId && bridge) {
			await get()
				.refresh()
				.catch(() => undefined);
			activeId = get().activeId;
		}
		if (!localFiles({ activeId })) return undefined;
		try {
			return await desktopBridge.pickDirectory(defaultPath);
		} catch (error) {
			toast.error(cleanIpcError(error));
			return null;
		}
	},
	async openLocalPath(path) {
		const files = localFiles(get());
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
		const files = localFiles(get());
		if (!files?.trashItem) throw new Error("The trash is only available for the local environment");
		try {
			await files.trashItem(path);
		} catch (error) {
			throw new Error(cleanIpcError(error));
		}
	},
	async revealLocalPath(path) {
		const files = localFiles(get());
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

export function useActiveConnection(): DesktopConnection | undefined {
	return useDesktop((s) => s.connections.find((connection) => connection.id === s.activeId));
}

/** The active environment's name when it is another machine (not "local"); undefined on this computer or in a browser. */
export function useRemoteEnvironmentName(): string | undefined {
	const remote = useActiveConnection();
	const environmentName = useApp((s) => s.environment?.name);
	const url = useApp((s) => s.gatewayUrl);
	if (!bridge && desktopBridge && url && !isLoopbackGateway(url)) return environmentName ?? gatewayHost(url);
	return remote && remote.kind !== "local"
		? remote.kind === "wsl"
			? remote.label
			: (environmentName ?? remote.label)
		: undefined;
}

if (bridge) {
	useDesktop
		.getState()
		.refresh()
		.catch((error) => console.error("Could not list desktop connections", error));
	bridge.onLinkState((link) => {
		const { activeId } = useDesktop.getState();
		if (activeId && link.connectionId !== activeId) return;
		useDesktop.setState({ link });
		// Sync runtime versions, manifest availability, and pending identity changes whenever link state settles.
		if (link.state === "connected" || link.state === "lost") {
			void useDesktop.getState().refresh();
		}
	});
	bridge.onInstallState?.((install) => {
		const { activeId } = useDesktop.getState();
		if (activeId && install.connectionId !== activeId) return;
		useDesktop.setState({ install });
		if (install.phase === "done" || install.phase === "failed") {
			void useDesktop.getState().refresh();
		}
	});
	bridge.onRemoteStatus?.((remote) => {
		const { activeId } = useDesktop.getState();
		if (activeId && remote.connectionId !== activeId) return;
		useDesktop.setState({ remote });
	});
	bridge.onSshPrompt?.((sshPrompt) => {
		useDesktop.setState({ sshPrompt });
	});
}

if (updatesBridge) {
	updatesBridge
		.get()
		.then((update) => useDesktop.setState({ update }))
		.catch((error) => console.error("Could not load desktop update state", error));
	updatesBridge.onState((update) => useDesktop.setState({ update }));
}
