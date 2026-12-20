import type { EnvironmentInfo, ProviderInfo } from "@argonium/shared";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Dialog } from "@/components/ui/dialog";
import { setLanguagePreference } from "@/i18n";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { PromptEditor } from "./PromptSection";
import { SettingsContent } from "./SettingsDialog";

// Render the current store snapshots rather than Zustand's initial server snapshots.
vi.mock("@/stores/app", async (original) => {
	const app = await original<typeof import("@/stores/app")>();
	const select = (selector: (state: ReturnType<typeof app.useApp.getState>) => unknown) =>
		selector(app.useApp.getState());
	return { ...app, useApp: Object.assign(select, app.useApp) };
});
vi.mock("@/stores/settings", async (original) => {
	const settings = await original<typeof import("@/stores/settings")>();
	const select = (selector: (state: ReturnType<typeof settings.useSettings.getState>) => unknown) =>
		selector(settings.useSettings.getState());
	return { ...settings, useSettings: Object.assign(select, settings.useSettings) };
});

const plugin = { spec: "@magpie-community/opencode-cursor-auth@1.0.0", managed: true };
const enabled = { available: true, status: { enabled: true, bunVersion: "1.3.0" }, errors: [] };
const providers: ProviderInfo[] = [
	{ id: "local", name: "Local API", origin: "builtin", methods: [], modelCount: 1, auth: { configured: true } },
	{ id: "magpie-cursor", name: "Cursor", origin: "plugin", methods: [], modelCount: 2, auth: { configured: true } },
];

beforeEach(async () => {
	await setLanguagePreference("zh-CN");
	useApp.setState({
		connection: { status: "connected", environment: {} as EnvironmentInfo, capabilities: ["plugins", "aiServices"] },
	});
	useSettings.setState({ section: "accounts", providers, plugins: { ...enabled, plugins: [plugin] } });
});

afterEach(async () => {
	useApp.setState(useApp.getInitialState(), true);
	useSettings.setState(useSettings.getInitialState(), true);
	await setLanguagePreference("system");
});

function render() {
	return renderToStaticMarkup(
		<Dialog open>
			<SettingsContent />
		</Dialog>,
	);
}

it("puts AI services under App and keeps the two model sources separate", () => {
	const html = render();
	const nav = html.split("</nav>")[0]!.replace(/<[^>]+>/g, " ");
	expect(nav).toMatch(/应用.*AI 服务.*模型.*内置供应商.*Magpie 插件.*Agent/);
	expect(html).toContain("Local API");
	expect(html).not.toContain("Cursor");

	useSettings.getState().setSection("plugins");
	const accounts = render();
	expect(accounts).toContain("Cursor");
	expect(accounts).not.toContain("Local API");
	useSettings.getState().setPluginsTab("plugins");
	expect(render()).toContain("搜索社区插件");
});

it("offers prompt editing before permissions only with the owner capability", () => {
	const navigation = () =>
		render()
			.split("</nav>")[0]!
			.replace(/<[^>]+>/g, " ");
	expect(navigation()).not.toContain("系统提示词");
	const connect = (...capabilities: string[]) => {
		useApp.setState({ connection: { status: "connected", environment: {} as EnvironmentInfo, capabilities } });
	};
	connect("collaboration.roles", "collaboration.owner", "settings.prompt");
	expect(navigation()).toMatch(/Agent.*系统提示词.*权限/);
	useSettings.getState().setSection("prompt");
	expect(render()).toContain("下一次模型请求");
	useSettings.setState({ dirtySection: "prompt" });
	useApp.setState({ connection: { status: "connecting", attempt: 1 } });
	expect(render()).toContain("下一次模型请求");
	useSettings.setState({ dirtySection: undefined });
	useSettings.getState().setSection("about");
	connect("collaboration.roles", "settings.prompt");
	expect(navigation()).not.toContain("系统提示词");
});

it("shows the gateway defaults, fixed instructions and the rules slot without resurrecting cleared rules", () => {
	const saved = {
		revision: 1,
		defaults: { preamble: "Default role", rules: ["Default rule"], addendum: "" },
		fixed: "Always included",
		overrides: { rules: [], addendum: "Example:\n\n    sample" },
	};
	const html = renderToStaticMarkup(<PromptEditor saved={saved} onSaved={vi.fn()} />);
	expect(html).toContain("Default role");
	expect(html).toContain("Always included");
	expect(html).toContain("&lt;rules&gt;");
	expect(html).not.toContain("Default rule");
	expect(html).not.toContain("&lt;/rules&gt;");
	expect(html).toContain("&lt;addendum&gt;\nExample:\n\n    sample\n&lt;/addendum&gt;");
});

it("opens the catalog first without installed plugins and offers a way back from empty accounts", () => {
	useSettings.setState({ section: "plugins", providers: providers.slice(0, 1), plugins: { ...enabled, plugins: [] } });
	expect(render()).toContain("搜索社区插件");
	useSettings.getState().setPluginsTab("accounts");
	expect(render()).toContain("浏览插件");
});
