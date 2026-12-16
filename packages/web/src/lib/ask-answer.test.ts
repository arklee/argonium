import type { AskPrompt } from "@argonium/shared";
import { expect, it } from "vitest";
import { ASK_TEXT_LIMIT, type AskDraft, prepareAskAnswer } from "./ask-answer";

const prompt: AskPrompt = { id: "q1", title: "Which?", multiple: false, choices: [{ id: "c1", label: "One" }] };
const draft: AskDraft = { id: "q1", selections: [], customAnswer: "", notes: "", other: false, notesOpen: false };

it("does not submit a hidden custom draft or treat notes alone as an answer", () => {
	expect(prepareAskAnswer(prompt, { ...draft, customAnswer: "Hidden", notes: "Context" })).toMatchObject({
		complete: false,
		answer: { customAnswer: "", notes: "Context", text: "Additional notes: Context" },
	});
	expect(prepareAskAnswer(prompt, { ...draft, selections: ["c1"], customAnswer: "Hidden" })).toMatchObject({
		complete: true,
		answer: { selections: ["c1"], customAnswer: "" },
	});
});

it("requires text when Other is selected, and supports adding it to multiple selections", () => {
	expect(prepareAskAnswer({ ...prompt, multiple: true }, { ...draft, other: true, selections: ["c1"] }).complete).toBe(
		false,
	);
	expect(
		prepareAskAnswer(
			{ ...prompt, multiple: true },
			{ ...draft, other: true, selections: ["c1"], customAnswer: " Two ", notes: " Context " },
		),
	).toMatchObject({
		complete: true,
		answer: { selections: ["c1"], customAnswer: "Two", notes: "Context", text: "Two\nAdditional notes: Context" },
	});
	expect(prepareAskAnswer({ ...prompt, choices: [] }, { ...draft, customAnswer: " Free text " })).toMatchObject({
		complete: true,
		answer: { customAnswer: "Free text" },
	});
});

it("blocks oversized combined text when restoring an Other draft after editing notes", () => {
	const saved = { ...draft, selections: ["c1"], customAnswer: "a".repeat(ASK_TEXT_LIMIT), notes: "Context" };
	expect(prepareAskAnswer(prompt, saved).tooLong).toBe(false);
	const restored = prepareAskAnswer(prompt, { ...saved, other: true, selections: [] });
	expect(restored.tooLong).toBe(true);
	expect(restored.answer.customAnswer).toHaveLength(ASK_TEXT_LIMIT);
	expect(prepareAskAnswer(prompt, { ...saved, other: true, selections: [], notes: "" }).tooLong).toBe(false);
});
