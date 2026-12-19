import type { AgentClient } from "@argonium/shared";
import { useLayoutEffect, useRef } from "react";
import { toast } from "sonner";
import { builtinDefinitions } from "@/gui/definitions";
import { GuiError, GuiRuntime } from "@/gui/runtime/lifecycle";
import { t } from "@/i18n";
import { getClient, useApp } from "@/stores/app";

/** Retain committed UI across transient drops, but never across clients or backend restarts. */
export function useBuiltinSlots(): void {
	const connection = useApp((s) => s.connection);
	const epoch = useRef<{ client: AgentClient; instanceId?: string; runtime: GuiRuntime }>(undefined);
	useLayoutEffect(
		() => () => {
			epoch.current?.runtime.dispose();
			epoch.current = undefined;
		},
		[],
	);
	useLayoutEffect(() => {
		if (!connection || connection.status === "failed") {
			epoch.current?.runtime.dispose();
			epoch.current = undefined;
			return;
		}
		if (connection.status !== "connected") {
			epoch.current?.runtime.suspend();
			return;
		}
		const client = getClient();
		if (epoch.current?.client !== client || epoch.current.instanceId !== connection.instanceId) {
			epoch.current?.runtime.dispose();
			const runtime = new GuiRuntime((id, error) => {
				const code = error instanceof GuiError ? error.code : "failed";
				console.warn("[GUI] activation failed", id, code);
				toast.error(t("extensionFrame.activateFailed", { namespace: id.slice("builtin:".length), error: code }));
			});
			epoch.current = { client, instanceId: connection.instanceId, runtime };
		}
		epoch.current.runtime.sync(builtinDefinitions(client));
	}, [connection]);
}
