import type { ArgonSettings, ModelRef } from "@argonium/shared";
import type { Context, MutableModels, Tool } from "@earendil-works/pi-ai";

type Preference = ArgonSettings["toolDescriptions"];
const instruction =
	"For bash and codemode calls, optionally include a short purpose in the user's language in the description argument. Describe intent, not results. Never use this instead of a required justification.";

export function wantsDescriptions(settings: Preference, model: ModelRef) {
	const override = settings?.overrides?.find((item) => item.provider === model.provider && item.id === model.id);
	return override?.enabled ?? settings?.enabled ?? true;
}

/** The durable tool list stays canonical. Add UI metadata to the outgoing copy only. */
export function requestWithDescriptions(context: Context, enabled: boolean): Context {
	if (!enabled) return context;
	const supported = new Set<string>();
	function describe(tool: Tool): Tool {
		if (tool.name !== "bash" && tool.name !== "codemode") return tool;
		const schema = tool.parameters as { properties?: Record<string, unknown> };
		if (!schema.properties || "description" in schema.properties) return tool;
		supported.add(tool.name);
		return {
			...tool,
			parameters: {
				...schema,
				properties: {
					...schema.properties,
					description: { type: "string", description: "Optional short purpose of this operation for the user." },
				},
			},
		};
	}
	// If the first eligible tool appears mid-chat (e.g. enabling CodeMode without a shell),
	// attach its instruction there, not to the already cached system prefix.
	let annotated = false;
	const messages = context.messages.map((message) => {
		if (message.role !== "system" || !(message.toolsAdded || message.toolsRemoved)) return message;
		const previous = supported.size > 0;
		for (const tool of message.toolsRemoved ?? []) supported.delete(tool.name);
		const toolsAdded = message.toolsAdded?.map(describe);
		const next = toolsAdded ? { ...message, toolsAdded } : message;
		if (previous === Boolean(supported.size)) return next;
		annotated = true;
		const sections = { ...message.sections, "argonium.tool-purpose": supported.size ? instruction : null };
		return { ...next, sections };
	});
	const tools = context.tools?.map(describe);
	if (annotated) return { ...context, messages, ...(tools ? { tools } : {}) };
	if (!supported.size) return context;
	const first = messages[0];
	if (first?.role === "system") {
		messages[0] = { ...first, sections: { ...first.sections, "argonium.tool-purpose": instruction } };
		return { ...context, messages, ...(tools ? { tools } : {}) };
	}
	return {
		...context,
		messages,
		...(tools ? { tools } : {}),
		systemPrompt: [context.systemPrompt, instruction].filter(Boolean).join("\n\n"),
	};
}

/** Install once on our own model registry. Capture policy before pi starts async auth or translates provider IDs. */
export function configureToolDescriptions(models: MutableModels, read: () => Preference) {
	const stream = models.stream.bind(models);
	const simple = models.streamSimple.bind(models);
	models.stream = (model, context, options) =>
		stream(model, requestWithDescriptions(context, wantsDescriptions(read(), model)), options);
	models.streamSimple = (model, context, options) =>
		simple(model, requestWithDescriptions(context, wantsDescriptions(read(), model)), options);
}
