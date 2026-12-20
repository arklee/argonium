import type { BrowserStatus, ConnectionState } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { setLanguagePreference } from "@/i18n";
import { browserAvailable, browserCompleted, createBrowserStore, useBrowserControls } from "./ManagedBrowser";
import { BrowserSettingsGroup } from "./settings/BrowserSettingsGroup";

const app = vi.hoisted(() => ({
	connection: { status: "connected", capabilities: ["browser.launch"] },
	request: vi.fn(),
}));

vi.mock("@/stores/app", () => ({
	useApp: (select: (s: typeof app) => unknown) => select(app),
	getClient: () => app,
}));
vi.mock("@/stores/settings", () => ({ useSettings: () => undefined }));

const ready: BrowserStatus = { mode: "chrome", managedState: "ready", connected: false, canLaunch: true };
const running: BrowserStatus = {
	mode: "chrome",
	managedState: "running",
	connected: true,
	canLaunch: false,
	canStop: true,
};

beforeEach(async () => {
	await setLanguagePreference("zh-CN");
	app.request.mockReset();
	app.connection = { status: "connected", capabilities: ["browser.launch"] };
});

it("prefers the dedicated profile and never offers editable modes on managed Desktop", () => {
	for (const capabilities of [["browser.launch"], ["browser.launch", "browser.modes"]]) {
		app.connection = { status: "connected", capabilities };
		const html = renderToStaticMarkup(<BrowserSettingsGroup />);
		expect(html).toContain("独立的持久化配置目录");
		expect(html).toContain("http://127.0.0.1:9222");
		expect(html).toContain("测试账号");
		expect(html).not.toMatch(/自动打开|无头|Chrome 扩展|<input/);
	}
	app.connection = { status: "connected", capabilities: ["browser.modes"] };
	expect(renderToStaticMarkup(<BrowserSettingsGroup />)).toContain("自动打开");
});

let controls: ReturnType<typeof useBrowserControls>;
function Host() {
	controls = useBrowserControls();
	return null;
}

it.each(["launch", "stop"] as const)("does not send a managed %s RPC before confirmation", async (action) => {
	renderToStaticMarkup(<Host />);
	app.request.mockResolvedValueOnce(action === "launch" ? ready : running);
	await controls.refresh?.();
	controls[action]();
	expect(app.request.mock.calls.map(([method]) => method)).toEqual(["browser.status"]);
});

it("does not let old probes, polling or duplicate launches race a manual action", async () => {
	const browser = createBrowserStore(app.connection as ConnectionState);
	app.request.mockResolvedValueOnce(ready);
	await browser.refresh();
	let resolve!: (status: BrowserStatus) => void;
	app.request.mockReturnValueOnce(
		new Promise<BrowserStatus>((done) => {
			resolve = done;
		}),
	);
	const old = browser.refresh();
	app.request.mockResolvedValueOnce(running);
	const launch = browser.run("launch");
	await Promise.all([launch, browser.refresh(), browser.run("launch")]);
	resolve(ready);
	await old;
	expect(app.request.mock.calls.map(([method]) => method)).toEqual([
		"browser.status",
		"browser.status",
		"browser.launch",
	]);
	expect(browser.store.getState()).toEqual({ status: running, checking: false, action: null });
});

it("rechecks after a stop timeout without retrying the action", async () => {
	const browser = createBrowserStore(app.connection as ConnectionState);
	app.request.mockResolvedValueOnce(running).mockRejectedValueOnce(new Error("timeout")).mockResolvedValueOnce(ready);
	await browser.refresh();
	await expect(browser.run("stop")).rejects.toThrow("timeout");
	expect(app.request.mock.calls.map(([method]) => method)).toEqual([
		"browser.status",
		"browser.stop",
		"browser.status",
	]);
	expect(browser.store.getState().status).toEqual(ready);
});

it("never forwards an old confirmation to a new connection", async () => {
	const browser = createBrowserStore(app.connection as ConnectionState);
	app.request.mockResolvedValueOnce(ready);
	await browser.refresh();
	app.connection = { ...app.connection };
	await browser.run("launch");
	expect(app.request).toHaveBeenCalledTimes(1);
});

it("requires a completed transition, not just an RPC response", () => {
	expect(browserCompleted("launch", running)).toBe(true);
	expect(browserCompleted("stop", ready)).toBe(true);
	expect(browserCompleted("stop", running)).toBe(false);
	expect(browserCompleted("launch", ready)).toBe(false);
	for (const managedState of ["starting", "stopping", "busy", "failed", "missing"] as const) {
		expect(browserCompleted("launch", { ...running, managedState })).toBe(false);
		expect(browserCompleted("stop", { ...ready, managedState })).toBe(false);
	}
	expect(browserAvailable({ ...ready, managedState: "busy" })).toBe(false);
	expect(browserAvailable({ ...ready, managedState: "failed" })).toBe(true);
});
