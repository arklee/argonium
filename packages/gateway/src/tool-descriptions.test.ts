import type { Context } from "@earendil-works/pi-ai";
import { expect, it } from "vitest";
import { requestWithDescriptions, wantsDescriptions } from "./tool-descriptions.ts";

it("captures the actual provider and model independently of past requests", () => {
	const model = { provider: "office", id: "small" };
	const policy = { enabled: true, overrides: [{ ...model, enabled: false }] };
	expect(wantsDescriptions(undefined, model)).toBe(true);
	expect(wantsDescriptions(policy, model)).toBe(false);
	expect(wantsDescriptions(policy, { ...model, provider: "home" })).toBe(true);
	expect(wantsDescriptions(policy, { ...model, id: "large" })).toBe(true);
	expect(wantsDescriptions({ enabled: false, overrides: [{ ...model, enabled: true }] }, model)).toBe(true);
});
it("decorates only outgoing bash and script declarations without changing history or approvals", () => {
	const tools = ["bash", "codemode", "read", "Agent"].map((name) => ({
		name,
		description: "Keep this.",
		parameters: { type: "object", properties: { justification: { type: "string" } }, required: ["justification"] },
	}));
	const history: Context = {
		messages: [
			{ role: "system", content: "base", timestamp: 1, toolsAdded: tools.slice(0, 1) },
			{ role: "system", content: "more", timestamp: 2, toolsAdded: tools.slice(1) },
		],
	};
	const frozen = structuredClone(history);
	const withPurpose = requestWithDescriptions(history, true);
	expect(history).toEqual(frozen);
	expect(requestWithDescriptions(history, false)).toBe(history);
	expect(JSON.stringify(history)).not.toContain("short purpose");
	expect(JSON.stringify(withPurpose)).toContain("short purpose");
	const defs = withPurpose.messages.flatMap((message) => (message.role === "system" ? (message.toolsAdded ?? []) : []));
	expect(
		defs.map((tool) => "description" in (tool.parameters as (typeof tools)[number]["parameters"]).properties),
	).toEqual([true, true, false, false]);
	expect(defs[0]).toMatchObject({ description: "Keep this.", parameters: { required: ["justification"] } });
	expect(requestWithDescriptions({ messages: [], tools: [tools[2]!] }, true)).toEqual({
		messages: [],
		tools: [tools[2]!],
	});
	const head = { role: "system" as const, content: "cached", timestamp: 1, toolsAdded: tools.slice(2) };
	const late = requestWithDescriptions({ messages: [head, history.messages[1]!] }, true);
	expect(late.messages[0]).toEqual(head);
	expect(JSON.stringify(late.messages[1])).toContain("argonium.tool-purpose");
	const disabled = requestWithDescriptions(
		{ messages: [head, history.messages[1]!, { ...head, toolsRemoved: [{ name: "codemode" }] }] },
		true,
	);
	expect(disabled.messages.slice(0, 2)).toEqual(late.messages);
	expect(disabled.messages[2]).toMatchObject({ sections: { "argonium.tool-purpose": null } });
});
