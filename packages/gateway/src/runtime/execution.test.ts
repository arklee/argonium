import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { loadConfig } from "../config.ts";
import { DeviceStore, OWNER_ID } from "../devices.ts";
import { createConnection } from "../server.ts";
import { openSettings } from "../settings.ts";
import { openExecution } from "./execution.ts";

it("rejects missing, plugin-only and mismatched defaults during secondary preflight", async () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-preflight-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	const storage = join(home, "storage");
	const cwd = join(home, "project");
	mkdirSync(storage);
	mkdirSync(cwd);
	const config = {
		...loadConfig({ ARGONIUM_HOME: home, ARGONIUM_FAUX: "1", ARGONIUM_SANDBOX: "off" }),
		shard: { storage, slot: 1, count: 2 },
	};
	const client = createConnection({ id: "test", name: "test", userId: OWNER_ID, via: "direct" }, () => {});
	const execution = await openExecution(config, new DeviceStore(home).users, {
		connections: () => [client],
		broadcastGlobalEvent: () => {},
		broadcastSessionEvent: () => {},
	});
	try {
		const { fallback } = execution.info;
		expect(execution.projectTarget(cwd, OWNER_ID, fallback)).toBe("denied");
		await execution.handle("sessions.create", { cwd }, client);
		expect(execution.projectTarget(cwd, OWNER_ID, fallback)).toBe("any");
		for (const other of ["", JSON.stringify(["other", "model"])])
			expect(execution.projectTarget(cwd, OWNER_ID, other)).toBe("primary");
		openSettings(config).saveDefaults(OWNER_ID, { defaultModel: { provider: "plugin", id: "private" } });
		expect(execution.projectTarget(cwd, OWNER_ID, fallback)).toBe("primary");
	} finally {
		client.close();
		await execution.close();
	}
});
