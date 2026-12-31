/**
 * argonium serve            run the gateway (default)
 * argonium pair [name]      print a one-time code that pairs a new device of the owner's
 * argonium invite <person>  print a one-time code that adds a person (--admin, or --project <folder> ...)
 * argonium users            list the people on this gateway
 * argonium devices          list paired devices
 * argonium revoke <id>      revoke a device
 * argonium workers          inspect worker processes or retry a failed start
 *
 * The management commands talk to the running gateway on this machine with its own token.
 */

import { networkInterfaces } from "node:os";
import { join } from "node:path";
import { WebSocketAgentClient } from "@argonium/shared";
import { registerLazyOAuthFlows } from "@earendil-works/pi-ai/lazy-oauth";
import WebSocket from "ws";
import { loadConfig, nativeRoot } from "./config.ts";

declare const ARGONIUM_WITH_WORKER: boolean;
const [command = "serve", ...args] = process.argv.slice(2);

if (command === "serve") {
	if (nativeRoot) process.env.ARGONIUM_BUNDLED_TOOLS = join(nativeRoot, "tools");
	// Include pi-ai OAuth modules in standalone builds before resolving provider credentials.
	registerLazyOAuthFlows();
	await import("./main.ts");
} else {
	const config = loadConfig();
	const workers = typeof ARGONIUM_WITH_WORKER === "undefined" || ARGONIUM_WITH_WORKER ? workerCommands() : undefined;
	const client = new WebSocketAgentClient({
		url: `ws://127.0.0.1:${config.port}`,
		token: config.token,
		clientName: "argonium-cli",
		workerControl: !!workers && command === "workers",
		requestTimeoutMs: 5000,
		WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
	});
	try {
		if (workers && command === "workers") {
			await workers.run(client);
		} else if (command === "users") {
			const { users } = await client.request("users.list", {});
			for (const user of users) {
				const role = user.admin
					? "administrator"
					: `works in: ${user.projects.join(", ") || "nothing yet (view only)"}`;
				console.log(`${user.id.padEnd(12)}  ${user.name.padEnd(20)}  ${role}`);
			}
		} else if (command === "pair" || (command === "invite" && args[0] && !args[0].startsWith("--"))) {
			const projects = args.flatMap((arg, index) => (arg === "--project" && args[index + 1] ? [args[index + 1]!] : []));
			const { code, linkCode, expiresAt } = await client.request(
				"devices.createPairing",
				command === "invite"
					? { newUser: { name: args[0]!, admin: args.includes("--admin"), projects } }
					: args[0]
						? { name: args[0] }
						: {},
			);
			const minutes = Math.round((expiresAt - Date.now()) / 60000);
			console.log(`\nPairing code: ${code}   (one use, expires in ${minutes} min)\n`);
			const hosts = config.host === "127.0.0.1" ? ["127.0.0.1"] : lanAddresses();
			if (config.webRoot) for (const host of hosts) console.log(`  http://${host}:${config.port}/#pair=${linkCode}`);
			if (config.relay) {
				const fragment = `pair=${linkCode}&gateway=${config.relay.gatewayId}&relay=${encodeURIComponent(config.relay.url)}`;
				console.log(
					`\nThrough the relay (end-to-end encrypted):\n  ${config.relay.url.replace(/^ws/, "http")}/#${fragment}`,
				);
			}
			if (config.host === "127.0.0.1")
				console.log(
					"\nThis gateway only listens on 127.0.0.1. Set ARGONIUM_HOST=0.0.0.0 to pair devices on your network.",
				);
			console.log("\nOr open the app on the new device and enter the gateway address and this code.");
		} else if (command === "devices") {
			const { devices } = await client.request("devices.list", {});
			if (devices.length === 0) console.log("No paired devices.");
			for (const device of devices) {
				const seen = device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : "never";
				console.log(
					`${device.id}  ${device.name.padEnd(24)}  last seen ${seen}${device.connected ? `  (connected, ${device.connected})` : ""}`,
				);
			}
		} else if (command === "revoke" && args[0]) {
			await client.request("devices.revoke", { deviceId: args[0] });
			console.log(`Revoked ${args[0]}.`);
		} else {
			console.log(
				`Usage: argonium [serve | pair [name] | invite <person> [--admin] [--project <folder>]... | users | devices | revoke <id>${workers?.usage ?? ""}]`,
			);
			process.exitCode = 2;
		}
	} catch (error) {
		console.error(error instanceof Error ? error.message : error, "\nIs the gateway running on this machine?");
		process.exitCode = 1;
	} finally {
		client.close();
	}
}

// Keep the command, help and timeout out of the inline Gateway bundle.
function workerCommands() {
	return {
		usage: " | workers [--json | retry <slot>]",
		async run(client: WebSocketAgentClient) {
			// The request timeout alone does not cover a gateway that never accepts the connection.
			let timer: ReturnType<typeof setTimeout>;
			try {
				await Promise.race([
					manageWorkers(client),
					new Promise<never>((_, reject) => {
						timer = setTimeout(
							() => reject(new Error("Worker command timed out.")),
							args[0] === "retry" ? 12000 : 6000,
						);
					}),
				]);
			} finally {
				clearTimeout(timer!);
			}
		},
	};
}

async function manageWorkers(client: WebSocketAgentClient) {
	const retry = args.length === 2 && args[0] === "retry" && /^(0|[1-9]\d*)$/.test(args[1]!);
	const json = args.length === 1 && args[0] === "--json";
	if (args.length && !retry && !json) {
		console.error("Usage: argonium workers [--json | retry <slot>]");
		process.exitCode = 2;
		return;
	}
	const { workers } = await client.request("workers.status", {});
	if (retry) {
		const slot = Number(args[1]);
		const worker = workers.find((entry) => entry.slot === slot);
		if (
			!worker?.retryAt ||
			!(
				await client.request("workers.retry", {
					slot,
					generation: worker.generation,
					attempt: worker.failures,
				})
			).accepted
		) {
			console.error(`Worker ${slot} has no matching pending retry.`);
			process.exitCode = 1;
		} else console.log(`Retrying worker ${slot}.`);
	} else if (json) console.log(JSON.stringify({ workers }));
	else
		for (const worker of workers) {
			const next = worker.retryAt ? `  retry=${new Date(worker.retryAt).toISOString()}` : "";
			console.log(
				`${worker.slot}  ${worker.phase.padEnd(8)}  pid=${worker.pid ?? "-"}  restarts=${worker.restarts}  failures=${worker.failures}${next}`,
			);
		}
}

function lanAddresses(): string[] {
	const addresses: string[] = [];
	for (const list of Object.values(networkInterfaces())) {
		for (const address of list ?? [])
			if (address.family === "IPv4" && !address.internal) addresses.push(address.address);
	}
	return addresses;
}
