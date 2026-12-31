import { randomUUID } from "node:crypto";
import { statSync } from "node:fs";
import { homedir, hostname, platform } from "node:os";
import type { EnvironmentInfo, Notice, SessionEventEnvelope } from "@argonium/shared";
import { dependencies, version as gatewayVersion } from "../../package.json";
import { AuthFlows } from "../auth.ts";
import { type GatewayConfig, log } from "../config.ts";
import { projectKey, type UserStore } from "../devices.ts";
import { openEngine } from "../engine.ts";
import { canonical } from "../exec/policy.ts";
import { checkProjectPath, defaultChatRoot } from "../folderless.ts";
import { magpieCapabilities } from "../magpie/handlers.ts";
import { CAPABILITIES, createHandler } from "../methods.ts";
import type { GatewayServer } from "../server.ts";
import { SessionRegistry, sessionPathOf } from "../sessions.ts";
import type { TemporaryTrust } from "../settings.ts";
import { createWorkspace } from "../workspace/index.ts";
import { acquireStorageLock } from "./storage-lock.ts";
import { checkDatabase } from "./topology.ts";

export type ExecutionEndpoint = Pick<
	GatewayServer,
	"connections" | "broadcastGlobalEvent" | "broadcastSessionEvent"
> & { turnEnded?(cwd: string): void; fallbackChanged?(fallback: string): void };
export type Refresh =
	| { kind: "turnEnded"; cwd: string }
	| { kind: "settings" | "resources" | "defaults" | "providers" | "services" }
	| { kind: "trust"; entries: TemporaryTrust };
type Users = Pick<UserStore, "get" | "onChanged">;

/** Only the execution owner opens Durable and reconciles jobs. Hold the lock through the last flush. */
export async function openExecution(config: GatewayConfig, users: Users, endpoint: ExecutionEndpoint) {
	const release = await acquireStorageLock(config.shard?.storage ?? config.home);
	try {
		// A replacement may have waited for the previous process to release the Chord lock.
		if (config.shard?.existing) checkDatabase(config.shard.storage);
		const engine = await openEngine(config);
		try {
			const execution = await initialize(config, users, endpoint, engine);
			return {
				...execution,
				async close() {
					try {
						await execution.dispose();
					} finally {
						await engine.close().finally(release);
					}
				},
			};
		} catch (error) {
			await engine.close();
			throw error;
		}
	} catch (error) {
		await release();
		throw error;
	}
}

