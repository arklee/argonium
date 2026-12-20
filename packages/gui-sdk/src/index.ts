/** Public GUI contracts (D57). External clients get all runtime values from activate(host). */
import type * as React from "react";
import type { ConversationProps } from "./conversation.ts";
import type {
	ComposerMenuEntry,
	ComposerPillEntry,
	GuiComposer,
	GuiDialogs,
	GuiFiles,
	GuiIcons,
	GuiStyles,
	GuiUi,
	IconName,
} from "./primitives.ts";
import type { Renderers } from "./renderers.ts";
import type { Subagents } from "./subagents.ts";

export type * from "./conversation.ts";
export type * from "./primitives.ts";
export type * from "./renderers.ts";
export type * from "./subagents.ts";

export type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };
export type Dispose = () => void;
export type Text = (key: string, values?: Record<string, string | number>) => string;
export type Label = string | ((t: Text) => string);
export type GuiErrorCode =
	"invalid" | "conflict" | "unavailable" | "forbidden" | "offline" | "syncing" | "stale" | "unknown_outcome" | "failed";

export interface ExtensionPort {
	useState(): unknown;
	useEvent(name: string | undefined, listener: (data: unknown, name: string) => void): void;
	call(method: string, params?: Json): Promise<unknown>;
}
interface BoundScope {
	readonly key: string;
	readonly signal: AbortSignal;
	readonly extension?: ExtensionPort;
}
export interface SessionRef {
	readonly id: string;
	readonly cwd: string;
	readonly readOnly: boolean;
}
export interface SessionScope extends BoundScope {
	readonly kind: "session";
	readonly owner: SessionRef;
	readonly display: SessionRef;
	useOwnerStatus(): "idle" | "running";
}
export interface GlobalScope extends BoundScope {
	readonly kind: "global";
}
export type Scope = SessionScope | GlobalScope;
export type SlotProps<S extends Scope> = { readonly scope: S };
type Item<S extends Scope> = { id: string; order?: number; component: React.ComponentType<SlotProps<S>> };
export interface SlotMap {
	"composer.action": Item<SessionScope>;
	"composer.pill": ComposerPillEntry;
	/** A row of the composer's "+" menu, under the host's own rows. */
	"composer.menu": ComposerMenuEntry;
	"composer.status": Item<SessionScope>;
	"transcript.progress": Item<SessionScope>;
	"sidePanel.tab": Item<SessionScope> & { title: Label; icon?: IconName };
	"settings.section": { title: Label; description?: Label; icon?: IconName } & (
		| ({ scope: "global" } & Item<GlobalScope>)
		| ({ scope: "session" } & Item<SessionScope>)
	);
	/** D59. A floating overlay inside the main window (Web and desktop). */
	"overlay.window": FloatingEntry;
	/**
	 * D59. A look for pets (the built-in one lists them next to imported skins). Data only, no component.
	 * At most 16 MB of images per skin, 512 frames per state.
	 */
	"pet.skin": {
		id: string;
		order?: number;
		title: Label;
		/** Display box at 100 %, CSS px, 16–512. Default 128 × 128. */
		size?: { width: number; height: number };
		states: Partial<Record<PetSkinState, PetSkinAnimation>> & { idle: PetSkinAnimation };
	};
	/** A native floating window. Registration requires `gui.desktopWindows`. */
	"overlay.desktop": FloatingEntry & {
		/** Keep rendering inside the main window if the native popup fails. Default false. */
		windowFallback?: boolean;
		/** Let clicks pass through areas outside `data-overlay-hit` / `data-overlay-drag` elements. Default true. */
		clickThrough?: boolean;
	};
}
/** A floating overlay (D59). The host owns placement, dragging and the user's hide switch. */
export interface FloatingEntry {
	id: string;
	order?: number;
	title: Label;
	icon?: IconName;
	/** Initial size in CSS pixels; the host caps it, and `useOverlay().resize` changes it later. */
	size: { width: number; height: number };
	/** Called as a hook by the host; return false to keep the overlay closed (e.g. a plugin's own on/off switch). */
	useEnabled?(): boolean;
	component: React.ComponentType<SlotProps<GlobalScope>>;
}
/** Available only inside a floating overlay's component. */
export interface OverlayApi {
	/** "window": inside the main window; "desktop": a native floating window (D59). */
	readonly kind: "window" | "desktop";
	/** The window and document the overlay renders into; use them instead of the globals. */
	readonly window: Window;
	readonly document: Document;
	/** True only after the pointer crosses the host's drag threshold. */
	readonly dragging?: boolean;
	/** Optional fixed drag handle: let the rest of the frame grow around it, including at edges. */
	resize(size: { width: number; height: number }, handle?: { width: number; height: number }): void;
	/** Handle centre within the frame, panel direction and available vertical space in CSS pixels. */
	readonly placement?: {
		center: number;
		below: boolean;
		space: number;
		dock?: "left" | "right";
	};
	/** Open a session of the current environment in the main window. Ignores unknown ids. */
	openSession(sessionId: string): void;
	/** Desktop only: restore and focus the main window. */
	showMain?(): void;
}
/** Read-only activity of the current environment's sessions that need the user's eye (D59). */
export interface ActivitySession {
	readonly id: string;
	readonly title: string;
	/** awaiting: waiting for the user; completed / error: finished and not yet viewed. */
	readonly status: "awaiting" | "running" | "completed" | "error";
	readonly cwd: string;
}
/** D59. States a pet skin can draw; only `idle` is required, the rest fall back to it. */
export type PetSkinState = "idle" | "sleep" | "working" | "attention" | "done" | "error" | "drag" | "poke";
/** One frame of a sprite sheet, in sheet pixels; `duration` in ms. */
export interface PetSkinFrame {
	x: number;
	y: number;
	w: number;
	h: number;
	duration: number;
}
/**
 * An image as a `data:image/png|gif|webp|svg+xml` URL (no remote URLs), or a sprite sheet with its frames.
 * SVG is shown through <img>, so it cannot run script.
 */
