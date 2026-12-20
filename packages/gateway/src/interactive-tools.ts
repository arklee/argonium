/**
 * Tools that wait for the user: `ask` (questions with choices) and `exit_plan_mode` (approval of a plan), and Plan
 * Mode itself: a session that only reads until its plan is approved.
 *
 * Neither tool waits inside its `execute`. The engine's `beforeTool` gate parks the call until the answer's signal
 * arrives (so a restart loses nothing), and its `afterTool` hook writes the result from that answer; `execute` only
 * fills the moment in between.
 */

import type { AskAnswer, AskPrompt, InteractionResponse } from "@argonium/shared";
import { defineTool } from "@earendil-works/pi-durable";
import { arr, bool, obj, opt, str } from "@earendil-works/pi-schema";
import { RequestError } from "./server.ts";

export const ASK = "ask";
export const EXIT_PLAN_MODE = "exit_plan_mode";

const askSchema = obj({
	prompts: arr(
		obj({
			title: str({ minLength: 1, maxLength: 1000, description: "Short, single-sentence question shown to the user." }),
			body: opt(
				str({
					maxLength: 10000,
					description:
						"Optional Markdown context, commands, or code snippets (use fenced code blocks for copyable commands).",
				}),
			),
			placeholder: opt(
				str({
					maxLength: 500,
					description: "Hint shown in the free-text input or the 'Other' input; set one when omitting choices.",
				}),
			),
			multiple: opt(bool({ description: "Allow selecting multiple choices (default false)." })),
			choices: opt(
				arr(
					obj({
						label: str({
							minLength: 1,
							maxLength: 1000,
							description: "Concise user-facing option label (1-5 words). Do not include commands here.",
						}),
						description: opt(
							str({ maxLength: 4000, description: "One short sentence explaining impact or tradeoff if selected." }),
						),
						recommended: opt(bool({ description: "Mark true for the recommended default option and place it first." })),
					}),
					{
						maxItems: 20,
						description:
							"2-4 mutually exclusive choices for discrete decisions. Omit for open-ended free-text questions. Never include an 'Other' option.",
					},
				),
			),
		}),
		{ minItems: 1, maxItems: 20, description: "1-3 related questions, grouped into one call." },
	),
});

const placeholder = { output: [{ type: "text" as const, text: "(waiting for the user)" }] };

export const askTool = defineTool({
	name: ASK,
	// Asked by the model in its own words, not from inside a script.
	callers: ["model"],
	description: [
		"Ask the user 1-3 focused questions and wait for their answers. Supports single choice, multiple choice, and free-form text; the UI adds an 'Other' option for choice questions and a cancel action.",
		"Only ask when blocked by genuine product or architecture ambiguity, approaches with meaningful tradeoffs, or missing external information (credentials, environment details, a preference) that files and read-only checks cannot reveal.",
		"Never ask what you can find out yourself, trivial 'should I proceed?' confirmations, or as a substitute for tool approval. If a safe default exists, proceed with it and mention it.",
		"Cancellation is not approval; do not ask a cancelled question again.",
	].join("\n"),
	parameters: askSchema,
	execute: async () => placeholder,
});

export const exitPlanModeTool = defineTool({
	name: EXIT_PLAN_MODE,
	callers: ["model"],
	description: "Submit the plan file for user approval before implementation. Only available in Plan Mode.",
	parameters: obj({ title: opt(str({ description: "Short title of the plan." })) }),
	execute: async () => placeholder,
});

/** The questions of an `ask` call as clients show them; throws when one is blank. */
export function askPrompts(args: unknown): AskPrompt[] {
	const prompts = ((args as { prompts?: unknown })?.prompts ?? []) as {
		title?: string;
		body?: string;
		placeholder?: string;
		multiple?: boolean;
		choices?: { label?: string; description?: string; recommended?: boolean }[];
	}[];
	if (!Array.isArray(prompts) || prompts.length === 0) throw new Error("Give at least one question.");
	const result = prompts.map((prompt, index) => ({
		id: `q${index + 1}`,
		title: String(prompt.title ?? "").trim(),
		...(prompt.body ? { body: prompt.body } : {}),
		...(prompt.placeholder ? { placeholder: prompt.placeholder } : {}),
		multiple: prompt.multiple ?? false,
		choices: (prompt.choices ?? []).map((choice, at) => ({
			id: `c${at + 1}`,
			label: String(choice.label ?? "").trim(),
			...(choice.description ? { description: choice.description } : {}),
			...(choice.recommended ? { recommended: true } : {}),
		})),
	}));
	if (result.some((prompt) => !prompt.title || prompt.choices.some((choice) => !choice.label)))
		throw new Error("Questions and choices must not be blank.");
	return result;
}