async function initialize(
	config: GatewayConfig,
	users: Users,
	endpoint: ExecutionEndpoint,
	engine: Awaited<ReturnType<typeof openEngine>>,
) {
	// A crash can land between deleting a user and receiving the updated directory.
	const reconcile = () => {
		try {
			engine.settings.retainUsers((id) => !!users.get(id));
		} catch (error) {
			log("Could not clean up removed user preferences", error);
		}
	};
	if (!config.shard?.slot) {
		reconcile();
		users.onChanged(reconcile);
	}
	const environment: EnvironmentInfo = {
		id: `gateway:${hostname()}`,
		name: config.name ?? hostname(),
		hostname: hostname(),
		platform: platform(),
		homeDir: homedir(),
		folderlessDefaultRoot: defaultChatRoot(config.home),
		argonVersion: gatewayVersion,
		piVersion: `durable-${dependencies["@earendil-works/pi-durable"]}`,
		sandbox: engine.sandbox.support,
	};

	// Session-list changes come in bursts (a prompt updates the index and the run state); tell clients once.
	let listTimer: ReturnType<typeof setTimeout> | undefined;
	const sessionsChanged = () => {
		listTimer ??= setTimeout(() => {
			listTimer = undefined;
			endpoint.broadcastGlobalEvent({ type: "sessions_changed" });
		}, 100);
	};

	// What a client turns into a system notification while its window is in the background: a session started or
	// finished working, or waits for an answer. Live only; a client that connects later reads the state instead.
	const work = new Map<string, string>();
	const notify = ({ sessionId, event }: SessionEventEnvelope) => {
		const target = { sessionId, sessionPath: sessionPathOf(sessionId) };
		const send = (notice: Notice) =>
			endpoint.broadcastGlobalEvent({ type: "system_notification", eventId: randomUUID(), notice });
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
			if (cwd && config.shard?.slot) endpoint.turnEnded?.(cwd);
			else if (cwd) workspace.turnEnded(cwd);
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
	const sessionListeners = new Set<Parameters<SessionRegistry["onEvent"]>[0]>();
	const registry = new SessionRegistry(
		engine,
		(envelope, previous) => {
			endpoint.broadcastSessionEvent(envelope, previous);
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
			endpoint.broadcastGlobalEvent({ type: "session_requested", fromSessionId, sessionPath }),
	);
	registry.onEvent = (listener) => {
		sessionListeners.add(listener);
		return () => void sessionListeners.delete(listener);
	};

	const auth = new AuthFlows(
		engine.models.models,
		(flow) => endpoint.broadcastGlobalEvent({ type: "auth_flow", flow }),
		() => engine.models.refresh(),
	);
	// A private key for comparing effective defaults. An empty key disallows a secondary
	// from substituting its own default for a plugin-only model when the primary is down.
	const fallback = () => {
		const model = engine.models.model;
		return engine.models.magpie?.accounts.has(model.provider) ? "" : JSON.stringify([model.provider, model.modelId]);
	};
	// Signing in or out, or editing a provider, changes what sessions may run with and what their model offers.
	engine.models.onChanged(() => {
		if (config.shard?.slot === 0) endpoint.fallbackChanged?.(fallback());
		if (!config.shard?.slot) endpoint.broadcastGlobalEvent({ type: "providers_changed" });
		void registry
			.refreshAll()
			.then(() => registry.syncDrafts())
			.catch((error) => log("Could not refresh session models", error));
	});
	const workspace = createWorkspace({
		home: config.home,
		workerSlot: config.shard?.slot,
		canWriteGit: (sessionId, repoRoot) => {
			const record = engine.sessions()[sessionId];
			if (!record || record.deleted || record.parent || record.folderless) return false;
			return [...new Set([record.cwd, repoRoot])].every((path) => {
				const { status } = engine.resources.trust(path);
				return status === "trusted" || status === "not_required";
			});
		},
		broadcast: (event) => endpoint.broadcastGlobalEvent(event),
		sessionCwd: async (sessionId) => {
			const record = engine.sessions()[sessionId];
			return record && !record.deleted ? record.cwd : undefined;
		},
	});

	const desktop =
		!config.shard?.slot && process.env.ARGONIUM_EXPERIMENTAL === "1" && config.desktopPipe
			? (await import("../desktop-automation.ts")).createAutomation(config.home, engine.services)
			: undefined;
	const handle = createHandler({
		config,
		engine,
		registry,
		users,
		auth,
		desktop: desktop?.handlers,
		workspace: workspace.handlers,
		connections: () => endpoint.connections(),
		broadcast: (event) => endpoint.broadcastGlobalEvent(event),
	});
	try {
		// Only publish readiness after the durable recovery scan and all listeners are installed.
		await registry.resumePending();
		engine.start();
		await registry.syncDrafts();
	} catch (error) {
		await dispose();
		throw error;
	}

	async function dispose() {
		if (listTimer) clearTimeout(listTimer);
		auth.dispose();
		await Promise.all([desktop?.dispose(), workspace.dispose()]);
		await registry.flush();
	}
	const { provider, modelId } = engine.models.model;
	const trim = setInterval(() => {
		const attached = new Set(endpoint.connections().flatMap((client) => [...client.attached]));
		void registry.trim(attached).catch((error) => log("Could not release idle sessions", error));
	}, 30_000);
	trim.unref();

	return {
		info: {
			databaseId: engine.databaseId,
			fallback: fallback(),
			model: `${provider}/${modelId}`,
			// Private bootstrap information, includes empty sessions omitted by sessions.list.
			managed:
				config.shard?.slot === 0
					? Object.values(engine.sessions())
							.filter((record) => !record.deleted && !record.parent && !!record.folderless)
							.map((record) => record.cwd)
					: [],
			projects: config.shard
				? [
						...new Set(
							Object.values(engine.sessions())
								.filter((record) => !record.deleted && !record.parent && !record.folderless)
								.map((record) => record.cwd),
						),
					]
				: [],
			environment,
			capabilities: [...CAPABILITIES, ...workspace.capabilities, ...(engine.models.magpie ? magpieCapabilities : [])],
			desktopMethods: desktop?.methods ?? [],
		},
		registry,
		handle,
		modifiedAt: (id: string) => engine.sessions()[id]?.modifiedAt ?? 0,
		projectTarget(cwd: string, userId: string, primaryFallback: string): "denied" | "primary" | "any" {
			try {
				checkProjectPath(cwd, engine.sessions());
				if (!statSync(cwd).isDirectory()) return "denied";
			} catch {
				return "denied";
			}
			if (config.shard?.slot) {
				// A secondary is only asked for a new conversation while zero is unavailable.
				// A stale placement or a missing plugin preference must not silently change models.
				const key = projectKey(canonical(cwd));
				if (
					!Object.values(engine.sessions()).some(
						(s) => !s.deleted && !s.folderless && !s.parent && projectKey(canonical(s.cwd)) === key,
					)
				)
					return "denied";
				const wanted = engine.settings.piFor(userId).defaultModel;
				if (wanted && !engine.models.has({ provider: wanted.provider, modelId: wanted.id })) return "primary";
				if (!wanted && (!primaryFallback || primaryFallback !== fallback())) return "primary";
				return "any";
			}
			// The plugin host and its active sign-ins belong to worker zero.
			return engine.models.magpie?.accounts.has(engine.defaultFor(userId).provider) ? "primary" : "any";
		},
		temporaryTrust: () => engine.settings.temporaryTrust?.() ?? [],
		async refresh(change: Refresh) {
			// Reflect committed changes without repeating the initiating RPC or its writes.
			if (change.kind === "turnEnded") return workspace.turnEnded(change.cwd);
			if (change.kind === "providers" || change.kind === "services") {
				engine.services.reload();
				if (change.kind === "providers") await engine.models.reload?.();
				return;
			}
			if (change.kind === "defaults") return registry.syncDrafts();
			if (change.kind === "trust") engine.settings.replaceTemporaryTrust?.(change.entries);
			if (change.kind === "settings") engine.syncCodemode();
			engine.resources.skills.invalidate();
			for (const [id, record] of Object.entries(engine.sessions())) {
				if (!record.deleted && !record.parent && engine.resources.has(id)) engine.resources.sync(id);
			}
			if (change.kind === "settings") {
				await engine.recheckApprovals();
				await registry.refreshAll();
				await registry.syncDrafts();
			}
		},

		async dispose() {
			clearInterval(trim);
			await dispose();
		},
	};
}

export type ExecutionInfo = Awaited<ReturnType<typeof openExecution>>["info"];
