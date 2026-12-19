/**
 * The desktop shell's preload bridge (`window.argonDesktop`), shared by packages/desktop (implements
 * it) and packages/web (uses it when present). Not part of the Argon protocol. Notification
 * destinations are opaque routing hints, not authorization to open a path. Plain
 * JSON values and callbacks only; no shell commands, paths for IO, or tokens cross it.
 */

/** "dev-socket" exists only when main was started with ARGON_DEV_REMOTE_SOCKET. */
export type DesktopConnectionKind = "local" | "dev-socket" | "ssh" | "wsl";

/** Where an SSH alias actually points, as `ssh -G <alias>` resolved it when the connection was added or last confirmed. */
export interface WslTarget {
	distro: string;
	user: string;
}
export interface DesktopWslDistribution {
	name: string;
	version: number;
}

export interface SshTarget {
	hostname: string;
	user: string;
	port: number;
}

export interface DesktopConnection {
	/** "local" for this machine's built-in backend. */
	id: string;
	kind: DesktopConnectionKind;
	label: string;
	/** Secondary line, e.g. `user@host:port` or a socket path; display only. */
	detail?: string;
	/**
	 * Local only. "embedded": the desktop started its own backend (it holds the ARGON_HOME owner lock).
	 * "service": a resident service already owned this machine's ARGON_HOME, so the desktop attached to
	 * it over its socket instead (docs/remote.md 已定方案 9). Absent from older desktops: embedded.
	 */
	localMode?: "embedded" | "service";
	/** WSL only. */
	wsl?: WslTarget;
	/** SSH only. */
	alias?: string;
	target?: SshTarget;
}

/** A Host entry from the user's SSH config (literal names only; patterns and Match blocks are skipped). */
export interface DesktopSshHost {
	alias: string;
	/** HostName / User / Port as written in the config, when given; display only (no `ssh -G` is run to list). */
	hostname?: string;
	user?: string;
	port?: number;
	/** An existing connection already uses this alias. */
	added: boolean;
}

export interface CreateSshHostInput {
	/** User-entered shorthand (`[user@]host[:port]`) or `ssh [-p ...] [user@]host` command. */
	spec: string;
	/** Optional explicit alias; derived from host/port when omitted. */
	alias?: string;
	/** Replace an existing Host block with the same alias when its target differs. */
	overwriteExisting?: boolean;
}

export interface ParsedSshHostPreview {
	alias: string;
	defaultAlias: string;
	hostname: string;
	user?: string;
	port?: number;
	identityFile?: string;
	proxyJump?: string;
	/** Whether `~/.ssh/config` already defines `alias`. */
	conflict?: "same_target" | "different_target";
	/** Suggested free alias when `conflict === "different_target"`. */
	suggestedAlias?: string;
	/** True when an Argon connection already exists for `alias`. */
	alreadyAdded?: boolean;
}

export type DesktopSshPrompt =
	| {
			id: string;
			connectionId: string;
			kind: "host_key";
			alias: string;
			target?: string;
			prompt: string;
			fingerprint?: string;
			keyType?: string;
	  }
	| {
			id: string;
			connectionId: string;
			kind: "password" | "passphrase" | "otp";
			alias: string;
			target?: string;
			prompt: string;
			/** Available when `kind === "password"`. */
			canInstallKey?: boolean;
			/** True when OS secure storage (`safeStorage`) is available and `kind === "password"`. */
			canSavePassword?: boolean;
	  };

export type DesktopSshPromptReply =
	| { accept: false }
	| {
			accept: true;
			/** Omitted for `host_key` confirmation; secret input for password / passphrase / otp. */
			secret?: string;
			persistence?: "install_key" | "save_password" | "none";
	  };

/**
 * Why main could not (re)establish the remote link. `code` is stable for the UI; `message` is a short
 * human-readable detail (never raw ssh output beyond the one relevant sanitized summary).
 * - auth: key or password rejected
 * - auth_canceled: the user canceled an interactive SSH prompt (host key / password)
 * - host_key: unknown host key could not be verified
 * - host_key_changed: remote host identification has changed (possible MITM; never auto-accepted)
 * - network: SSH could not reach the host (DNS, refused, timeout, VM stopped, proxy error)
 * - runtime_missing: SSH succeeded, no Argon runtime on the remote (`.argon/current/bin/argon` not found)
 * - unsupported: remote platform or protocol out of range
 * - unreachable: the remote service holds its lock but does not answer (docs/remote.md 3.2 exit code 3)
 * - start_timeout: SSH succeeded, remote Argon service startup timed out (exit code 6)
 * - service_failed: SSH succeeded, remote Argon command exited with an internal error
 * - stop_unconfirmed: a requested stop/restart did not confirm process exit within timeout
 * - restarting / stopping: an explicit service restart or stop is currently in progress
 * - identity_changed: the alias now resolves to another target, or the backend reports another environment id
 * - remote_ended / link_timeout / other
 */