export type PetSkinAnimation =
	string | { sheet: string; frames: readonly PetSkinFrame[]; direction?: "forward" | "reverse" | "pingpong" };
/** A skin as the host passes it on: validated, title resolved, images as data URLs. */
export interface PetSkinInfo {
	readonly id: string;
	readonly title: string;
	readonly size: { readonly width: number; readonly height: number };
	readonly states: Readonly<
		Partial<
			Record<
				PetSkinState,
				| { kind: "image"; url: string }
				| { kind: "sheet"; url: string; frames: readonly PetSkinFrame[]; direction: "forward" | "reverse" | "pingpong" }
			>
		>
	>;
}

/** A reminder routed to an overlay instead of (or besides) a system notification (D59). */
export interface Reminder {
	/** Same key as the system notification it stands for; close(key) withdraws it. */
	readonly key: string;
	readonly sessionId?: string;
	readonly kind: "completed" | "input" | "error" | "extension";
	/** Already reduced to the user's content-preview level. */
	readonly title: string;
	readonly body?: string;
	/** For extension reminders: the extension's namespace. */
	readonly source?: string;
}
export interface ReminderHandlers {
	show(reminder: Reminder): void;
	close(key: string): void;
}
export interface GuiReminders {
	/**
	 * Hook, only inside an overlay component: offer this overlay as a reminder channel while mounted. The
	 * user picks at most one channel in the notification settings; only that one receives reminders.
	 */
	useChannel(handlers: ReminderHandlers): void;
}
/** Host-rendered approval for a session's pending tool or network request (D59). */
export interface ApprovalCardProps {
	sessionId: string;
	/** Called once nothing answerable is left (answered here or elsewhere). */
	onDone?(): void;
}

export interface GuiActivity {
	/** Sessions that are awaiting input, running or finished unseen, most urgent first. */
	useSessions(): readonly ActivitySession[];
}

export interface Gui {
	/** D59. Present on hosts that support floating overlays. */
	readonly activity?: GuiActivity;
	/**
	 * Bring the main window forward and open Settings at one of this plugin's own "settings.section" items
	 * (by its id); any other id opens the general page.
	 */
	openSettings?(sectionId?: string): void;
	/** D59. Skins registered with "pet.skin" by any plugin, for a pet to offer. */
	readonly petSkins?: { useSkins(): readonly PetSkinInfo[] };
	/** D59. Offer an overlay as the reminder channel. */
	readonly reminders?: GuiReminders;
	/**
	 * D59. Answers ordinary tool approvals and network access in place; anything riskier or of another kind
	 * shows a button that opens the session. Plugins place it but never answer for the user.
	 */
	readonly ApprovalCard?: React.FunctionComponent<ApprovalCardProps>;
	/** D59. Present where "overlay.desktop" is available. */
	readonly desktopWindows?: { readonly maxOpen: number };
	/** D59. Call only inside an overlay's component. */
	readonly useOverlay?: () => OverlayApi;
	/** UI5. Only used in sessions without the built-in subagent tools. */
	readonly subagents?: Subagents;
	/** Available since UI4. Feature-test independently on older hosts. */
	readonly Conversation?: React.FunctionComponent<ConversationProps>;
	readonly renderers?: Renderers;
	readonly icons?: GuiIcons;
	readonly styles?: GuiStyles;
	readonly dialogs?: GuiDialogs;
	readonly composer?: GuiComposer;
	readonly files?: GuiFiles;
	readonly signal: AbortSignal;
	add<K extends keyof SlotMap>(slot: K, item: SlotMap[K]): Dispose;
	onDispose(cleanup: Dispose): Dispose;
	useT(): Text;
}

/** Shared surface. The v1 host keeps its existing helpers alongside this API. */
export interface GuiHost {
	readonly React: typeof React;
	readonly gui: Gui;
	readonly ui: GuiUi;
	notify(level: "info" | "success" | "warning" | "error", message: string): void;
}
