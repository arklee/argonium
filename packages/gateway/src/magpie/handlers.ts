import type { GlobalEvent } from "@argonium/shared";
import type { AuthFlows } from "../auth.ts";
import type { Handlers } from "../methods.ts";
import { RequestError } from "../server.ts";
import type { Magpie } from "./host.ts";
import { parse } from "./market.ts";

export const magpieCapabilities = ["plugins", "providers.account", "providers.multiAccount"];

// accessTo permits only the owner. Return plugin errors to that client, not to the gateway log.
async function request<T>(run: () => T | Promise<T>): Promise<T> {
	try {
		return await run();
	} catch (error) {
		throw new RequestError("bad_request", error instanceof Error ? error.message : String(error));
	}
}

export function magpieHandlers(
	host: Magpie | undefined,
	auth: AuthFlows,
	broadcast: (event: GlobalEvent) => void,
): Handlers {
	if (!host) return {};
	const toggle = (enabled: boolean) =>
		request(async () => {
			const status = await host.setEnabled(enabled);
			broadcast({ type: "plugins_status", status });
			return { status };
		});
	return {
		"plugins.list": () => host.list(),
		"plugins.enable": ({ confirmed }) => {
			if (confirmed !== true) throw new RequestError("bad_request", "Confirm before enabling plugins");
			return toggle(true);
		},
		"plugins.disable": () => toggle(false),
		"plugins.search": ({ query }) => request(async () => ({ results: await host.manager.search(query) })),
		"plugins.detail": ({ name }) => request(() => host.manager.detail(name)),
		"plugins.checkUpdates": () => request(() => host.manager.checkUpdates()),
		"plugins.change": ({ confirmed, action, spec }) =>
			request(() => {
				if (confirmed !== true) throw new Error("Confirm the plugin change first");
				if (action === "install" && !parse(spec).pin) throw new Error("Confirm an exact plugin version");
				return host.change(action, spec);
			}),
		"providers.accountUsage": ({ providerId }) =>
			request(async () => ({ usage: await host.feature(providerId, "usage") })),
		"providers.checkin": ({ providerId }) =>
			request(async () => ({ result: await host.feature(providerId, "checkin") })),
		"accounts.add": ({ baseProvider, type, label }) =>
			request(() => {
				if (type !== "api_key") throw new Error("Unknown plugin sign-in method");
				const plugin = host.login(baseProvider, { label });
				return { providerId: plugin.providerId, flowId: auth.start(plugin.providerId, type, plugin) };
			}),
		"accounts.rename": ({ providerId, label }) =>
			request(async () => {
				await host.rename(providerId, label);
				return {};
			}),
		"accounts.remove": ({ providerId }) =>
			request(async () => {
				await host.signOut(providerId, true);
				return {};
			}),
	};
}
