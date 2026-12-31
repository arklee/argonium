import type { MethodName } from "@argonium/shared";
import { browserHandlers, createBrowser } from "./browser.ts";
import type { AiServices } from "./services/config.ts";
import { skydiveHandlers, skydivePlatform } from "./services/skydive.ts";

// Keep the advertised list and the local-only access checks in sync with the registered handlers.
export function createAutomation(home: string, services: AiServices) {
	const browser = createBrowser(home);
	const handlers = {
		...browserHandlers(browser),
		...(skydivePlatform ? skydiveHandlers(services) : {}),
	};
	return { handlers, methods: Object.keys(handlers) as MethodName[], dispose: () => browser.dispose() };
}
