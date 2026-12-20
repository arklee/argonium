/** Per-model preferences only. Tool registration, permissions and sandbox policy remain independent. */
export interface ModelHarness {
	editing: "patch" | "edit";
}

export function resolveHarness(model?: { modelId: string }): ModelHarness {
	// Provider names are arbitrary account IDs. Only recognize a GPT model ID, including routed openai/gpt-*.
	return { editing: /^(?:openai(?:-codex)?\/)?gpt-(?:\d|oss(?:-|$))/i.test(model?.modelId ?? "") ? "patch" : "edit" };
}

export function offersEditor(harness: ModelHarness, name: string) {
	return harness.editing === "patch" ? name === "apply_patch" : name === "edit" || name === "write";
}
