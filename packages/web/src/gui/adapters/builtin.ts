import type { BuiltinHost } from "@argonium/gui-sdk/builtin";
import { useApp } from "@/stores/app";
import { GuiError } from "../runtime/lifecycle";
import { asGuiError, type Bindings } from "./bindings";

/** Only the local catalog is eligible for this narrow service. */
export function builtinServices(id: string, bindings: Bindings): Pick<BuiltinHost, "planMode"> {
	if (id === "plan-mode")
		return {
			planMode: {
				useActive(scope) {
					const sessionId = bindings.ownerId(scope);
					return useApp((s) => s.sessionStates[sessionId]?.planMode?.active);
				},
				async setActive(scope, active) {
					if (typeof active !== "boolean") throw new GuiError("invalid");
					const sessionId = bindings.requireWritable(scope);
					if (!useApp.getState().sessionStates[sessionId]?.planMode) throw new GuiError("unavailable");
					try {
						await bindings.client.request("sessions.setPlanMode", { sessionId, active });
					} catch (error) {
						throw asGuiError(error);
					}
				},
			},
		};
	return {};
}
