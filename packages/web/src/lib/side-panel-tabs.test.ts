import { describe, expect, it } from "vitest";
import { computeSidePanelTabLayout } from "./side-panel-tabs";

const TAB_IDS = ["files", "git", "terminal", "subagents", "tree"];
const FULL_WIDTHS = [60, 48, 60, 72, 72]; // sum = 312, with 4*2 gaps = 320
const ICON_WIDTHS = [30, 30, 30, 30, 30]; // sum = 150, with 4*2 gaps = 158

describe("computeSidePanelTabLayout", () => {
	it("returns full mode when all labelled tabs fit", () => {
		const layout = computeSidePanelTabLayout({
			containerWidth: 320,
			tabIds: TAB_IDS,
			activeId: "files",
			fullWidths: FULL_WIDTHS,
			iconWidths: ICON_WIDTHS,
			moreButtonWidth: 28,
			gap: 2,
		});
		expect(layout).toEqual({
			mode: "full",
			visibleIds: TAB_IDS,
			overflowIds: [],
		});
	});

	it("switches to compact mode when only the active tab label fits", () => {
		// active = files (60) + 4 * 30 + 4 * 2 = 188
		const layout = computeSidePanelTabLayout({
			containerWidth: 200,
			tabIds: TAB_IDS,
			activeId: "files",
			fullWidths: FULL_WIDTHS,
			iconWidths: ICON_WIDTHS,
			moreButtonWidth: 28,
			gap: 2,
		});
		expect(layout).toEqual({
			mode: "compact",
			visibleIds: TAB_IDS,
			overflowIds: [],
		});
	});

	it("switches to icons mode when active tab label makes compact mode too wide", () => {
		// active = tree (72) + 4 * 30 + 4 * 2 = 200 > 190, while icons = 158 <= 190
		const layout = computeSidePanelTabLayout({
			containerWidth: 190,
			tabIds: TAB_IDS,
			activeId: "tree",
			fullWidths: FULL_WIDTHS,
			iconWidths: ICON_WIDTHS,
			moreButtonWidth: 28,
			gap: 2,
		});
		expect(layout).toEqual({
			mode: "icons",
			visibleIds: TAB_IDS,
			overflowIds: [],
		});
	});

	it("switches to overflow mode and pins the active tab if it would overflow", () => {
		// container = 140, more = 28, gap = 2 -> budget = 110
		// 3 icons = 30 + 2 + 30 + 2 + 30 = 94 <= 110; 4 icons = 126 > 110
		// activeId = "tree" (index 4) is not in [0, 1, 2], so index 2 is popped and index 4 is pinned.
		const layout = computeSidePanelTabLayout({
			containerWidth: 140,
			tabIds: TAB_IDS,
			activeId: "tree",
			fullWidths: FULL_WIDTHS,
			iconWidths: ICON_WIDTHS,
			moreButtonWidth: 28,
			gap: 2,
		});
		expect(layout).toEqual({
			mode: "overflow",
			visibleIds: ["files", "git", "tree"],
			overflowIds: ["terminal", "subagents"],
		});
	});

	it("keeps active tab in place when it already fits in overflow visibleIds", () => {
		const layout = computeSidePanelTabLayout({
			containerWidth: 140,
			tabIds: TAB_IDS,
			activeId: "git",
			fullWidths: FULL_WIDTHS,
			iconWidths: ICON_WIDTHS,
			moreButtonWidth: 28,
			gap: 2,
		});
		expect(layout).toEqual({
			mode: "overflow",
			visibleIds: ["files", "git", "terminal"],
			overflowIds: ["subagents", "tree"],
		});
	});

	it("handles empty tabs and unmeasured containerWidth safely", () => {
		expect(
			computeSidePanelTabLayout({
				containerWidth: 200,
				tabIds: [],
				activeId: "",
				fullWidths: [],
				iconWidths: [],
				moreButtonWidth: 28,
				gap: 2,
			}),
		).toEqual({ mode: "full", visibleIds: [], overflowIds: [] });

		expect(
			computeSidePanelTabLayout({
				containerWidth: 0,
				tabIds: TAB_IDS,
				activeId: "files",
				fullWidths: FULL_WIDTHS,
				iconWidths: ICON_WIDTHS,
				moreButtonWidth: 28,
				gap: 2,
			}),
		).toEqual({ mode: "full", visibleIds: TAB_IDS, overflowIds: [] });
	});
});
