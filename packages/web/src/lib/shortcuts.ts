import { useEffect, useState } from "react";
import { useApp } from "@/stores/app";
import { orderedProjects } from "@/stores/project-layout";
import { showQuickOpen } from "@/stores/quick-open";
import { openSettings } from "@/stores/settings";
import { useSidePanel } from "@/stores/side-panel";
import { useSidebar } from "@/stores/sidebar";

const platform =
	(navigator as Navigator & { userAgentData?: { platform: string } }).userAgentData?.platform ?? navigator.platform;
export const mac = /mac/i.test(platform);
export const shortcutLabels = {
	newSession: mac ? "⌘⇧O" : "Ctrl+Shift+O",
	switchSession: mac ? "⌘⌥↑ / ↓" : "Ctrl+Alt+↑ / ↓",
	focus: mac ? "⌘⇧L" : "Ctrl+Shift+L",
	settings: mac ? "⌘," : "Ctrl+,",
	toggleSidebar: mac ? "⌘B" : "Ctrl+B",
	toggleSidePanel: mac ? "⌘⌥B" : "Ctrl+Alt+B",
	steer: mac ? "⌥↵" : "Alt+Enter",
	quickOpen: mac ? "⌘P" : "Ctrl+P",
	attach: mac ? "⌘U" : "Ctrl+U",
};

export function hasShortcutOverlay() {
	return !!document.querySelector(
		'[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [data-slot="select-content"]',
	);
}

export function useGlobalShortcuts() {
	const [helpOpen, setHelpOpen] = useState(false);
	useEffect(() => {
		function onKey(event: KeyboardEvent) {
			if (event.defaultPrevented || event.isComposing || event.keyCode === 229) return;
			const mod = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
			const state = useApp.getState();
			const modal = hasShortcutOverlay();
			if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "p" && state.activeSessionId) {
				// Within a session this chord belongs to Quick Open even if unavailable or already open.
				event.preventDefault();
				if (!modal) showQuickOpen();
				return;
			}
			if (modal) return;
			const composer = document.querySelector<HTMLTextAreaElement>("#argon-composer");
			const target = document.activeElement;
			const editable =
				target instanceof HTMLElement && (target.matches("input,textarea,select") || target.isContentEditable);
			if (mod && !event.shiftKey && !event.altKey && event.key === "," && state.environment) {
				event.preventDefault();
				openSettings();
			} else if (mod && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "b") {
				event.preventDefault();
				useSidebar.getState().toggle();
			} else if (mod && event.altKey && !event.shiftKey && event.code === "KeyB" && state.activeSessionId) {
				// event.code: Option+B types "∫" on a Mac keyboard.
				event.preventDefault();
				useSidePanel.getState().toggle();
			} else if (mod && event.shiftKey && !event.altKey) {
				if (event.key.toLowerCase() === "o" && state.environment) {
					event.preventDefault();
					void state.newSession();
				} else if (event.key.toLowerCase() === "l" && composer) {
					event.preventDefault();
					composer.focus();
				}
			} else if (mod && event.altKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
				event.preventDefault();
				const sessions = orderedProjects(state, state.search).flatMap(({ group }) => group.sessions);
				const index = sessions.findIndex((s) => s.sessionId === state.activeSessionId);
				const next = sessions[index + (event.key === "ArrowUp" ? -1 : 1)];
				if (next && !state.openingSession) void state.openSession(next);
			} else if (!event.ctrlKey && !event.metaKey && !event.altKey) {
				if (
					event.key === "Escape" &&
					composer &&
					target === composer &&
					state.activeSessionId &&
					state.sessionStates[state.activeSessionId]?.status === "running"
				) {
					event.preventDefault();
					void state.abort();
				} else if (!editable && event.key === "?") {
					event.preventDefault();
					setHelpOpen(true);
				} else if ((!target || target === document.body) && [...event.key].length === 1 && event.key !== " ") {
					// Only when nothing is focused: a focused button or option must keep its own keys (Space, letters
					// for typeahead). Focus synchronously so the browser inserts the keystroke at the caret.
					composer?.focus();
				}
			}
		}
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);
	return { helpOpen, setHelpOpen };
}
