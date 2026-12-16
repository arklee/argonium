import { applySessionEvent, createEmptySessionState } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ThinkingPicker } from "./SessionControls";

const app = vi.hoisted(() => ({
	connection: { status: "connected", capabilities: ["models.maxThinking"] },
	setThinkingLevel: vi.fn(),
}));
vi.mock("@/stores/app", () => ({ useApp: (selector: (state: typeof app) => unknown) => selector(app) }));
vi.mock("@/components/ModelCombobox", () => ({ ModelCombobox: () => null }));
vi.mock("@/i18n", () => ({ t: (key: string) => key }));
vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("filters SDK max on a legacy backend but lets a restored max session switch down", () => {
	const session = createEmptySessionState({ sessionId: "old", cwd: "/" });
	app.connection.capabilities = [];
	try {
		const render = (thinkingLevel: string) =>
			renderToStaticMarkup(
				<ThinkingPicker session={{ ...session, thinkingLevel, availableThinkingLevels: ["low", "max"] }} />,
			);
		expect(render("low")).toBe("");
		expect(render("max")).toContain("thinking.maxRequiresUpgrade");
	} finally {
		app.connection.capabilities = ["models.maxThinking"];
	}
});

it("shows the effective level from session events across model changes", () => {
	let session = createEmptySessionState({ sessionId: "test", cwd: "/" });
	function switchTo(id: string, level: string, availableLevels: string[]) {
		session = applySessionEvent(session, { type: "model_changed", model: { provider: "test", id } });
		session = applySessionEvent(session, { type: "thinking_level_changed", level, availableLevels });
		return renderToStaticMarkup(<ThinkingPicker session={session} />);
	}
	expect(switchTo("astra", "max", ["low", "max"])).toContain("thinking.max");
	expect(switchTo("sparse", "xhigh", ["low", "medium", "xhigh"])).toContain("thinking.xhigh");
	expect(switchTo("plain", "off", ["off"])).toBe("");
	expect(switchTo("astra", "max", ["low", "max"])).toContain("thinking.max");
});
