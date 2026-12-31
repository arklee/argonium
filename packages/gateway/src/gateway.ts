/** Wires the parts together: engine, sessions, devices, protocol server. */

import { randomUUID } from "node:crypto";
import { homedir, hostname, platform } from "node:os";
import type { EnvironmentInfo, Notice, SessionEventEnvelope } from "@argonium/shared";
import { version as gatewayVersion } from "../package.json";
import { AuthFlows } from "./auth.ts";
import { type GatewayConfig, log } from "./config.ts";
import { DeviceStore } from "./devices.ts";
import { openEngine } from "./engine.ts";
import { defaultChatRoot } from "./folderless.ts";
import { magpieCapabilities } from "./magpie/handlers.ts";
import { CAPABILITIES, createHandler } from "./methods.ts";
import { connectRelay } from "./relay.ts";
import { createGatewayServer, type GatewayServer } from "./server.ts";
import { SessionRegistry, sessionPathOf } from "./sessions.ts";
import { createWorkspace } from "./workspace/index.ts";

export interface Gateway {
	config: GatewayConfig;
	model: string;
	server: GatewayServer;
	registry: SessionRegistry;
	devices: DeviceStore;
	close(): Promise<void>;
}

export async function startGateway(config: GatewayConfig): Promise<Gateway> {
	const engine = await openEngine(config);
	const devices = new DeviceStore(config.home);

	const environment: EnvironmentInfo = {
		id: `gateway:${hostname()}`,
		name: config.name ?? hostname(),
		hostname: hostname(),
		platform: platform(),
		homeDir: homedir(),
		folderlessDefaultRoot: defaultChatRoot(config.home),
		argonVersion: gatewayVersion,
		piVersion: "durable-1.10.0",
		sandbox: engine.sandbox.support,
	};

	let server: GatewayServer | undefined;
	// Session-list changes come in bursts (a prompt updates the index and the run state); tell clients once.
	let listTimer: ReturnType<typeof setTimeout> | undefined;
	const sessionsChanged = () => {
		listTimer ??= setTimeout(() => {
			listTimer = undefined;
			server?.broadcastGlobalEvent({ type: "sessions_changed" });
		}, 100);
	};

	// What a client turns into a system notification while its window is in the background: a session started or
	// finished working, or waits for an answer. Live only; a client that connects later reads the state instead.
	const work = new Map<string, string>();
	const notify = ({ sessionId, event }: SessionEventEnvelope) => {
		const target = { sessionId, sessionPath: sessionPathOf(sessionId) };
		const send = (notice: Notice) =>
			server?.broadcastGlobalEvent({ type: "system_notification", eventId: randomUUID(), notice });
		if (event.type === "run_started" && !work.has(sessionId)) {
			const workId = randomUUID();
			work.set(sessionId, workId);
			send({ ...target, kind: "work_started", workId });
		} else if (event.type === "run_settled") {
			const workId = work.get(sessionId);
			work.delete(sessionId);
			if (workId) {
				const result = event.aborted ? "stopped" : event.outcome === "error" ? "error" : "completed";
				send({ ...target, kind: "work_ended", workId, result });
			}
			const cwd = engine.sessions()[sessionId]?.cwd;
			if (cwd) workspace.turnEnded(cwd);
		} else if (event.type === "interaction_requested") {
			send({
				...target,
				kind: "input_requested",
				interactionId: event.interaction.id,
				inputKind: event.interaction.kind,
			});
		} else if (event.type === "interaction_resolved") {
			send({ ...target, kind: "input_resolved", interactionId: event.interactionId });
		}
	};

	engine.onSharingChanged(sessionsChanged);
	const sessionListeners = new Set<Parameters<Gateway["registry"]["onEvent"]>[0]>();
	const registry = new SessionRegistry(
		engine,
		(envelope, previous) => {
			server?.broadcastSessionEvent(envelope, previous);
			for (const listener of sessionListeners) listener(envelope);
			switch (envelope.event.type) {
				case "run_started":
				case "run_settled":
				case "interaction_requested":
				case "interaction_resolved":
				case "queue_updated":
				case "retry_started":
				case "retry_ended":
				case "reset":
					sessionsChanged();
			}
			notify(envelope);
		},
		sessionsChanged,
		(fromSessionId, sessionPath) =>
			server?.broadcastGlobalEvent({ type: "session_requested", fromSessionId, sessionPath }),
	);
	registry.onEvent = (listener) => {
		sessionListeners.add(listener);
		return () => void sessionListeners.delete(listener);
	};

	const auth = new AuthFlows(
		engine.models.models,
		(flow) => server?.broadcastGlobalEvent({ type: "auth_flow", flow }),
		() => engine.models.refresh(),
	);
	// Signing in or out, or editing a provider, changes what sessions may run with and what their model offers.
	engine.models.onChanged(() => {
		server?.broadcastGlobalEvent({ type: "providers_changed" });
		void registry
			.refreshAll()
			.then(() => registry.syncDrafts())
			.catch((error) => log("Could not refresh session models", error));
	});
	const workspace = createWorkspace({
		home: config.home,
		canWriteGit: (sessionId, repoRoot) => {
			const record = engine.sessions()[sessionId];
			if (!record || record.deleted || record.parent || record.folderless) return false;
			return [...new Set([record.cwd, repoRoot])].every((path) => {
				const { status } = engine.resources.trust(path);
				return status === "trusted" || status === "not_required";
			});
		},
		broadcast: (event) => server?.broadcastGlobalEvent(event),
		sessionCwd: async (sessionId) => {
			const record = engine.sessions()[sessionId];
			return record && !record.deleted ? record.cwd : undefined;
		},
	});

	const desktop =
		process.env.ARGONIUM_EXPERIMENTAL === "1" && config.desktopPipe
			? (await import("./desktop-automation.ts")).createAutomation(config.home, engine.services)
			: undefined;
	server = createGatewayServer({
		config,
		devices,
		environment,
		capabilities: [...CAPABILITIES, ...workspace.capabilities, ...(engine.models.magpie ? magpieCapabilities : [])],
		desktopMethods: desktop?.methods ?? [],
		handle: createHandler({
			config,
			engine,
			registry,
			devices,
			auth,
			desktop: desktop?.handlers,
			workspace: workspace.handlers,
			connections: () => server?.connections() ?? [],
			broadcast: (event) => server?.broadcastGlobalEvent(event),
		}),
	});

	// Listeners are in place: continue whatever the last process left unfinished.
	await registry.resumePending();
	engine.start();
	await registry.syncDrafts();
	await server.listen();
	const { provider, modelId } = engine.models.model;

	const running = server;
	const trim = setInterval(() => {
		const attached = new Set(running.connections().flatMap((client) => [...client.attached]));
		void registry.trim(attached).catch((error) => log("Could not release idle sessions", error));
	}, 30_000);
	trim.unref();
	const relay = config.relay ? connectRelay(config, devices, running) : undefined;
	return {
		config,
		model: `${provider}/${modelId}`,
		server: running,
		registry,
		devices,
		async close() {
			clearInterval(trim);
			if (listTimer) clearTimeout(listTimer);
			relay?.close();
			auth.dispose();
			await Promise.all([running.close(), desktop?.dispose()]);
			await workspace.dispose();
			await registry.flush();
			await engine.close();
		},
	};
}
