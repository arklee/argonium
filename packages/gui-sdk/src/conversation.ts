import type { Dispose, SessionScope } from "./index.ts";

/** External sources supply text only. Native attachments, navigation, edits and approvals require a host session. */
export interface ConversationMessage {
	readonly id: string;
	readonly role: "user" | "assistant" | "notice";
	readonly text: string;
	/** Unix milliseconds, stable across streamed updates of one message. */
	readonly timestamp: number;
	readonly streaming?: boolean;
}
export interface ConversationSnapshot {
	readonly messages: readonly ConversationMessage[];
	readonly running?: boolean;
}

export interface ConversationSource {
	getSnapshot(): ConversationSnapshot;
	/** Notify after publishing a new immutable snapshot. Return a synchronous unsubscribe function. */
	subscribe(listener: () => void): Dispose;
}
export interface ConversationProps {
	readonly scope: SessionScope;
	/** Keep this object stable while viewing a conversation. Replacing it resets the view. */
	readonly source: ConversationSource;
	readonly compact?: boolean;
}
