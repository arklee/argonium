import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type EnvironmentInfo, PROTOCOL_VERSION } from "@argonium/shared";
import { expect, it, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { DeviceStore } from "./devices.ts";
import { createGatewayServer } from "./server.ts";

it.each(["revoke", "access", "restart"])(
	"invalidates subscriptions before the transport closes (%s)",
	async (reason) => {
		const home = mkdtempSync(join(tmpdir(), "argonium-server-"));
		const config = loadConfig({ ARGONIUM_HOME: home });
		const devices = new DeviceStore(home);
		const user = devices.users.add({ name: "test", admin: true });
		const { device, token } = devices.redeem(devices.createPairing(undefined, { userId: user.id }).code)!;
		const handle = vi.fn(async () => ({}));
		const server = createGatewayServer({
			config,
			devices,
			environment: {} as EnvironmentInfo,
			capabilities: [],
			desktopMethods: [],
			handle,
		});
		try {
			const send = vi.fn();
			let receive!: (text: string) => void;
			let finish!: () => void;
			server.accept({
				via: "direct",
				remote: "127.0.0.1",
				send,
				close: vi.fn(),
				onMessage: (listener) => {
					receive = listener;
				},
				onClose: (listener) => {
					finish = listener;
				},
			});
			receive(JSON.stringify({ kind: "hello", token, protocolVersion: PROTOCOL_VERSION }));
			const client = server.connections()[0]!;
			const disposed = vi.fn();
			client.onClose(disposed);
			client.attached.add("c1");
			client.paged = new Set(["c1"]);
			if (reason === "revoke") devices.revoke(device.id);
			else if (reason === "access") devices.users.update(user.id, { admin: false });
			else server.reset();
			expect(server.connections()).toHaveLength(0);
			expect(disposed).toHaveBeenCalledOnce();
			expect(client.attached.size).toBe(0);
			expect(client.paged.size).toBe(0);
			send.mockClear();
			client.send({ kind: "global_event", event: { type: "sessions_changed" } });
			receive(JSON.stringify({ kind: "request", id: "r1", method: "sessions.list", params: {} }));
			expect(send).not.toHaveBeenCalled();
			expect(handle).not.toHaveBeenCalled();
			finish();
			expect(disposed).toHaveBeenCalledOnce();
		} finally {
			await server.close();
			rmSync(home, { recursive: true, force: true });
		}
	},
);
