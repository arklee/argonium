import type { AgentClient } from "@argonium/shared";
import { afterEach, expect, it, vi } from "vitest";
import { externalDefinition } from "./definitions";
import { GuiRuntime } from "./runtime/lifecycle";
import * as modules from "./runtime/module";

afterEach(() => vi.restoreAllMocks());

it.each(["trust revoked", "environment changed", "hash replaced", "declaration withdrawn", "reconnected"])(
	"doesn't import a module that expired during transfer: %s",
	async (change) => {
		const report = vi.fn();
		const runtime = new GuiRuntime(report);
		const client = { connection: { status: "connected" } } as AgentClient;
		const first = externalDefinition(client, { namespace: "vendor.addon" }, "v1");
		const activate = vi.spyOn(first, "activate");
		const load = vi.spyOn(modules, "importClient").mockResolvedValue(vi.fn());
		// The await in activate yields until after the invalidation below.
		vi.spyOn(modules, "readClientCode").mockResolvedValue("code");
		runtime.sync([first]);
		const pending = activate.mock.results[0]!.value;
		switch (change) {
			case "trust revoked":
				runtime.suspend(false);
				break;
			case "environment changed":
				runtime.dispose();
				break;
			case "hash replaced":
				runtime.sync([{ id: first.id, revision: "v2", activate: async () => undefined }]);
				break;
			case "declaration withdrawn":
				runtime.sync([]);
				break;
			case "reconnected":
				Object.assign(client, { connection: { ...client.connection } });
				break;
		}
		await pending;
		expect(load).not.toHaveBeenCalled();
		expect(report).not.toHaveBeenCalled();
		runtime.dispose();
	},
);
