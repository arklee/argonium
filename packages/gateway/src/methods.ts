/**
 * Protocol methods the gateway implements. The protocol is Argon's, so its clients run unchanged; methods that are
 * not here answer `not_found`, and the capability list tells clients which optional features to hide.
 */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
	GlobalEvent,
	MethodName,
	MethodParams,
	MethodResult,
	OnboardingState,
	ProjectPrefs,
} from "@argonium/shared";
import type { AuthFlows } from "./auth.ts";
import type { GatewayConfig } from "./config.ts";
import type { DeviceStore } from "./devices.ts";
import type { Engine } from "./engine.ts";
import { type ClientConnection, RequestError, type RequestHandler } from "./server.ts";
import { SessionNotFound, type SessionRegistry, sessionIdOfPath } from "./sessions.ts";

export type Handlers = {
	[M in MethodName]?: (params: MethodParams<M>, client: ClientConnection) => Promise<MethodResult<M>> | MethodResult<M>;
};

/** Optional protocol features this gateway has. Everything else the clients hide or degrade. */
export const CAPABILITIES: string[] = [
	"heartbeat",
	"devices",
	"onboarding",
	"sessions.continue",
	"system.notifications",
	"interaction.ask",
	"planMode",
	"sessions.tree",
];

const ONBOARDING_VERSION = 1;

interface Prefs {
	projects: Record<string, ProjectPrefs>;
	onboarding: OnboardingState;
}

/** Small gateway-wide preferences that are not conversation state: a JSON file next to the database. */
function openPrefs(config: GatewayConfig) {
	const file = join(config.home, "prefs.json");
	const prefs: Prefs = existsSync(file)
		? (JSON.parse(readFileSync(file, "utf8")) as Prefs)
		: { projects: {}, onboarding: { version: ONBOARDING_VERSION, completedSteps: [], done: true } };
	return { prefs, save: () => writeFileSync(file, JSON.stringify(prefs, null, "\t"), { mode: 0o600 }) };
}

