import type { AskAnswer, AskPrompt } from "@argonium/shared";

export const ASK_TEXT_LIMIT = 20_000;

export interface AskDraft {
	id: string;
	selections: string[];
	customAnswer: string;
	notes: string;
	other: boolean;
	notesOpen: boolean;
}

/** Keep hidden drafts locally, but send only the answer the user currently selected. */
export function prepareAskAnswer(prompt: AskPrompt, draft: AskDraft) {
	const custom = prompt.choices.length === 0 || draft.other;
	const customAnswer = custom ? draft.customAnswer.trim() : "";
	const notes = draft.notes.trim();
	// Older backends only understand the combined text. Never truncate user input to fit it.
	const text = [customAnswer, ...(notes ? [`Additional notes: ${notes}`] : [])].filter(Boolean).join("\n");
	const tooLong = text.length > ASK_TEXT_LIMIT;
	const complete = (!custom || Boolean(customAnswer)) && (draft.selections.length > 0 || Boolean(customAnswer));
	const answer: AskAnswer = {
		id: draft.id,
		selections: draft.selections,
		customAnswer,
		notes,
		...(text ? { text } : {}),
	};
	return { answer, complete, tooLong };
}
