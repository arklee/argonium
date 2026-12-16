import type { ComposerPillEntry, SessionScope } from "@argonium/gui-sdk";
import { type AgentClient, type ConnectionState, createEmptySessionState } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { Activation } from "../runtime/lifecycle";
import { Bindings } from "./bindings";
import { createGui } from "./contributions";
import { createIcons } from "./icons";
import { PillView } from "./pills";

const connection = { status: "connected", instanceId: "inst-1", capabilities: [] } as unknown as ConnectionState;
const client = { connection } as unknown as AgentClient;

beforeEach(() => {
	useSlots.setState(useSlots.getInitialState(), true);
	const sessionA = createEmptySessionState({ sessionId: "a", cwd: "/repo" });
	useApp.setState({ connection, activeSessionId: "a", sessionStates: { a: sessionA } });
});

afterEach(() => {
	useSlots.setState(useSlots.getInitialState(), true);
	useApp.setState(useApp.getInitialState(), true);
});

it("renders composer.pill view, hides when null, and resolves built-in icons", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const icons = createIcons(instance);
	const ref = { id: "a", cwd: "/repo", readOnly: false };
	const scope = {
		kind: "session",
		key: "k1",
		owner: ref,
		display: ref,
		signal: new AbortController().signal,
		useOwnerStatus: () => "idle",
	} satisfies SessionScope;

	const hiddenEntry: ComposerPillEntry = { id: "hidden", usePill: () => null };
	expect(renderToStaticMarkup(<PillView scope={scope} entry={hiddenEntry} Icon={icons.Icon} />)).toBe("");

	const activeEntry: ComposerPillEntry = {
		id: "mode",
		usePill: () => ({
			label: "Plan",
			title: "Planning mode",
			icon: "compass",
			tone: "accent",
			active: true,
			items: [{ id: "exit", label: "Exit", description: "Leave plan mode" }],
		}),
	};
	const html = renderToStaticMarkup(<PillView scope={scope} entry={activeEntry} Icon={icons.Icon} />);
	expect(html).toContain("Plan");
	expect(html).toContain('aria-label="Planning mode"');
	expect(html).toContain('aria-pressed="true"');
	expect(html).toContain("<svg");
});

it("publishes composer.pill via gui.add on commit and removes on dispose", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const gui = createGui(bindings, { target: "session" });

	const dispose = gui.add("composer.pill", {
		id: "goal-pill",
		order: 5,
		usePill: () => ({ label: "Goal active", onClick: vi.fn() }),
	});
	expect(useSlots.getState().entries["composer.pill"]).toHaveLength(0);

	instance.commit();
	expect(useSlots.getState().entries["composer.pill"]).toHaveLength(1);
	expect(useSlots.getState().entries["composer.pill"][0]?.id).toBe("ext:demo:goal-pill");

	dispose();
	expect(useSlots.getState().entries["composer.pill"]).toHaveLength(0);
});

it("rejects invalid composer.pill entries without usePill", () => {
	const instance = new Activation("ext:demo", "v1", 0);
	const bindings = new Bindings(instance, client);
	const gui = createGui(bindings, { target: "session" });

	expect(() => gui.add("composer.pill", { id: "bad" } as unknown as ComposerPillEntry)).toThrowError(
		expect.objectContaining({ code: "invalid" }),
	);
});
