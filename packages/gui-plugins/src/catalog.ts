import type { BuiltinDefinition } from "@argonium/gui-sdk/builtin";

/** The only source of built-in GUI identities. */
export const catalog: readonly BuiltinDefinition[] = [
	{
		id: "goal",
		extensionId: "builtin:goal",
		namespace: "builtin:goal",
		capabilities: ["ui.extensions"],
		load: () => import("./goal/index.tsx"),
	},
	{
		id: "todo",
		extensionId: "builtin:todo",
		namespace: "builtin:todo",
		capabilities: ["ui.extensions"],
		load: () => import("./todo/index.tsx"),
	},
	{ id: "plan-mode", capabilities: ["planMode"], load: () => import("./plan-mode/index.tsx") },
	{ id: "pet", capabilities: [], load: () => import("./pet/index.tsx") },
	{ id: "subagents", subagents: true },
	{ id: "media", renderers: true },
	{ id: "diagnostics", header: "status" },
	{ id: "mcp", header: "controls", extensionId: "builtin:mcp" },
];