/** What the model reads as the result of an `ask` call. */
export function askResult(prompts: AskPrompt[], answers: AskAnswer[] | undefined): string {
	if (!answers) return "Question cancelled. No answer or approval was provided.";
	return prompts
		.map((prompt) => {
			const answer = answers.find((candidate) => candidate.id === prompt.id);
			const selected = (answer?.selections ?? []).flatMap(
				(id) => prompt.choices.find((choice) => choice.id === id)?.label ?? [],
			);
			return [
				prompt.title,
				...(selected.length ? [`Selected options: ${selected.join(", ")}`] : []),
				...(answer?.customAnswer
					? [`${prompt.choices.length ? "Other answer" : "Answer"}: ${answer.customAnswer}`]
					: []),
				...(answer?.notes ? [`Additional notes: ${answer.notes}`] : []),
				...(answer?.text ? [`User text: ${answer.text}`] : []),
			].join("\n");
		})
		.join("\n\n");
}

/** Check an answer before it is delivered, so a malformed one leaves the question open. */
export function validateAskResponse(
	prompts: AskPrompt[],
	input: unknown,
): { answers: AskAnswer[] } | { cancelled: true } {
	const invalid = (): never => {
		throw new RequestError(
			"bad_request",
			"Invalid answer. Answer every question, using its option IDs or non-empty text.",
		);
	};
	if (!input || typeof input !== "object") return invalid();
	if ("cancelled" in input && input.cancelled === true) return { cancelled: true };
	if (!("answers" in input) || !Array.isArray(input.answers) || input.answers.length !== prompts.length)
		return invalid();
	const seen = new Set<string>();
	const answers: AskAnswer[] = [];
	for (const raw of input.answers as Partial<AskAnswer>[]) {
		if (!raw || typeof raw !== "object" || typeof raw.id !== "string" || seen.has(raw.id)) return invalid();
		const prompt = prompts.find((candidate) => candidate.id === raw.id);
		const selections = raw.selections;
		if (!prompt || !Array.isArray(selections)) return invalid();
		if (selections.some((id) => typeof id !== "string" || !prompt.choices.some((choice) => choice.id === id)))
			return invalid();
		if (new Set(selections).size !== selections.length || (!prompt.multiple && selections.length > 1)) return invalid();
		for (const field of [raw.customAnswer, raw.notes, raw.text]) {
			if (field !== undefined && (typeof field !== "string" || field.length > 20_000)) return invalid();
		}
		const customAnswer = raw.customAnswer?.trim();
		const notes = raw.notes?.trim();
		const text = customAnswer === undefined && notes === undefined ? raw.text?.trim() : undefined;
		if (!selections.length && !customAnswer && !text) return invalid();
		if (!prompt.multiple && selections.length && customAnswer) return invalid();
		seen.add(raw.id);
		answers.push({
			id: raw.id,
			selections: [...selections],
			...(text ? { text } : {}),
			...(customAnswer ? { customAnswer } : {}),
			...(notes ? { notes } : {}),
		});
	}
	return { answers: prompts.map((prompt) => answers.find((answer) => answer.id === prompt.id) as AskAnswer) };
}

export type PlanAnswer = Extract<InteractionResponse, { plan: string }>;

/** What the model reads as the result of `exit_plan_mode`. */
export function planResult(answer: PlanAnswer | undefined): string {
	if (answer?.plan === "implement") return "The user approved the plan. Plan Mode is off; implement it now.";
	if (answer?.plan === "implement_fresh")
		return "Implementation will happen in a new session. Reply briefly here, then stop.";
	const feedback = answer?.feedback?.trim();
	return `${
		feedback
			? `The user wants changes: ${feedback}`
			: "The user did not approve the plan yet and wants to keep planning."
	}\nStay in Plan Mode, update the plan file, then call exit_plan_mode again.`;
}

export function planInstructions(planPath: string): string {
	return `Plan Mode is on. The user wants a plan before any change is made.

- The working tree and system are read-only for you. Edits, writes and commands that change anything are blocked; do not try to work around this. The one writable file is the plan file: ${planPath}. Use the available file tools on this path. Do not request unsandboxed commands.
- Explore first. Answer discoverable facts (where code lives, how it behaves, configs, signatures) yourself with read-only tools.
- Delegate only read-only research. Only you may write the plan. Earlier jobs may still be running.
- Ask only about preferences and tradeoffs that exploration cannot settle. Use the ask tool with 2-4 concrete options and a recommended default. If a question stays unanswered, take the default and record it as an assumption.
- Write the plan into the plan file as you learn, and keep it current with edits rather than writing everything at the end.
- The plan must be decision-complete: an engineer who has not seen this conversation can implement it without making design decisions. Keep it concise: summary, key changes (grouped by behavior, naming files only where needed), tests, assumptions.
- When the plan is complete, call exit_plan_mode. Do not ask "should I proceed?" in prose; the approval happens through exit_plan_mode. If the user asks for changes, update the plan file and call exit_plan_mode again.
- If the user asks you to implement while Plan Mode is on, treat it as a request to plan the implementation.`;
}
