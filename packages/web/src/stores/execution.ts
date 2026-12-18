import { create } from "zustand";
import { useSidePanel } from "./side-panel";

interface Target {
	sessionId: string;
	callId: string;
	reveal: boolean;
}

/** One explicit chat click. Live events never open a tab or move the reader. */
export const useExecutionTarget = create<{ pending?: Target }>(() => ({}));

export function showExecution(sessionId: string, callId: string, reveal = false) {
	useExecutionTarget.setState({ pending: { sessionId, callId, reveal } });
	useSidePanel.getState().show("execution");
}