export type DesktopLinkFailure =
	| "incompatible"
	| "wsl_missing"
	| "wsl_keepalive"
	| "auth"
	| "auth_canceled"
	| "host_key"
	| "host_key_changed"
	| "network"
	| "runtime_missing"
	| "unsupported"
	| "unreachable"
	| "start_timeout"
	| "service_failed"
	| "stop_unconfirmed"
	| "restarting"
	| "stopping"
	| "identity_changed"
	| "remote_ended"
	| "link_timeout"
	| "other";

export type DesktopRemoteIssue =
	| "ssh"
	| "not_installed"
	| "incompatible"
	| "stuck"
	| "broken"
	| "unsupported"
	| "update_available"
	| "restart_required";
export type DesktopRemedy =
	"retry" | "install" | "update_restart" | "restart" | "force_restart" | "repair" | "update_app";
export type DesktopFixStep =
	"probing" | "downloading" | "uploading" | "installing" | "stopping" | "force_stopping" | "starting" | "connecting";
export interface DesktopFixConsent {
	download?: boolean;
	interrupt?: boolean;
	force?: boolean;
}
export interface DesktopRemoteStatus {
	connectionId: string;
	issue?: DesktopRemoteIssue;
	blocking: boolean;
	remedy?: DesktopRemedy;
	download?: { version: string; size: number };
	interrupts: boolean;
	failure?: DesktopLinkFailure;
	upgrade?: "remote" | "desktop";
	versions: { desktop?: string; running?: string; installed?: string };
	detail?: string;
	progress?: { remedy: DesktopRemedy; step: DesktopFixStep; done?: number; total?: number };
	failed?: { step: DesktopFixStep; message: string };
}

export type DesktopConnectingStep = "connecting_host" | "starting" | "bridging" | "restarting" | "stopping";

/** State of main's link to a remote backend (ssh start, the bridge process and the WebSocket over it). */
export type DesktopLinkState =
	| {
			connectionId: string;
			state: "connecting";
			step?: DesktopConnectingStep;
			/** Preserved while retrying after a drop so the UI shows a stable reason instead of flickering banners. */
			lastFailure?: { reason: string; failure?: DesktopLinkFailure };
	  }
	| { connectionId: string; state: "connected"; persistent?: boolean; warning?: string }
	| { connectionId: string; state: "lost"; reason: string; failure?: DesktopLinkFailure };

/** Shown when a connection's target or environment changed since the user last confirmed it. */
export interface DesktopIdentityChange {
	connectionId: string;
	expected: { target?: SshTarget; environmentId?: string };
	actual: { target?: SshTarget; environmentId?: string };
}

/** Progress of installing or updating the Argon runtime on a remote (docs/remote.md 16). */
export interface DesktopInstallState {
	connectionId: string;
	phase: "probing" | "downloading" | "uploading" | "installing" | "restarting" | "stopping" | "done" | "failed";
	/** Bytes done / total, for downloading and uploading. */
	done?: number;
	total?: number;
	/** failed: a short reason; probing → unsupported: why the host cannot run Argon. */
	message?: string;
}

export type DesktopRuntimeStatus = "unknown" | "dev" | "up_to_date" | "update_available" | "restart_required" | "ahead";

/** What is installed on the active remote and what this desktop could install there. */
export interface DesktopRuntimeInfo {
	/** The runtime this desktop ships (its own version); absent when no package is available (e.g. dev without ARGON_RUNTIME_DIST). */
	available?: { version: string; size: number };
	/** Version the running remote service reports ("dev" for source deployments); absent before the first connect. */
	remoteVersion?: string;
	/** Version linked at `.argon/current` on the remote disk, when known (differs from `remoteVersion` until restart). */
	installedVersion?: string;
	/** Authoritative lifecycle state derived from `available`, `remoteVersion`, and `installedVersion`. */
	status?: DesktopRuntimeStatus;
	/** True when `available` is newer than the running service and an update makes sense. */
	updateAvailable: boolean;
	/** True when fetching the runtime release manifest failed and can be retried. */
	manifestError?: boolean;
	install?: DesktopInstallState;
}

