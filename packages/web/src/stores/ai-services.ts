import type { AiServiceInfo } from "@argonium/shared";
import { useEffect, useState } from "react";
import { getClient, useApp } from "./app";

/** Only subscribe while an account picker or the settings page is open. */
export function useAiServices() {
	const connection = useApp((s) => s.connection);
	const [services, set] = useState<AiServiceInfo[]>();
	const [error, fail] = useState("");
	useEffect(() => {
		set(undefined);
		fail("");
		if (connection?.status !== "connected") return;
		const client = getClient();
		let revision = 0;
		const load = async () => {
			const request = ++revision;
			try {
				const result = await client.request("aiServices.list", {});
				if (request === revision) {
					set(result.services);
					fail("");
				}
			} catch (e) {
				if (request === revision) fail(e instanceof Error ? e.message : String(e));
			}
		};
		void load();
		const off = client.onGlobalEvent((e) => {
			if (e.type === "ai_services_changed" || e.type === "providers_changed") void load();
		});
		return () => {
			revision++;
			off();
		};
	}, [connection]);
	return { services, set, error, connection };
}