export function createHandler(options: {
	config: GatewayConfig;
	engine: Engine;
	registry: SessionRegistry;
	devices: DeviceStore;
	auth: AuthFlows;
	/** Files, git, uploads and terminals (workspace/). */
	workspace: Handlers;
	connections: () => ClientConnection[];
	broadcast: (event: GlobalEvent) => void;
}): RequestHandler {
	const { config, engine, registry, devices, auth, broadcast } = options;
	// Saving or removing a provider ends in `models.refresh()`, whose listeners tell clients.
	const changeProviders = async (change: () => Promise<void>) => {
		try {
			await change();
		} catch (error) {
			throw new RequestError("bad_request", error instanceof Error ? error.message : String(error));
		}
		return {};
	};
	const { prefs, save } = openPrefs(config);
	const empty = {} as Record<string, never>;
	const settingsOf = () => engine.settings;

	const attach = (client: ClientConnection, sessionId: string) => void client.attached.add(sessionId);

	const handlers: Handlers = {
		// ---- sessions ---------------------------------------------------------------------------------------------
		"sessions.list": async ({ includeEmptyId }) => ({ sessions: await registry.list(includeEmptyId) }),
		"sessions.create": async (params, client) => {
			const cwd = "cwd" in params ? params.cwd : config.defaultCwd;
			if (!existsSync(cwd) || !statSync(cwd).isDirectory())
				throw new RequestError("bad_request", `Not a directory: ${cwd}`);
			const session = await registry.create(cwd);
			attach(client, session.id);
			return session.snapshot();
		},
		"sessions.open": async ({ sessionPath }, client) => {
			const session = await registry.open(sessionIdOfPath(sessionPath));
			attach(client, session.id);
			return session.snapshot();
		},
		"sessions.attach": async ({ sessionId, sinceSeq }, client) => {
			const session = await registry.get(sessionId);
			attach(client, session.id);
			const events = sinceSeq === undefined ? undefined : session.replay(sinceSeq);
			return events ? { events } : { snapshot: session.snapshot() };
		},
		"sessions.detach": ({ sessionId }, client) => {
			client.attached.delete(sessionId);
			return empty;
		},
		"sessions.prompt": async ({ sessionId, clientMessageId, text, images, streamingBehavior }) => ({
			disposition: await registry.prompt(
				sessionId,
				clientMessageId,
				text,
				streamingBehavior === "steer",
				settingsOf().pi.blockImages ? [] : images,
			),
		}),
		"sessions.continue": async ({ sessionId, clientMessageId }) => ({
			disposition: await registry.continue(sessionId, clientMessageId),
		}),
		"sessions.editMessage": async ({ sessionId, itemId, text, clientMessageId }) => ({
			disposition: await registry.editMessage(sessionId, itemId, text, clientMessageId),
		}),
		"sessions.fork": ({ sessionId, itemId }) => registry.fork(sessionId, itemId),
		"sessions.clone": ({ sessionId }) => registry.clone(sessionId),
		"sessions.getTree": ({ sessionId }) => registry.getTree(sessionId),
		"sessions.navigateTree": ({ sessionId, targetId, toLatestLeaf }) =>
			registry.navigateTree(sessionId, targetId, toLatestLeaf === true),
		"sessions.setEntryLabel": async ({ sessionId, entryId, label }) => {
			await registry.setEntryLabel(sessionId, entryId, label);
			return empty;
		},
		"sessions.setPlanMode": async ({ sessionId, active }) => {
			await registry.setPlanMode(sessionId, active);
			return empty;
		},
		"sessions.switchBranch": async ({ sessionId, itemId, direction }) => {
			await registry.switchBranch(sessionId, itemId, direction);
			return empty;
		},
		"sessions.compact": async ({ sessionId, customInstructions }) => {
			await registry.compact(sessionId, customInstructions);
			return empty;
		},
		"sessions.clearQueue": ({ sessionId }) => registry.clearQueue(sessionId),
		"sessions.getImages": async ({ sessionId, toolCallId, itemId }) => ({
			images: await registry.images(sessionId, {
				...(toolCallId ? { toolCallId } : {}),
				...(itemId ? { itemId } : {}),
			}),
		}),
		"sessions.setThinkingLevel": async ({ sessionId, level }) => {
			await registry.setThinkingLevel(sessionId, level);
			return empty;
		},
		"sessions.setPermissionMode": async ({ sessionId, mode }) => {
			await registry.setPermissionMode(sessionId, mode);
			return empty;
		},
		"sessions.abort": async ({ sessionId }) => {
			await registry.abort(sessionId);
			return empty;
		},
		"sessions.rename": async ({ sessionId, name }) => {
			await registry.update(sessionId, (record) => {
				record.name = name;
				// A name the user set, or cleared, is theirs: no title is made up afterwards.
				record.autoNamed = true;
			});
			return empty;
		},
		"sessions.setArchived": async ({ sessionPath, archived }) => {
			await registry.update(sessionIdOfPath(sessionPath), (record) => {
				record.archived = archived;
			});
			return empty;
		},
		"sessions.setPinned": async ({ sessionPath, pinned }) => {
			await registry.update(sessionIdOfPath(sessionPath), (record) => {
				if (pinned) record.pinnedAt = Date.now();
				else delete record.pinnedAt;
			});
			return empty;
		},
		"sessions.delete": async ({ sessionPath }) => {
			await registry.remove(sessionIdOfPath(sessionPath));
			return empty;
		},
		// The client runs /compact, /name and /new itself; there are no other commands until extensions exist.
		"sessions.commands": () => ({ commands: [] }),
		"sessions.completeCommand": () => ({ items: [] }),
		// Diagnostics are read from the conversation each time, and sessions stay loaded: nothing to do for either.
		"sessions.clearDiagnostics": () => empty,
		"sessions.unload": () => empty,
		"sessions.reportEditorText": () => empty,
		"interactions.respond": async ({ sessionId, interactionId, response }) => ({
			accepted: await registry.respond(sessionId, interactionId, response),
		}),

		// ---- devices ---------------------------------------------------------------------------------------------
		"devices.list": (_params, client) => ({
			devices: devices.list().map((device) => {
				const live = options.connections().find((connection) => connection.deviceId === device.id);
				return {
					id: device.id,
					name: device.name,
					createdAt: device.createdAt,
					...(device.lastSeenAt === undefined ? {} : { lastSeenAt: device.lastSeenAt }),
					...(client.deviceId === device.id ? { current: true } : {}),
					...(live ? { connected: live.via } : {}),
				};
			}),
		}),
		"devices.createPairing": ({ name }) => ({
			...devices.createPairing(name),
			...(config.relay ? { relay: config.relay } : {}),
		}),
		"devices.revoke": ({ deviceId }) => {
			if (!devices.revoke(deviceId)) throw new RequestError("not_found", `No such device: ${deviceId}`);
			return empty;
		},

		// ---- environment ------------------------------------------------------------------------------------------
		"models.list": () => ({ models: engine.models.list() }),
		"sessions.setModel": async ({ sessionId, model }) => {
			const choice = { provider: model.provider, modelId: model.id };
			if (!engine.models.has(choice))
				throw new RequestError("bad_request", `Unknown model: ${model.provider}/${model.id}`);
			await registry.setModel(sessionId, choice);
			return empty;
		},
		"projects.list": async () => {
			// Every directory a session ran in is a project, plus the ones added by hand.
			const projects = new Map<string, ProjectPrefs>();
			for (const record of Object.values(engine.sessions())) {
				if (!record.deleted) projects.set(record.cwd, { cwd: record.cwd });
			}
			for (const [cwd, stored] of Object.entries(prefs.projects)) projects.set(cwd, stored);
			return { projects: [...projects.values()] };
		},
		"projects.update": (params) => {
			prefs.projects[params.cwd] = { ...prefs.projects[params.cwd], ...params };
			save();
			broadcast({ type: "projects_changed" });
			return empty;
		},
		"onboarding.get": () => ({ state: prefs.onboarding, currentVersion: ONBOARDING_VERSION }),
		"onboarding.update": ({ completeSteps, done, reset }) => {
			if (reset) prefs.onboarding = { version: ONBOARDING_VERSION, completedSteps: [], done: false };
			if (completeSteps)
				prefs.onboarding.completedSteps = [...new Set([...prefs.onboarding.completedSteps, ...completeSteps])];
			if (done !== undefined) prefs.onboarding.done = done;
			save();
			return { state: prefs.onboarding };
		},
		// Every project is trusted: the gateway loads nothing from a project but its instruction files.
		"projects.setTrust": () => empty,
		"settings.get": () => ({ pi: settingsOf().pi, resources: [], argon: settingsOf().argon }),
		"settings.update": async ({ pi, argon }) => {
			engine.settings.update({ ...(pi ? { pi } : {}), ...(argon ? { argon } : {}) });
			// A new default permission mode shows in every session that follows it.
			await registry.refreshAll();
			return empty;
		},
		"providers.list": async () => ({ providers: await engine.models.providers() }),
		"providers.save": ({ id, config: provider, create }) =>
			changeProviders(() => engine.models.save(id, provider, create)),
		"providers.remove": ({ id }) => changeProviders(() => engine.models.remove(id)),
		"providers.discoverModels": async ({ baseUrl, apiKey, providerId }) => {
			try {
				return { models: await engine.models.discover(baseUrl, apiKey, providerId) };
			} catch (error) {
				throw new RequestError("bad_request", error instanceof Error ? error.message : String(error));
			}
		},
		"auth.flows": () => ({ flows: auth.list() }),
		"auth.login": ({ providerId, type }) => {
			try {
				return { flowId: auth.start(providerId, type) };
			} catch (error) {
				throw new RequestError("not_found", error instanceof Error ? error.message : String(error));
			}
		},
		"auth.respond": ({ flowId, promptId, value }) => ({ accepted: auth.respond(flowId, promptId, value) }),
		"auth.cancel": ({ flowId }) => {
			auth.cancel(flowId);
			return empty;
		},
		"auth.logout": async ({ providerId }) => {
			await auth.logout(providerId);
			return empty;
		},
		"subagents.list": () => ({ agents: [] }),
		"extensions.globalUi": () => ({ clients: {}, states: {} }),
		...options.workspace,
	};

	return async (method, params, client) => {
		const handler = handlers[method] as ((params: unknown, client: ClientConnection) => unknown) | undefined;
		if (!handler) throw new RequestError("not_found", `Not supported by this gateway: ${method}`);
		try {
			return await handler(params, client);
		} catch (error) {
			if (error instanceof SessionNotFound) throw new RequestError("not_found", error.message);
			throw error;
		}
	};
}