export interface DesktopConnections {
	activeId: string;
	remote?: DesktopRemoteStatus;
	connections: DesktopConnection[];
	/** Last link state of the active connection, when it is remote and has reported one. */
	link?: DesktopLinkState;
	/** Pending identity change of the active connection; the link stays down until confirmed. */
	identityChange?: DesktopIdentityChange;
	/** Remote runtime status of the active SSH or WSL connection. */
	runtime?: DesktopRuntimeInfo;
	/** Pending interactive SSH prompt (host key / password / passphrase / OTP), if any. */
	sshPrompt?: DesktopSshPrompt;
}

export interface DesktopConnectionsBridge {
	/**
	 * Run `remedy` for the active remote (docs/remote-lifecycle.md): probe, download (needs consent.download
	 * unless cached), upload, install, stop (needs consent.interrupt), force-stop (needs consent.force), start,
	 * reload. Progress and failure arrive through onRemoteStatus. Rejects before starting when consent is missing.
	 */
	fix?(id: string, remedy: DesktopRemedy, consent: DesktopFixConsent): Promise<void>;
	/** What main diagnosed for the active SSH / WSL connection; pushed on every change. */
	onRemoteStatus?(listener: (status: DesktopRemoteStatus) => void): () => void;
	/** The last 200 lines of the active remote's backend log (read-only). */
	remoteLog?(id: string): Promise<string>;
	list(): Promise<DesktopConnections>;
	/**
	 * Remember `id` as the active environment and reload the window onto it (the page and all its
	 * state are discarded). Rejects for an unknown id; resolves without reloading when already active.
	 */
	switchTo(id: string): Promise<void>;
	/** Explicitly retry the active connection (clears paused states like `stop_unconfirmed` / `auth_canceled` and reloads). */
	retry?(id: string): Promise<void>;
	/** Link changes of the active connection. Returns an unsubscribe function. */
	onLinkState(listener: (state: DesktopLinkState) => void): () => void;
	/** WSL discovery and connection management, available on Windows. */
	wslDistributions?(): Promise<DesktopWslDistribution[]>;
	wslUsers?(distro: string): Promise<{ users: string[]; defaultUser: string }>;
	addWsl?(target: WslTarget): Promise<DesktopConnection>;
	/** Stop the active service and return to local, without automatically starting it again. */
	stopRuntime?(id: string): Promise<void>;
	/** Host aliases from the user's SSH config. Absent on platforms without SSH support (Windows in 3.2). */
	sshHosts?(): Promise<DesktopSshHost[]>;
	/**
	 * Add an SSH connection for `alias`: main resolves it with `ssh -G` (no network) and stores the
	 * target. Does not connect or switch. Rejects for unknown aliases or an alias already added.
	 */
	addSsh?(alias: string): Promise<DesktopConnection>;
	/** Parse and validate an SSH target/command string without touching disk or network. */
	previewSshCommand?(spec: string, alias?: string): Promise<ParsedSshHostPreview>;
	/** Write a new (or updated) Host block to SSH config, verify with `ssh -G`, and register the connection. */
	createSshHost?(input: CreateSshHostInput): Promise<DesktopConnection>;
	/** Answer or cancel a pending interactive SSH authentication / host-key prompt. */
	respondSshPrompt?(id: string, reply: DesktopSshPromptReply): Promise<void>;
	/** Subscribe to interactive SSH prompt changes. */
	onSshPrompt?(listener: (prompt: DesktopSshPrompt | undefined) => void): () => void;
	/** Forget a non-local connection (never touches remote files or sessions). Rejects for the active one. */
	remove?(id: string): Promise<void>;
	/** Accept the new target / environment of the active connection and reconnect (window reloads). */
	confirmIdentity?(id: string): Promise<void>;
	/** Re-fetch the runtime release manifest and refresh runtime status. */
	refreshRuntime?(): Promise<void>;
	onInstallState?(listener: (state: DesktopInstallState) => void): () => void;
}

/** Release download source for desktop app updates and Linux remote runtimes. */
export type DesktopReleaseSource = "github" | "cnb";

export interface DesktopUpdateAsset {
	name: string;
	size: number;
}

export interface DesktopUpdateState {
	currentVersion: string;
	autoCheck: boolean;
	source: DesktopReleaseSource;
	status: "idle" | "checking" | "up-to-date" | "available" | "downloading" | "downloaded" | "failed";
	/** "auto" when seamless in-app update (electron-updater) is active; "manual" when downloading the installer file. */
	mode?: "auto" | "manual";
	/** True on macOS when running from a read-only location (e.g. DMG or App Translocation), preventing in-place update. */
	readOnlyLocation?: boolean;
	latestVersion?: string;
	releaseNotes?: string;
	releaseUrl?: string;
	asset?: DesktopUpdateAsset;
	done?: number;
	total?: number;
	downloadedPath?: string;
	checkedAt?: number;
	message?: string;
}

