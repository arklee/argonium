import type { SessionState } from "@argonium/shared";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { RenderBoundary } from "@/components/RenderBoundary";
import { Button } from "@/components/ui/button";
import type { MainPaneProps, SlotEntry } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { currentPage, type MainPage, popPage } from "../runtime/navigation";

/** Use the existing, filtered tab definition. No independent registry or plugin-specific route. */
export function useMainPane(session: SessionState, tabs: readonly SlotEntry<"sidePanel.tab">[]) {
	const page = useSidePanel((s) => currentPage(s.mainViews, session.sessionId, session.cwd));
	const Main = tabs.find((tab) => tab.id === page?.tab)?.main?.component;
	const connected = useApp((s) => s.connection?.status === "connected");
	const focus = useRef<{ sessionId: string; tab: string }>(undefined);
	const leave = useCallback(
		(target: MainPage, restore: boolean) => {
			if (useApp.getState().activeSessionId !== session.sessionId) return;
			if (useSidePanel.getState().leaveMain(target, restore) && (restore || target.sessionId !== undefined))
				focus.current = { sessionId: session.sessionId, tab: target.tab };
		},
		[session.sessionId],
	);
	useEffect(() => {
		// Drop an ineligible page, but don't lose navigation during a transient disconnect.
		if (page && !Main && connected) useSidePanel.setState((s) => ({ mainViews: popPage(s.mainViews, page) }));
		const from = focus.current;
		focus.current = undefined;
		if (!from || page || from.sessionId !== session.sessionId) return;
		// The native composer autofocuses on mount. Restore the caller once that mount has finished.
		const frame = requestAnimationFrame(() => {
			const panel = useSidePanel.getState();
			if (panel.open && panel.tab === from.tab)
				document.querySelector<HTMLElement>("[role=tabpanel] [data-expand-main]")?.focus({ preventScroll: true });
		});
		return () => cancelAnimationFrame(frame);
	}, [page, session.sessionId, Main, connected]);
	return page && Main ? (
		<MainPane
			key={JSON.stringify([page.sessionId, page.cwd, page.tab])}
			page={page}
			session={session}
			component={Main}
			leave={leave}
		/>
	) : null;
}

function MainPane({
	page,
	session,
	component: Component,
	leave,
}: {
	page: MainPage;
	session: SessionState;
	component: React.ComponentType<MainPaneProps>;
	leave(page: MainPage, restore: boolean): void;
}) {
	const { t } = useTranslation();
	const root = useRef<HTMLDivElement>(null);
	const live = useApp((s) => s.sessionStates[session.sessionId]);
	const back = useCallback(() => {
		if (root.current) leave(page, false);
	}, [page, leave]);
	const restore = useCallback(() => {
		if (root.current) leave(page, true);
	}, [page, leave]);
	useLayoutEffect(() => {
		if (document.activeElement === document.body) root.current?.focus({ preventScroll: true });
	}, []);
	useEffect(() => {
		const keydown = (event: KeyboardEvent) => {
			if (event.defaultPrevented || event.isComposing || event.key !== "Escape") return;
			if (
				event.target instanceof HTMLElement &&
				(event.target.isContentEditable ||
					event.target.closest("input,textarea,select,aside,[role=dialog],[role=alertdialog],[role=menu]"))
			)
				return;
			if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="select-content"]'))
				return;
			event.preventDefault();
			back();
		};
		window.addEventListener("keydown", keydown);
		return () => window.removeEventListener("keydown", keydown);
	}, [back]);
	return (
		<div ref={root} tabIndex={-1} className="flex min-h-0 flex-1 flex-col outline-none">
			<RenderBoundary
				fallback={() => (
					<Button variant="ghost" onClick={back}>
						{t("common.back")}
					</Button>
				)}
				onError={() => console.warn("[GUI] main view failed", page.tab)}
			>
				<Component session={live ?? session} back={back} restore={restore} />
			</RenderBoundary>
		</div>
	);
}
