import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { loadConfig } from "./config.ts";
import { openSettings } from "./settings.ts";

test("project approvals survive reopening, match a single root, and revoke independently", () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-scopes-"));
	try {
		const config = loadConfig({ ARGONIUM_HOME: home });
		const root = join(home, "demo");
		const rule = { tool: "bash", command: "npm run" };
		const settings = openSettings(config);
		settings.changeRule(rule, true, root);
		settings.changeRule(rule, true, root);
		settings.changeRule(rule, true);
		const reopened = openSettings(config);
		expect(reopened.projectRules(root)).toEqual([rule]);
		expect(reopened.projectRules(join(root, "nested"))).toEqual([]);
		expect(reopened.projectRules(root + "-other")).toEqual([]);
		reopened.changeRule(rule, false, root);
		expect(openSettings(config).projectRules(root)).toEqual([]);
		expect(openSettings(config).argon.permissions.rules).toEqual([rule]);
	} finally {
		rmSync(home, { recursive: true, force: true });
	}
});
