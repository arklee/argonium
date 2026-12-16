import { createContext, useContext } from "react";

/** Id of the session whose transcript is being rendered (tool renderers read live session data by it). */
export const TranscriptSessionContext = createContext<string | undefined>(undefined);

export function useTranscriptSessionId(): string | undefined {
	return useContext(TranscriptSessionContext);
}
