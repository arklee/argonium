import type { PromptOverrides, PromptSettings } from "./protocol.ts";

export const PROMPT_LIMITS = { preamble: 8192, rules: 16384, addendum: 16384 } as const;

export function normalizePrompt(
	{ preamble, rules, addendum }: PromptOverrides,
	defaults?: Required<PromptOverrides>,
): PromptOverrides {
	const result: PromptOverrides = {};
	const text = preamble?.replace(/\r\n?/g, "\n").trim();
	if (text && text !== defaults?.preamble) result.preamble = text;
	const extra = addendum?.replace(/\r\n?/g, "\n");
	if (extra?.trim() && extra !== defaults?.addendum) result.addendum = extra;
	if (rules !== undefined) {
		const lines = rules
			.flatMap((rule) => rule.split(/\r\n?|\n/))
			.map((line) => line.trim().replace(/^(?:[-*•](?:\s+|$))+/, ""))
			.filter(Boolean);
		if (lines.length === 0 || lines.join("\n") !== defaults?.rules.join("\n")) result.rules = lines;
	}
	return result;
}

/** Only the editable sections, not the entire system prompt. Durable adds the section tags. */
export function promptSections({ defaults, fixed, overrides }: Omit<PromptSettings, "revision">) {
	const role = `${overrides.preamble ?? defaults.preamble}\n\n${fixed}`;
	const rules = (overrides.rules ?? defaults.rules).map((line) => `- ${line}`).join("\n") || undefined;
	const addendum = (overrides.addendum ?? defaults.addendum) || undefined;
	return { role, rules, addendum };
}
