import type { ProviderInfo } from "@argonium/shared";
import { describe, expect, it } from "vitest";
import { pluginAccountName, pluginAccountRows } from "./PluginAccounts";

function provider(overrides: Partial<ProviderInfo>): ProviderInfo {
	return {
		id: "magpie-cursor",
		name: "Cursor",
		origin: "plugin",
		auth: { configured: true },
		methods: [{ type: "api_key", name: "Magpie" }],
		modelCount: 0,
		...overrides,
	};
}

describe("plugin accounts", () => {
	it("groups each plugin's accounts with the base instance first", () => {
		const rows = pluginAccountRows([
			provider({ id: "magpie-qoder", name: "Qoder" }),
			provider({ id: "magpie-cursor@b", name: "Cursor", accountLabel: "Work", baseProvider: "magpie-cursor" }),
			provider({ id: "magpie-cursor", name: "Cursor" }),
			provider({ id: "magpie-cursor@a", name: "Cursor", accountLabel: "Personal", baseProvider: "magpie-cursor" }),
			provider({ id: "local", name: "Builtin", origin: "builtin" }),
		]);
		expect(rows.map((p) => p.id)).toEqual(["magpie-cursor", "magpie-cursor@a", "magpie-cursor@b", "magpie-qoder"]);
	});

	it("names each account with its label, leaving the base name alone when it has none", () => {
		expect(pluginAccountName(provider({}))).toBe("Cursor");
		expect(pluginAccountName(provider({ accountLabel: "Work" }))).toBe("Cursor · Work");
	});
});
