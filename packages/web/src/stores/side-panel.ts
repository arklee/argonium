import type { Interaction } from "@argonium/shared";
import { create } from "zustand";
import {
	currentPage,
	type MainHistory,
	type MainPage,
	popPage,
	pushPage,
	withoutSession,
} from "@/gui/runtime/navigation";
import type { TurnChange } from "@/lib/transcript/build";
import { useSlots } from "@/slots/registry";
import type { TerminalLaunch } from "@/stores/terminal-workspace";
import { useFileWorkspace } from "./file-workspace";

let reviewId = 0;

export interface ReviewFocus {
	id: string;
	step?: number;
	index: number;
}

/** A slot is a factory. Several independently selected tabs can use the same factory. */
export interface WorkspaceTab {
	key: string;
	slot: string;
	fileKey?: string;
	job?: { sessionId: string; id: string; title: string };
	terminal?: TerminalLaunch;
	/** One tab per session, shared by turn diffs and the Git view until closed. */
	review?: { id: number };
	plan?: { sessionId: string; interaction: Extract<Interaction, { kind: "plan_approval" }> };
	changes?: { files: readonly TurnChange[]; path?: string; cwd: string; focus?: ReviewFocus };
}

export type SidePanelTabId = "files" | "git" | "terminal" | "execution" | "context" | (string & {});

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
			open: false,
			tab: "files",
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
				width: state.width,
			}),
		);
		localStorage.removeItem(legacyWidthKey);
	} catch {
		// Kept for this page only.
	}
}

/** Only width is a browser preference. The workspace adapter swaps the rest on session switches. */
export const emptyPanel = {
	open: false,
	tab: "files" as SidePanelTabId,
	tabs: [] as WorkspaceTab[],
	selected: undefined as string | undefined,
	detached: [] as WorkspaceTab[],
	mainViews: [] as MainHistory,
};

interface SidePanelState extends Stored {
	tabs: WorkspaceTab[];
	selected?: string;
	detached: WorkspaceTab[];
	selectTab(page: WorkspaceTab): void;
	closeTab(key: string, terminate?: boolean): void;
	moveTab(key: string, before: string): void;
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
		...emptyPanel,
		bindHost(next) {
			host = next;
			return () => {
				if (host === next) host = undefined;
			};
		},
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
			set({ mainViews });
			if (show) {
				const key = page.tab === "files" ? useFileWorkspace.getState().byCwd[session.cwd]?.active : undefined;
				const dock = get().tabs.find((tab) => tab.slot === page.tab && tab.fileKey === key && !tab.changes);
				if (dock) get().selectTab(dock);
				else get().show(page.tab);
			}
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
		show(tab) {
			if (tab === "terminal") return update({ open: true });
			get().selectTab({ key: tab, slot: tab });
		},
		selectTab(page) {
			const { tabs, detached } = get();
			const reviewing = !!page.changes || page.slot === "git";
			const index = tabs.findIndex((entry) =>
				reviewing ? !!entry.review : page.plan ? !!entry.plan : entry.key === page.key,
			);
			const previous = tabs[index];
			let next = previous ?? page;
			if (page.plan) next = page;
			if (reviewing && page !== previous && (page.changes || previous?.key !== page.key)) {
				next = { ...page, review: previous?.review ?? { id: ++reviewId } };
			}
			set({
				open: true,
				tab: page.slot,
				selected: page.key,
				tabs: !previous
					? [...tabs, next]
					: next === previous
						? tabs
						: tabs.map((entry, i) => (i === index ? next : entry)),
				detached: detached.filter((entry) => entry.key !== page.key),
			});
		},
		closeTab(key, terminate) {
			const { tabs, selected, detached } = get();
			const index = tabs.findIndex((entry) => entry.key === key);
			const page = tabs[index];
			if (!page) return;
			const terminal = page.terminal?.getState();
			if (terminal?.missing) page.terminal?.forget();
			const remaining = tabs.filter((entry) => entry.key !== key);
			const next = remaining[index] ?? remaining[index - 1];
			set({
				tabs: remaining,
				...(terminal && !terminate && !terminal.error && !terminal.missing ? { detached: [...detached, page] } : {}),
				...(selected === key ? { selected: next?.key, tab: next?.slot ?? "files" } : {}),
			});
		},
		moveTab(key, before) {
			const tabs = [...get().tabs];
			const from = tabs.findIndex((entry) => entry.key === key);
			const to = tabs.findIndex((entry) => entry.key === before);
			if (from < 0 || to < 0 || from === to) return;
			tabs.splice(to, 0, ...tabs.splice(from, 1));
			set({ tabs });
		},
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