export interface DesktopUpdatesBridge {
	get(): Promise<DesktopUpdateState>;
	setPreferences(patch: { autoCheck?: boolean; source?: DesktopReleaseSource }): Promise<DesktopUpdateState>;
	check(): Promise<DesktopUpdateState>;
	download(): Promise<DesktopUpdateState>;
	/** Install a downloaded auto-update and restart the application (available when `mode === "auto"`). */
	installAndRestart?(): Promise<void>;
	openInstaller(): Promise<void>;
	revealInstaller(): Promise<void>;
	onState(listener: (state: DesktopUpdateState) => void): () => void;
}

/** Linux window chrome and background behaviour (decisions D40). */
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
	setPreferences(patch: { systemTitleBar?: boolean; keepInBackground?: boolean | null }): Promise<DesktopWindowState>;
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
 * Desktop floating windows (decisions D59). The renderer opens each one itself with
 * `window.open("about:blank", "argon-overlay:<id>")` and renders into it with a React portal; main only
 * accepts such windows from the main window, fixes their native options and positions them. Coordinates
 * are screen DIPs. Every method takes the overlay id from the frame name and rejects unknown ids.
 */
export interface DesktopOverlayBounds {
	x: number;
	y: number;
	width: number;
	height: number;
}
export interface DesktopOverlayCapabilities {
	/** Per-pixel transparency; false: the renderer paints its own opaque, rounded background. */
	transparent: boolean;
	/** setIgnoreMouseEvents with forwarding (macOS / Windows). */
	clickThrough: boolean;
	/** Overlay windows open at once; window.open beyond it is denied. */
	maxOpen: number;
	/** Largest width / height main accepts. */
	maxSize: { width: number; height: number };
}
export interface DesktopOverlaysBridge {
	capabilities(): Promise<DesktopOverlayCapabilities>;
	/**
	 * Size the freshly opened window, restore its saved position (or put it at the bottom right of the
	 * primary work area), keep it inside a work area and show it without taking focus.
	 */
	place(id: string, size: { width: number; height: number }): Promise<DesktopOverlayBounds>;
	/** Resize keeping the bottom centre in place, then clamp to the work area. */
	resize(id: string, size: { width: number; height: number }): Promise<DesktopOverlayBounds>;
	/** During a drag: move the top-left corner (clamped to the work area under it). Not saved. */
	moveTo(id: string, point: { x: number; y: number }): void;
	/**
	 * End of a drag: snap to a work-area edge within a few pixels, then save the position for the next
	 * place().
	 */
	commit(id: string): void;
	/** A native overlay finished closing; enabled overlays waiting for capacity can retry. */
	onVacancy?(listener: () => void): () => void;
	/** Let clicks pass through transparent areas; mouse moves are still forwarded. No-op without clickThrough. */
	setIgnoreMouse(id: string, ignore: boolean): void;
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
	/** D59. macOS / Windows only (Linux with ARGON_EXPERIMENTAL_DESKTOP_OVERLAYS=1, for development). */
	overlays?: DesktopOverlaysBridge;
	notifications?: DesktopNotificationsBridge;
	setTheme(theme: unknown): void;
	/** Open the host OS folder picker (only meaningful when the active connection is "local"). */
	pickDirectory?(defaultPath?: string): Promise<string | null>;
	/** Open a local file with the OS default app; programs and scripts are revealed instead of run. Local environment only. */
	openPath?(path: string): Promise<void>;
	/** Show a local file in the OS file manager. Local environment only. */
	showItemInFolder?(path: string): Promise<void>;
	/** Move a local file or directory to the OS trash. Local environment only. */
	trashItem?(path: string): Promise<void>;
	/** Absent in builds without connection management. */
	connections?: DesktopConnectionsBridge;
	/** Absent in plain browser builds. */
	updates?: DesktopUpdatesBridge;
	/** Linux only. */
	window?: DesktopWindowBridge;
	/** Native consent before opening a microphone stream on WebKitGTK. */
	requestMicrophone?(): Promise<void>;
	/** Open a web link in the system browser. */
	openExternal?(url: string): Promise<void>;
	/** Prompt for a local destination. Resolves false on cancellation, true after writing. */
	saveFile?(filename: string, data: string): Promise<boolean>;
	/** Window buttons for shells that draw their own Windows title bar. */
	caption?: Pick<DesktopWindowBridge, "minimize" | "toggleMaximize" | "close"> & {
		isMaximized(): Promise<boolean>;
		showMenu(): void;
	};
}
