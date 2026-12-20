/**
 * Desktop capabilities installed before the Web app loads. Tauri implements a subset.
 * Local paths, downloads and window controls are independent.
 * The host must check permissions again when a method is called.
 */

/** Window controls on Linux and Windows. Only Linux can change the system title bar. */
export interface DesktopWindowState {
	/** Native frame and title bar; when false the window is frameless and the renderer draws the window buttons. */
	systemTitleBar: boolean;
	/** Effective setting: closing the window hides it instead of quitting. */
	keepInBackground?: boolean;
	/** True when the user set keepInBackground explicitly; false when it follows tray detection. */
	keepInBackgroundExplicit?: boolean;
	/** A StatusNotifierItem host was detected at startup, so a tray icon is shown. */
	trayAvailable?: boolean;
	maximized: boolean;
}

export interface DesktopWindowBridge {
	get(): Promise<DesktopWindowState>;
	showMenu?(): void;
	/** `keepInBackground: null` goes back to following tray detection. */
	setPreferences?(patch: { systemTitleBar?: boolean; keepInBackground?: boolean | null }): Promise<DesktopWindowState>;
	minimize(): void;
	toggleMaximize(): void;
	close(): void;
	onState(listener: (state: DesktopWindowState) => void): () => void;
}

export interface DesktopNotificationTarget {
	environmentId: string;
	instanceId?: string;
	sessionId: string;
	sessionPath?: string;
}

export interface DesktopNotificationInput {
	/** Opaque UUID. The target stays in memory and is never sent to the OS. */
	target?: DesktopNotificationTarget;
	id: string;
	title: string;
	body?: string;
	silent: boolean;
}

export interface DesktopNotificationsBridge {
	isSupported(): Promise<boolean>;
	/** True means submitted, not necessarily displayed by the OS. */
	show(input: DesktopNotificationInput): Promise<boolean>;
	close(id: string): Promise<void>;
	onClick(listener: (id: string, target?: DesktopNotificationTarget) => void): () => void;
}

/**
 * Desktop floating windows (D59). The host opens a blank portal target, never another app client.
 * Positions are CSS pixels relative to the named monitor's usable area, not physical screen pixels.
 */
export interface DesktopOverlayBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}
export interface DesktopWorkArea {
	monitor: string;
	width: number;
	height: number;
	cursorX: number;
	cursorY: number;
}
export interface DesktopOverlayWindow {
	popup: Window;
	/** Single monitor only. Show without focus, with all mouse events passed through. */
	showAnnotations?(aspect: number): Promise<void>;
	setBounds(monitor: string, bounds: DesktopOverlayBounds): Promise<void>;
	/** Pass through blank space until the cursor leaves or enters a marked region. */
	passThrough(hits: DesktopOverlayBounds[]): Promise<void>;
	close(): Promise<void>;
}
export interface DesktopOverlaysBridge {
	open(): DesktopOverlayWindow | undefined;
	workArea(monitor?: string, followCursor?: boolean): Promise<DesktopWorkArea>;
	/** Restore and focus the main window. */
	showMain(): void;
	/**
	 * Tray entry "Show floating UI": the renderer reports whether any overlay is registered (the item is
	 * hidden otherwise) and whether they are shown (the item's check mark). Optional for older shells.
	 */
	setTrayState?(state: { available: boolean; shown: boolean }): void;
	/** The user picked the tray entry: the renderer flips "shown" and reports back with setTrayState. */
	onTrayToggle?(listener: () => void): () => void;
}

export interface ArgonDesktopBridge {
	/** A Desktop can also run against a remote or independently started gateway. */
	readonly edition?: "desktop" | "client";
	/** True only when the local gateway was started and is owned by this shell. */
	readonly managed?: boolean;
	/** macOS local host. Approval alone never injects input. */
	skydivePointer?: {
		approve(request: { action: "move" | "click"; x: number; y: number; aspect: number }): Promise<string>;
		commit(token: string): Promise<void>;
		cancel(): Promise<void>;
	};
	/** D59. macOS / Windows only. */
	overlays?: DesktopOverlaysBridge;
	notifications?: DesktopNotificationsBridge;
	setTheme(theme: unknown): void;
	setGatewayMode?(mode: "local" | "remote"): void;
	/** The active URL and credential still match the local gateway from startup. */
	isLocalGateway?(): boolean;
	/** Open the host OS folder picker (only meaningful when the active connection is "local"). */
	pickDirectory?(defaultPath?: string): Promise<string | null>;
	/** Open a local file with the OS default app; programs and scripts are revealed instead of run. Local environment only. */
	openPath?(path: string): Promise<void>;
	/** Show a local file in the OS file manager. Local environment only. */
	showItemInFolder?(path: string): Promise<void>;
	/** Move a local file or directory to the OS trash. Local environment only. */
	trashItem?(path: string): Promise<void>;
	/** Present when the Web toolbar owns window controls. */
	window?: DesktopWindowBridge;
	/** Native consent before opening a microphone stream on WebKitGTK. */
	requestMicrophone?(): Promise<void>;
	/** Open a web link in the system browser. */
	openExternal?(url: string): Promise<void>;
	/** Prompt for a local destination. Resolves false on cancellation, true after writing. */
	saveFile?(filename: string, data: string): Promise<boolean>;
}

declare global {
	interface Window {
		argonDesktop?: ArgonDesktopBridge;
	}
}
