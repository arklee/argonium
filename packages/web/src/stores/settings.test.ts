import type { ConnectionState } from "@argonium/shared";
import { beforeEach, expect, it, vi } from "vitest";
import { canManageAiServices, canManageProviders, useSettings } from "./settings";

const request = vi.hoisted(() => vi.fn());
vi.mock("@/stores/app", () => ({
	getClient: () => ({ request }),
	useApp: { getState: () => ({ connection }) },
}));

const connection = { status: "connected", capabilities: ["collaboration.roles", "aiServices"] } as Extract<
	ConnectionState,
	{ status: "connected" }
>;

beforeEach(() => {
	request.mockReset();
	useSettings.setState(useSettings.getInitialState(), true);
});

it("does not offer account or AI service configuration to a non-owner admin", () => {
	expect(canManageProviders(connection)).toBe(false);
	expect(canManageAiServices(connection)).toBe(false);
	const owner = { ...connection, capabilities: ["collaboration.roles", "collaboration.owner"] };
	expect(canManageProviders(owner)).toBe(true);
	expect(canManageAiServices(owner)).toBe(false);
	expect(canManageAiServices({ ...owner, capabilities: [...owner.capabilities, "aiServices"] })).toBe(true);
});

it("limits project scope to MCP with a project", () => {
	const settings = useSettings.getState();
	settings.setSection("mcp");
	settings.setMcpScope("project");
	expect(useSettings.getState().scope).toBe("global");
	useSettings.setState({ cwd: "repo" });
	settings.setMcpScope("project");
	expect(useSettings.getState().scope).toBe("project");
	settings.setSection("general");
	expect(useSettings.getState().scope).toBe("global");
	expect(request).not.toHaveBeenCalled();
});

it.each(["prompt", "general"] as const)("keeps an unsaved %s draft until navigation is confirmed", (section) => {
	const confirm = vi.fn().mockReturnValue(false);
	vi.stubGlobal("window", { confirm });
	try {
		useSettings.setState({ open: true, section, dirtySection: section });
		useSettings.getState().setSection(section);
		expect(confirm).not.toHaveBeenCalled();
		useSettings.getState().close();
		useSettings.getState().setSection("appearance");
		expect(useSettings.getState()).toMatchObject({ open: true, section, dirtySection: section });
		confirm.mockReturnValue(true);
		useSettings.getState().setSection("appearance");
		expect(useSettings.getState()).toMatchObject({ section: "appearance", dirtySection: undefined });
	} finally {
		vi.unstubAllGlobals();
	}
});

it("only checks search tool status and clears stale results if the gateway stops responding", async () => {
	const status = { platform: "linux-x64", tools: [{ tool: "fd", state: "missing" }] };
	request.mockResolvedValueOnce({ status }).mockRejectedValueOnce(new Error("offline"));
	await useSettings.getState().refreshTools();
	expect(useSettings.getState().tools).toEqual(status);
	await useSettings.getState().refreshTools();
	expect(useSettings.getState().tools).toBeUndefined();
	expect(request.mock.calls).toEqual([
		["tools.status", {}],
		["tools.status", {}],
	]);
});
