import { catalog } from "@argonium/gui-plugins";
import type { AgentClient } from "@argonium/shared";
import * as React from "react";
import { toast } from "sonner";
import { Bindings } from "./adapters/bindings";
import { builtinServices } from "./adapters/builtin";
import { createGui } from "./adapters/contributions";
import { registerHeader } from "./adapters/header";
import { createIcons } from "./adapters/icons";
import { registerNativeSubagents } from "./adapters/subagents";
import { createHostUi } from "./adapters/ui";
import type { Definition } from "./runtime/lifecycle";

/** This is the only path that assigns a built-in identity. */
export function builtinDefinitions(client: AgentClient): Definition[] {
	return catalog.map<Definition>((definition) => ({
		id: `builtin:${definition.id}`,
		revision: "bundled",
		async activate(instance) {
			if ("subagents" in definition) {
				registerNativeSubagents(new Bindings(instance, client));
				return;
			}
			if ("header" in definition) {
				registerHeader(new Bindings(instance, client), definition);
				return;
			}
			const module = await definition.load();
			if (instance.signal.aborted) return;
			const bindings = new Bindings(instance, client, definition.namespace);
			const icons = createIcons(instance);
			const gui = createGui(
				bindings,
				{ extension: definition.extensionId, capabilities: definition.capabilities },
				icons,
			);
			return module.default({
				React,
				notify(level, message) {
					toast[level](String(message));
				},
				ui: createHostUi(icons.Icon),
				gui,
				...builtinServices(definition.id, bindings),
			});
		},
	}));
}
