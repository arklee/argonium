import { createEmptySessionState } from "@argonium/shared";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { createExtensionHost, type ExtensionHost, hostSessionId } from "./host";
import { useSlots } from "./registry";

// A v1 client must never have to detect the SDK to keep its existing props and ids.
function legacy(host: ExtensionHost) {
	host.registerSlot("sidePanel.tab", { id: "demo", title: "Demo", component: ({ cwd }) => <span>{cwd}</span> });
	host.registerSlot("settings.section", { id: "demo", title: "Settings", component: () => null });
	const composer = { id: "demo", component: ({ sessionId }: { sessionId: string }) => <span>{sessionId}</span> };
	host.registerSlot("composer.status", composer);
	host.registerSlot("composer.action", composer);
}

it("keeps the four v1 registrations, owner selection, props and cleanup", () => {
	const cleanups: (() => void)[] = [];
	const host = createExtensionHost("author.demo", (fn) => cleanups.push(fn));
	const a = createEmptySessionState({ sessionId: "a", cwd: "A" });
	const b = { ...a, sessionId: "b", extensionClients: { "author.demo": { contributes: [] } } };
	const app = { activeSessionId: "a", sessionStates: { a, b } };
	expect(host.version).toBe(1);
	expect(hostSessionId(app, host.namespace)).toBe("b");
	try {
		legacy(host);
		const slots = useSlots.getState().entries;
		expect(slots["header.action"]).toEqual([]);
		for (const slot of ["sidePanel.tab", "settings.section", "composer.action", "composer.status"] as const)
			expect(slots[slot].map((x) => x.id)).toEqual(["ext:author.demo:demo"]);
		expect(renderToStaticMarkup(createElement(slots["sidePanel.tab"][0]!.component, { cwd: "A" }))).toContain(">A<");
		for (const slot of ["composer.action", "composer.status"] as const) {
			const { component } = slots[slot][0]!;
			expect(renderToStaticMarkup(createElement(component, { session: a }))).toBe("");
			expect(renderToStaticMarkup(createElement(component, { session: b }))).toContain(">b<");
		}
	} finally {
		for (const dispose of cleanups.reverse()) dispose();
	}
	expect(Object.values(useSlots.getState().entries).flat()).toEqual([]);
});
