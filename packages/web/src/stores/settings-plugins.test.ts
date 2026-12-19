import { beforeEach, expect, it, vi } from "vitest";
import { useSettings } from "./settings";

const { request, error } = vi.hoisted(() => ({ request: vi.fn(), error: vi.fn() }));
vi.mock("@/stores/app", () => ({ getClient: () => ({ request, hasCapability: () => true }) }));
vi.mock("@/components/Images", () => ({ readFileAsBase64: vi.fn() }));
vi.mock("@/i18n", () => ({ t: (key: string) => key }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error } }));

const status = { enabled: true, bunVersion: "1.3.0" };
const list = { plugins: [], status, errors: [], available: true };
const name = "@magpie-community/opencode-example-auth";

beforeEach(() => {
	useSettings.getState().reset();
	request.mockReset();
	error.mockClear();
});

it("enables with confirmation alone and follows plugin status and provider changes", async () => {
	const settings = useSettings.getState();
	request.mockResolvedValueOnce({ status }).mockResolvedValueOnce(list);
	await settings.enablePlugins();
	expect(request).toHaveBeenCalledWith("plugins.enable", { confirmed: true });
	expect(useSettings.getState().plugins?.status).toEqual(status);
	const off = { ...status, enabled: false };
	settings.onGlobalEvent({ type: "plugins_status", status: off });
	expect(useSettings.getState().plugins?.status).toEqual(off);
	useSettings.setState({ open: true });
	request.mockResolvedValueOnce({ providers: [] }).mockResolvedValueOnce({ ...list, status: off });
	settings.onGlobalEvent({ type: "providers_changed" });
	expect(request).toHaveBeenCalledWith("providers.list", {});
	expect(request).toHaveBeenLastCalledWith("plugins.list", {});
});

it("routes plugin account prompts through the shared auth flow", async () => {
	const settings = useSettings.getState();
	const flow = {
		flowId: "flow",
		providerId: "example@2",
		providerName: "Example",
		type: "api_key" as const,
		status: "running" as const,
		events: [],
		startedAt: 1,
		prompt: { id: "prompt", type: "secret" as const, message: "Token" },
	};
	request.mockResolvedValueOnce(flow).mockResolvedValueOnce({ providers: [] });
	await settings.addAccount("example", flow.type, "Work");
	settings.onGlobalEvent({ type: "auth_flow", flow });
	expect(useSettings.getState().pendingAccounts[flow.providerId]).toBe("example");
	expect(useSettings.getState().flows.flow?.prompt).toEqual(flow.prompt);
	request.mockResolvedValueOnce({ accepted: true });
	await settings.respondFlow(flow.flowId, flow.prompt.id, "answer");
	expect(request).toHaveBeenLastCalledWith("auth.respond", { flowId: "flow", promptId: "prompt", value: "answer" });
});

it("rejects unpinned installs and updates managed plugins to the checked version", async () => {
	const settings = useSettings.getState();
	expect(await settings.changePlugin("install", `${name}@latest`)).toBe(false);
	expect(request).not.toHaveBeenCalled();
	expect(error).toHaveBeenCalledWith("settings.plugins.invalidVersion");
	const spec = `${name}@1.0.0`;
	useSettings.setState({ plugins: { ...list, plugins: [{ spec, managed: true }] } });
	request.mockResolvedValueOnce({ updates: [{ spec, name, latestVersion: "1.1.0", hasUpdate: true }] });
	expect(await settings.refreshPluginUpdates(true)).toBe(1);
	request.mockResolvedValueOnce({ message: "OK" }).mockResolvedValueOnce(list);
	await settings.updateAllPlugins();
	expect(request).toHaveBeenCalledWith(
		"plugins.change",
		{ action: "install", spec: `${name}@1.1.0`, confirmed: true },
		expect.anything(),
	);
});

it("does not report an unavailable registry as up to date", async () => {
	request.mockResolvedValueOnce({ updates: [{ name, latestVersion: "", hasUpdate: false }] });
	expect(await useSettings.getState().refreshPluginUpdates(true)).toBeUndefined();
	expect(error).toHaveBeenCalledWith("settings.plugins.updateUnavailable");
});
