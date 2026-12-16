import { create } from "zustand";
import {
	currentPage,
	type MainHistory,
	type MainPage,
	popPage,
	pushPage,
	withoutSession,
} from "@/gui/runtime/navigation";
import { useSlots } from "@/slots/registry";

/**
 * The right side panel (decisions D26). Whether it is open, the active tab and its width are global and
 * per browser, kept in localStorage like the sidebar. Tabs own their workspace state.
 */
/** Built-in tab ids; extensions add their own through the sidePanel.tab slot (decisions D28). */
export type SidePanelTabId = "files" | "git" | "terminal" | "tree" | (string & {});

export const SIDE_PANEL_MIN_WIDTH = 320;
/** Room the chat keeps beside the panel. */
export const SIDE_PANEL_CHAT_MIN_WIDTH = 360;

/** Read the mounted panel's context at action time, including after an async operation. */
interface PanelHost {
	activeSession(): { sessionId: string; cwd: string } | undefined;
	coversMain(): boolean;
}

const storageKey = "argon.sidePanel";
/** Width saved by the file panel before D26. */
const legacyWidthKey = "argon.filePanelWidth";

interface Stored {
	open: boolean;
	tab: SidePanelTabId;
	/** Set by dragging the panel's edge; unset is the CSS default. */
	width?: number;
}

function read(): Stored {
	try {
		const stored = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as Partial<Stored>;
		const width = typeof stored.width === "number" ? stored.width : Number(localStorage.getItem(legacyWidthKey));
		return {
			open: stored.open === true,
			// An unknown or unavailable tab falls back to the first shown one when rendered.
			tab: typeof stored.tab === "string" && stored.tab ? stored.tab : "files",
			width: width >= SIDE_PANEL_MIN_WIDTH ? width : undefined,
		};
	} catch {
		return { open: false, tab: "files" };
	}
}

function write(state: Stored): void {
	try {
		localStorage.setItem(
			storageKey,
			JSON.stringify({
				open: state.open,
				tab: state.tab,
				width: state.width,
			}),
		);
		localStorage.removeItem(legacyWidthKey);
	} catch {
		// Kept for this page only.
	}
}

interface SidePanelState extends Stored {
	bindHost(host: PanelHost): () => void;
	mainViews: MainHistory;
	expandTab(sessionId: string, tab: string): void;
	leaveMain(page: MainPage, restore?: boolean): boolean;
	returnToChat(sessionId: string, cwd: string): void;
	forgetViews(sessionId?: string): void;
	setOpen(open: boolean): void;
	toggle(): void;
	/** Open the panel on `tab`. */
	show(tab: SidePanelTabId): void;
	setWidth(width: number | undefined): void;
}

export const useSidePanel = create<SidePanelState>((set, get) => {
	let host: PanelHost | undefined;
	const update = (patch: Partial<Stored>) => {
		set(patch);
		write(get());
	};
	return {
		...read(),
		bindHost(next) {
			host = next;
			return () => {
				if (host === next) host = undefined;
			};
		},
		mainViews: [],
		expandTab(sessionId, tab) {
			const session = host?.activeSession();
			if (!host || session?.sessionId !== sessionId) return;
			const main = useSlots.getState().entries["sidePanel.tab"].find((entry) => entry.id === tab)?.main;
			if (!main || main.canExpand?.(session.cwd) === false) return;
			const overlay = get().open && host.coversMain();
			set((s) => ({
				mainViews:
					main.scope === "workspace"
						? pushPage(withoutSession(s.mainViews, sessionId), { cwd: session.cwd, tab, overlay })
						: pushPage(s.mainViews, { sessionId, tab, overlay }),
				...(overlay ? { open: false } : {}),
			}));
		},
		leaveMain(page, restore = false) {
			const session = host?.activeSession();
			if (!session || currentPage(get().mainViews, session.sessionId, session.cwd) !== page) return false;
			const mainViews = popPage(get().mainViews, page);
			// Workspace Back goes to chat even on narrow screens; only Dock reopens its panel.
			const show = restore || (page.sessionId !== undefined && page.overlay && !get().open);
			set({ mainViews, ...(show ? { open: true, tab: page.tab } : {}) });
			if (show) write(get());
			return true;
		},
		returnToChat(sessionId, cwd) {
			const session = host?.activeSession();
			if (!host || session?.sessionId !== sessionId || session.cwd !== cwd) return;
			const open = get().open && !host.coversMain();
			set((s) => ({
				mainViews: withoutSession(s.mainViews, sessionId, cwd),
				open,
			}));
		},
		forgetViews(sessionId) {
			if (!sessionId) set({ mainViews: [] });
			else if (currentPage(get().mainViews, sessionId))
				set((s) => ({ mainViews: withoutSession(s.mainViews, sessionId) }));
		},
		setOpen: (open) => update({ open }),
		toggle: () => update({ open: !get().open }),
		show: (tab) => update({ open: true, tab }),
		setWidth: (width) => update({ width }),
	};
});

// Removing or replacing a registration invalidates its history, even if it later returns with the same id.
useSlots.subscribe((state, prev) => {
	const tabs = state.entries["sidePanel.tab"];
	const old = prev.entries["sidePanel.tab"];
	const history = useSidePanel.getState().mainViews;
	if (tabs === old || !history.length) return;
	const removed = old.filter((tab) => tab.main && !tabs.includes(tab));
	if (removed.length)
		useSidePanel.setState({ mainViews: history.filter((page) => !removed.some((tab) => tab.id === page.tab)) });
});
