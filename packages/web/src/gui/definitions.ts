import { catalog } from "@argonium/gui-plugins";
import type { AgentClient } from "@argonium/shared";
import { createExtensionHost, presentation } from "@/slots/host";
import { registerMediaRenderers } from "@/tools/renderers";
import { Bindings } from "./adapters/bindings";
import { builtinServices } from "./adapters/builtin";
import { createGui } from "./adapters/contributions";
import { registerHeader } from "./adapters/header";
import { createIcons } from "./adapters/icons";
import { registerNativeSubagents } from "./adapters/subagents";
import { createHostUi } from "./adapters/ui";
import { type Definition, GuiError } from "./runtime/lifecycle";
import { importClient, readClientCode } from "./runtime/module";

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
			if ("renderers" in definition) {
				registerMediaRenderers(instance);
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
				...presentation,
				ui: createHostUi(icons.Icon),
				gui,
				...builtinServices(definition.id, bindings),
			});
		},
	}));
}

export function externalDefinition(
	client: AgentClient,
	source: { sessionId?: string; namespace: string },
	moduleHash: string,
): Definition {
	const { namespace } = source;
	return {
		id: `ext:${namespace}`,
		revision: moduleHash,
		async activate(instance) {
			const connection = client.connection;
			// An AgentClient may have reconnected before the shell has observed the drop.
			const expired = () => {
				if (connection !== client.connection) instance.dispose();
				return instance.signal.aborted;
			};
			const code = await readClientCode(client, source, "module", moduleHash);
			if (expired()) return;
			const activate = await importClient(code);
			if (expired()) return;
			if (typeof activate !== "function") throw new GuiError("invalid", "Expected default export activate(host)");
			const bindings = new Bindings(instance, client, namespace);
			const icons = createIcons(instance);
			const gui = createGui(
				bindings,
				{ client: { namespace, moduleHash }, capabilities: ["ui.extensions.client"] },
				icons,
			);
			const cleanup = await activate(createExtensionHost(namespace, instance.onDispose, gui, createHostUi(icons.Icon)));
			expired();
			return cleanup;
		},
	};
}
