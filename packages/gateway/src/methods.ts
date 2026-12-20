/**
 * Protocol methods the gateway implements. Other methods answer `not_found`.
 */

import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type {
	GlobalEvent,
	MethodName,
	MethodParams,
	MethodResult,
	OnboardingState,
	ProjectPrefs,
} from "@argonium/shared";
import { isKnownThinkingLevel } from "@argonium/shared";
import { accessTo, isAdmin, roleOf } from "./access.ts";
import { agentInfo, agentsDirOf, DEFAULT_MAX_TURNS, deleteAgent, exportBuiltins, saveAgent } from "./agents.ts";
import type { AuthFlows } from "./auth.ts";
import { browserHandlers, type createBrowser } from "./browser.ts";
import { collaboration } from "./collaboration.ts";
import type { GatewayConfig } from "./config.ts";
import { type DeviceStore, OWNER_ID, validAccess } from "./devices.ts";
import type { Engine } from "./engine.ts";
import { chatRoot, checkProjectPath } from "./folderless.ts";
import { magpieHandlers } from "./magpie/handlers.ts";
import { ONBOARDING_VERSION, onboardingState } from "./onboarding.ts";
import { promptChange } from "./prompt.ts";
import { proxyStatus, validateProxy } from "./proxy.ts";
import { type ClientConnection, RequestError, type RequestHandler } from "./server.ts";
import { liveHandlers } from "./services/live.ts";
import { skydiveHandlers, skydivePlatform } from "./services/skydive.ts";
import { audioHandlers } from "./services/voice.ts";
import { type LoadedSession, SessionNotFound, type SessionRegistry, sessionIdOfPath } from "./sessions.ts";
import { clientSettings, settingsChange } from "./settings.ts";
import { GOAL_USAGE } from "./workflow-commands.ts";
import { GOAL } from "./workflow-state.ts";

export type Handlers = {
	[M in MethodName]?: (params: MethodParams<M>, client: ClientConnection) => Promise<MethodResult<M>> | MethodResult<M>;
};

/** Advertised and callable only on the Desktop's direct connection to its own gateway. */
export const DESKTOP_METHODS: MethodName[] = ["browser.status", "browser.launch", "browser.stop"];
if (skydivePlatform) DESKTOP_METHODS.push("skydive.offer");

/** Optional protocol features this gateway has. Everything else the clients hide or degrade. */
export const CAPABILITIES: string[] = [
	"aiServices",
	"network.proxy",
	"settings.prompt",
	"audio.live",
	"audio.transcribe",
	"permissions.scopes",
	"heartbeat",
	"devices",
	"users",
	"codex.process",
	"jobs.inspect",
	"subagents",
	"subagents.manage",
	"subagents.customize",
	"subagents.mention",
	"subagents.async",
	"providers.instances",
	"models.preferences",
	"models.maxThinking",
	"onboarding",
	"sessions.continue",
	"sessions.folderless",
	"sessions.undoEdits",
	"sessions.sendPending",
	"system.notifications",
	"interaction.ask",
	"planMode",
	"ui.extensions",
	"sessions.tree",
	"sessions.history",
	"sessions.contextBreakdown",
	"sessions.predictPrompt",
	"sessions.skills",
	"sessions.reloadResources",
	"projects.trust",
	"mcp",
];

interface Prefs {
	projects: Record<string, ProjectPrefs>;
	onboarding: OnboardingState;
}

/** Small gateway-wide preferences that are not conversation state: a JSON file next to the database. */
function openPrefs(config: GatewayConfig, newOwner: boolean) {
	const file = join(config.home, "prefs.json");
	const existing = existsSync(file);
	const stored: Partial<Prefs> = existing ? JSON.parse(readFileSync(file, "utf8")) : {};
	const prefs: Prefs = {
		...stored,
		projects: stored.projects ?? {},
		onboarding: onboardingState(stored.onboarding, !existing && newOwner),
	};
	const save = () => writeFileSync(file, JSON.stringify(prefs, null, "\t"), { mode: 0o600 });
	// Remember an unfinished first run even if the owner sets a name and then closes the app.
	if (!existing && newOwner) save();
	return { prefs, save };
}

export function createHandler(options: {
	config: GatewayConfig;
	engine: Engine;
	registry: SessionRegistry;
	devices: DeviceStore;
	auth: AuthFlows;
	browser?: ReturnType<typeof createBrowser>;
	/** Files, git, uploads and terminals (workspace/). */
	workspace: Handlers;
	connections: () => ClientConnection[];
	broadcast: (event: GlobalEvent) => void;
}): RequestHandler {
	const { config, engine, registry, devices, auth, broadcast } = options;
	/** The settings that name a model of this provider, each with how to stop it doing so. */
	const settingsNaming = (id: string): { label: string; clear: () => void }[] => {
		const { pi, argon } = engine.settings;
		const found: { label: string; clear: () => void }[] = [];
		if (pi.defaultModel?.provider === id || engine.settings.hasDefault(id))
			found.push({
				label: "Default model",
				clear: () => {
					if (pi.defaultModel?.provider === id) engine.settings.update({ pi: { defaultModel: undefined } });
				},
			});
		for (const [type, model] of Object.entries(argon.subagents?.models ?? {})) {
			if (model?.provider !== id) continue;
			found.push({
				label: `Subagent model: ${type}`,
				clear: () => {
					const { [type]: _gone, ...rest } = engine.settings.argon.subagents?.models ?? {};
					engine.settings.update({ argon: { subagents: { ...engine.settings.argon.subagents, models: rest } } });
				},
			});
		}
		for (const kind of engine.services.references(id)) {
			found.push({ label: `AI service: ${kind}`, clear: () => engine.services.forget(kind, id) });
		}
		return found;
	};
	// Saving or removing a provider ends in `models.refresh()`, whose listeners tell clients.
	const changeProviders = async (change: () => Promise<void>) => {
		try {
			await change();
		} catch (error) {
			throw new RequestError("bad_request", error instanceof Error ? error.message : String(error));
		}
		return {};
	};
	const { prefs, save } = openPrefs(config, !!devices.users.get(OWNER_ID)?.unnamed);
	const empty = {} as Record<string, never>;
	const ruleContext = (id?: string) => {
		const record = id === undefined ? undefined : engine.sessions()[id];
		if (id !== undefined && !record?.cwd) throw new RequestError("bad_request", "Unknown session");
		return record;
	};
	const permissionRules = (id?: string) => {
		const record = ruleContext(id);
		return {
			session: record?.grants ?? [],
			project: record && !record.folderless ? engine.settings.projectRules(record.cwd) : [],
			gateway: engine.settings.argon.permissions.rules,
		};
	};
	const settingsOf = () => engine.settings;
	const { resources } = engine;
	const syncResources = (cwd?: string) => {
		for (const [id, record] of Object.entries(engine.sessions())) {
			if (!record.deleted && !record.parent && (!cwd || record.cwd === cwd) && resources.has(id)) resources.sync(id);
		}
	};
	const resourceSession = async (id: string) => {
		const session = await registry.open(id);
		if (session.state.readOnly || engine.sessions()[id]?.parent)
			throw new RequestError("bad_request", "Cannot configure a subagent session.");
		return session;
	};
	const mcpConfig =
		<M extends Extract<MethodName, `mcp.config.${string}`>>(method: M) =>
		(params: MethodParams<M>): MethodResult<M> => {
			const cwd = "cwd" in params ? params.cwd : undefined;
			if (typeof cwd === "string") checkProjectPath(cwd, engine.sessions());
			const trusted = typeof cwd === "string" && resources.trust(cwd).status === "trusted";
			const result = resources.config.handle(method, params, trusted);
			if (method !== "mcp.config.get" && method !== "mcp.config.getText") {
				syncResources(cwd);
				broadcast({ type: "mcp_config_changed" });
			}
			return result as MethodResult<M>;
		};

	const attach = (client: ClientConnection, sessionId: string, paged?: boolean) => {
		client.attached.add(sessionId);
		if (paged === true) {
			client.paged ??= new Set();
			client.paged.add(sessionId);
		} else client.paged?.delete(sessionId);
	};
	const predicting = new WeakMap<
		ClientConnection,
		{ sessionId: string; replyId: string; controller: AbortController }
	>();
	const observed = new WeakSet<ClientConnection>();
	function cancelPrediction(client: ClientConnection, sessionId?: string, replyId?: string) {
		const active = predicting.get(client);
		if (!active || (sessionId && active.sessionId !== sessionId) || (replyId && active.replyId !== replyId)) return;
		predicting.delete(client);
		active.controller.abort();
	}

	const listAgents = (cwd: string | undefined, enabledOnly = false) => ({
		agents: engine.agentTypes(cwd, !enabledOnly).map(agentInfo),
		customize: engine.customAgents(),
		agentsDir: agentsDirOf(config.home),
		defaultMaxTurns: DEFAULT_MAX_TURNS,
	});
	const sharing = collaboration(engine, registry, devices.users, options.connections);
	const handlers: Handlers = {
		...sharing,
		...audioHandlers(engine.services),
		...liveHandlers(engine.services),
		...(config.desktopPipe && options.browser ? browserHandlers(options.browser) : {}),
		...(config.desktopPipe && skydivePlatform ? skydiveHandlers(engine.services) : {}),
		...magpieHandlers(engine.models.magpie, auth, broadcast),
		"aiServices.imageModels": async ({ source }) => ({ models: await engine.services.imageModels(source) }),
		"aiServices.list": async () => ({ services: await engine.services.list() }),
		"aiServices.save": async (change) => {
			await engine.services.save(change);
			broadcast({ type: "ai_services_changed" });
			return { services: await engine.services.list() };
		},
		"aiServices.check": async ({ kind, model: active }, client) => {
			if (!["search", "voice", "image"].includes(kind)) throw new RequestError("bad_request", "Invalid service.");
			const model = active ?? engine.settings.piFor(client.userId).defaultModel;
			await engine.services.target(
				kind,
				model ? { provider: model.provider, modelId: model.id } : engine.models.model,
				true,
			);
			return empty;
		},
		// ---- sessions ---------------------------------------------------------------------------------------------
		"sessions.list": async ({ includeEmptyId }) => ({ sessions: await registry.list(includeEmptyId) }),
		"sessions.create": async (params, client) => {
			let session: LoadedSession;
			if ("folderless" in params) {
				if (params.folderless !== true || "cwd" in params)
					throw new RequestError("bad_request", "A folderless session cannot specify a project.");
				const root = chatRoot(config.home, settingsOf().argon.folderlessRoot, engine.sessions());
				session = await registry.createFolderless(root, client.userId);
			} else {
				const cwd = params.cwd ?? config.defaultCwd;
				if (!existsSync(cwd) || !statSync(cwd).isDirectory())
					throw new RequestError("bad_request", `Not a directory: ${cwd}`);
				checkProjectPath(cwd, engine.sessions());
				session = await registry.create(cwd, client.userId);
			}
			attach(client, session.id, params.paged);
			return session.snapshot();
		},
		"sessions.open": async ({ sessionPath, paged }, client) => {
			const id = sessionIdOfPath(sessionPath);
			const session = paged === true ? await registry.open(id, true) : await registry.complete(id);
			attach(client, session.id, paged);
			return session.snapshot(paged === true);
		},
		"sessions.attach": async ({ sessionId, sinceSeq, paged }, client) => {
			const session = paged === true ? await registry.open(sessionId, true) : await registry.complete(sessionId);
			attach(client, session.id, paged);
			const events = sinceSeq === undefined ? undefined : session.replay(sinceSeq);
			return events ? { events } : { snapshot: session.snapshot(paged === true) };
		},
		"sessions.history": async ({ sessionId, cursor }, client) => {
			if (!client.paged?.has(sessionId) || !client.attached.has(sessionId))
				throw new RequestError("bad_request", "Attach to paged history first.");
			return (await registry.get(sessionId)).earlier(cursor);
		},
		"sessions.detach": ({ sessionId }, client) => {
			cancelPrediction(client, sessionId);
			client.attached.delete(sessionId);
			client.paged?.delete(sessionId);
			return empty;
		},
		"sessions.predictPrompt": async ({ sessionId, replyId }, client) => {
			if (!client.attached.has(sessionId)) return {};
			if (!observed.has(client)) {
				observed.add(client);
				client.onClose(() => cancelPrediction(client));
			}
			cancelPrediction(client);
			const controller = new AbortController();
			predicting.set(client, { sessionId, replyId, controller });
			try {
				const session = await registry.get(sessionId);
				return await engine.predictions.predict(session, replyId, controller.signal);
			} finally {
				if (predicting.get(client)?.controller === controller) predicting.delete(client);
			}
		},
		"sessions.cancelPrediction": ({ sessionId, replyId }, client) => {
			cancelPrediction(client, sessionId, replyId);
			return empty;
		},
		"sessions.prompt": async ({ sessionId, clientMessageId, text, images, streamingBehavior }, client) => ({
			disposition: await registry.prompt(
				sessionId,
				clientMessageId,
				text,
				streamingBehavior === "steer",
				settingsOf().pi.blockImages ? [] : images,
				client.userId,
			),
		}),
		"sessions.continue": async ({ sessionId, clientMessageId }) => ({
			disposition: await registry.continue(sessionId, clientMessageId),
		}),
		"sessions.editMessage": async ({ sessionId, itemId, text, clientMessageId }, client) => ({
			disposition: await registry.editMessage(sessionId, itemId, text, clientMessageId, client.userId),
		}),
		"sessions.fork": ({ sessionId, itemId }) => registry.fork(sessionId, itemId),
		"sessions.clone": ({ sessionId }) => registry.clone(sessionId),
		"sessions.getTree": ({ sessionId }) => registry.getTree(sessionId),
		"sessions.getContextBreakdown": ({ sessionId }) => registry.contextBreakdown(sessionId),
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
		"sessions.sendPending": async ({ sessionId, submissionId, runId }) => ({
			status: await registry.sendPending(sessionId, submissionId, runId),
		}),
		"sessions.clearQueue": ({ sessionId }) => registry.clearQueue(sessionId),
		"sessions.getImages": async ({ sessionId, toolCallId, itemId }) => ({
			images: await registry.images(sessionId, {
				...(toolCallId ? { toolCallId } : {}),
				...(itemId ? { itemId } : {}),
			}),
		}),
		"sessions.setThinkingLevel": async ({ sessionId, level }, client) => {
			if (!isKnownThinkingLevel(level)) throw new RequestError("bad_request", "Unknown thinking level");
			await registry.setThinkingLevel(sessionId, level, client.userId);
			return empty;
		},
		"sessions.permissionRules": ({ sessionId }) => permissionRules(sessionId),
		"sessions.revokePermission": async ({ sessionId, scope, rule }) => {
			const record = ruleContext(sessionId);
			if (!rule || typeof rule.tool !== "string" || (rule.command !== undefined && typeof rule.command !== "string"))
				throw new RequestError("bad_request", "Invalid permission rule");
			if (scope === "session" && sessionId && record) {
				const session = await registry.open(sessionId);
				await engine.changeSessionRule(sessionId, rule, false);
				session.setRecord(engine.sessions()[sessionId]!);
			} else if (scope === "project" && record && !record.folderless)
				engine.settings.changeRule(rule, false, record.cwd);
			else if (scope === "gateway") engine.settings.changeRule(rule, false);
			else throw new RequestError("bad_request", "Invalid permission scope");
			return permissionRules(sessionId);
		},
		"sessions.setPermissionMode": async ({ sessionId, mode }) => {
			if (!["read-only", "workspace-write", "full-access"].includes(mode))
				throw new RequestError("bad_request", "Invalid permission mode");
			await registry.setPermissionMode(sessionId, mode);
			return empty;
		},
		"sessions.abort": async ({ sessionId }) => {
			await registry.abort(sessionId);
			return empty;
		},
		"sessions.undoEdits": async ({ sessionId, editIds }) => {
			const result = (await registry.complete(sessionId)).undoEdits(editIds);
			if (result.restored.length)
				broadcast({ type: "fs_changed", directories: [...new Set(result.restored.map((path) => dirname(path)))] });
			return result;
		},
		"subagents.steer": async ({ sessionId, target, text, clientMessageId }) => ({
			disposition: await registry.steerSubagent(sessionId, target, text, clientMessageId),
		}),
		"subagents.background": async ({ sessionId, target }) => ({
			moved: await registry.backgroundSubagents(sessionId, target),
		}),
		"subagents.deliver": async ({ sessionId }) => ({ delivered: await registry.deliverSubagents(sessionId) }),
		"subagents.stop": async ({ sessionId, target }) => ({ stopped: await registry.stopSubagents(sessionId, target) }),
		"sessions.backgroundJob": ({ sessionId, jobId }) => {
			const job = engine.jobs.get(jobId);
			if (!job || job.sessionId !== sessionId) throw new RequestError("not_found", "No such job in this session.");
			return { moved: engine.jobs.requestBackground(jobId) };
		},
		"sessions.jobLog": ({ sessionId, jobId, offset }) => {
			if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0))
				throw new RequestError("bad_request", "Invalid byte offset.");
			const frame = engine.jobs.observe(jobId, sessionId, offset);
			if (!frame) throw new RequestError("not_found", "No such job in this session.");
			return frame;
		},
		"sessions.stopProcess": async ({ sessionId, processId }) => {
			await registry.stopProcess(sessionId, processId);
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
		"sessions.folderlessInfo": ({ sessionPath }) => registry.folderlessInfo(sessionIdOfPath(sessionPath)),
		"sessions.delete": ({ sessionPath, deleteFolder }) =>
			registry.remove(sessionIdOfPath(sessionPath), deleteFolder === true),
		"sessions.commands": async ({ sessionId }) => {
			const session = await registry.open(sessionId);
			if (session.state.readOnly) return { commands: [] };
			const skills = resources.state(sessionId).skills;
			return {
				commands: [
					{ name: "goal", description: GOAL_USAGE, source: "extension", origin: "builtin", completesArguments: true },
					...(settingsOf().pi.enableSkillCommands ? resources.skills.commands(skills) : []),
				],
			};
		},
		"sessions.setSkillEnabled": async ({ sessionId, path, enabled }) => {
			const session = await resourceSession(sessionId);
			if (typeof enabled !== "boolean" || !resources.state(sessionId).skills.some((s) => s.path === path))
				throw new RequestError("bad_request", "Unknown skill or invalid choice.");
			await registry.update(sessionId, (record) => {
				record.skillChoices ??= {};
				record.skillChoices[path] = enabled;
			});
			session.reloadResources();
			return empty;
		},
		"sessions.reloadResources": async ({ sessionId }) => {
			const session = await resourceSession(sessionId);
			resources.skills.invalidate();
			return session.reloadResources();
		},
		"sessions.mcpAction": async ({ sessionId, action, exposure, server }) => {
			await resourceSession(sessionId);
			if (action === "reconnect") return resources.reconnect(sessionId, server);
			const entry = resources.sync(sessionId).servers.find((s) => s.name === server);
			if (
				!entry ||
				!(
					action === "enable" ||
					action === "disable" ||
					(action === "exposure" && exposure && ["hidden", "deferred", "direct"].includes(exposure))
				)
			)
				throw new RequestError("bad_request", "Unknown MCP server or invalid action.");
			await registry.update(sessionId, (record) => {
				record.mcpChoices ??= {};
				record.mcpChoices[entry.key] ??= {};
				const choice = record.mcpChoices[entry.key]!;
				if (action === "exposure") choice.exposure = exposure;
				else choice.enabled = action === "enable";
			});
			resources.sync(sessionId);
			return {};
		},
		"mcp.config.get": mcpConfig("mcp.config.get"),
		"mcp.config.getText": mcpConfig("mcp.config.getText"),
		"mcp.config.setText": mcpConfig("mcp.config.setText"),
		"mcp.config.saveServer": mcpConfig("mcp.config.saveServer"),
		"mcp.config.removeServer": mcpConfig("mcp.config.removeServer"),
		"mcp.config.importServers": mcpConfig("mcp.config.importServers"),
		"mcp.config.setEnabled": mcpConfig("mcp.config.setEnabled"),
		"sessions.completeCommand": async ({ sessionId, name, argumentPrefix }) => {
			if (name !== "goal") return { items: [] };
			const session = await registry.open(sessionId);
			const goal = session.state.extensionStates?.[GOAL] as { status: string } | undefined;
			const actions = !goal
				? []
				: goal.status === "active"
					? ["pause", "complete", "clear"]
					: ["resume", "edit", ...(goal.status === "complete" ? [] : ["complete"]), "clear"];
			return { items: actions.filter((a) => a.startsWith(argumentPrefix)).map((value) => ({ value, label: value })) };
		},
		"interactions.respond": async ({ sessionId, interactionId, response }) => ({
			accepted: await registry.respond(sessionId, interactionId, response),
		}),

		// ---- devices ---------------------------------------------------------------------------------------------
		"devices.list": (_params, client) => ({
			devices: devices
				.list()
				.filter((d) => client.userId === OWNER_ID || devices.userOf(d) === client.userId)
				.map((device) => {
					const live = options.connections().find((connection) => connection.deviceId === device.id);
					return {
						id: device.id,
						name: device.name,
						createdAt: device.createdAt,
						...(device.lastSeenAt === undefined ? {} : { lastSeenAt: device.lastSeenAt }),
						userId: devices.userOf(device),
						...(client.deviceId === device.id ? { current: true } : {}),
						...(live ? { connected: live.via } : {}),
					};
				}),
		}),
		"devices.createPairing": ({ name, userId, newUser }, client) => {
			if (
				newUser !== undefined &&
				(!newUser ||
					typeof newUser.name !== "string" ||
					!newUser.name.trim() ||
					!validAccess(newUser) ||
					userId !== undefined)
			)
				throw new RequestError("bad_request", "Invalid invitation.");
			if (userId !== undefined && !devices.users.get(userId))
				throw new RequestError("not_found", `No such user: ${userId}`);
			return {
				// Without a word on whose it is, a new device is the asker's own.
				...devices.createPairing(name, newUser?.name.trim() ? { newUser } : { userId: userId ?? client.userId }),
				...(config.relay ? { relay: config.relay } : {}),
			};
		},
		"users.list": (_params, client) => {
			const all = devices.list();
			const live = new Set(options.connections().map((connection) => connection.userId));
			return {
				users: devices.users
					.list()
					.filter((u) => u.id === client.userId || isAdmin(devices.users.get(client.userId)))
					.map((user) => ({
						role: roleOf(user),
						id: user.id,
						name: user.name,
						createdAt: user.createdAt,
						deviceCount: all.filter((device) => devices.userOf(device) === user.id).length,
						...(live.has(user.id) ? { online: true } : {}),
						...(client.userId === user.id ? { current: true } : {}),
						...(user.id === OWNER_ID ? { owner: true } : {}),
						...(user.admin ? { admin: true } : {}),
						...(user.unnamed ? { needsSetup: true } : {}),
						projects: client.userId === OWNER_ID ? (user.projects ?? []) : [],
						...(client.userId === OWNER_ID ? { askProjects: user.askProjects ?? [] } : {}),
					})),
			};
		},
		"users.rename": ({ userId, name }) => {
			if (!name.trim()) throw new RequestError("bad_request", "A name is needed.");
			if (!devices.users.rename(userId, name)) throw new RequestError("not_found", `No such user: ${userId}`);
			return empty;
		},
		"users.update": ({ userId, admin, projects, askProjects }) => {
			if (userId === OWNER_ID || !validAccess({ admin, projects, askProjects }))
				throw new RequestError("bad_request", "Invalid role or project access.");
			if (!devices.users.update(userId, { admin, projects, askProjects }))
				throw new RequestError("not_found", `No such user: ${userId}`);
			return empty;
		},
		"users.remove": ({ userId }) => {
			if (userId === OWNER_ID) throw new RequestError("bad_request", "The owner cannot be removed.");
			if (!devices.removeUser(userId)) throw new RequestError("not_found", `No such user: ${userId}`);
			engine.settings.forgetUser(userId);
			return empty;
		},
		"devices.revoke": ({ deviceId }) => {
			if (!devices.revoke(deviceId)) throw new RequestError("not_found", `No such device: ${deviceId}`);
			return empty;
		},

		// ---- environment ------------------------------------------------------------------------------------------
		"models.list": () => ({ models: engine.models.list() }),
		"models.setDefaults": async (patch, client) => {
			const { defaultModel, defaultThinkingLevel } = patch;
			if (defaultModel && !engine.models.has({ provider: defaultModel.provider, modelId: defaultModel.id }))
				throw new RequestError("bad_request", "Unknown model");
			if (defaultThinkingLevel !== undefined && !isKnownThinkingLevel(defaultThinkingLevel))
				throw new RequestError("bad_request", "Unknown thinking level");
			engine.settings.saveDefaults(client.userId, patch);
			await registry.syncDrafts(client.userId);
			broadcast({ type: "model_defaults_changed" });
			return empty;
		},
		"sessions.setModel": async ({ sessionId, model, sessionOnly, thinkingLevel }, client) => {
			if (thinkingLevel !== undefined && !isKnownThinkingLevel(thinkingLevel))
				throw new RequestError("bad_request", "Unknown thinking level");
			const choice = { provider: model.provider, modelId: model.id };
			if (!engine.models.has(choice))
				throw new RequestError("bad_request", `Unknown model: ${model.provider}/${model.id}`);
			await registry.setModel(sessionId, choice, client.userId, sessionOnly, thinkingLevel);
			if (!sessionOnly) broadcast({ type: "model_defaults_changed" });
			return empty;
		},
		"projects.list": async () => {
			// Managed chat folders and child worktrees are not projects.
			const projects = new Map<string, ProjectPrefs>();
			for (const record of Object.values(engine.sessions())) {
				if (!record.deleted && !record.folderless && !record.parent) projects.set(record.cwd, { cwd: record.cwd });
			}
			for (const [cwd, stored] of Object.entries(prefs.projects)) projects.set(cwd, stored);
			return { projects: [...projects.values()] };
		},
		"projects.update": (params) => {
			checkProjectPath(params.cwd, engine.sessions());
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
			broadcast({ type: "onboarding_changed" });
			return { state: prefs.onboarding };
		},
		"projects.setTrust": ({ cwd, decision }) => {
			if (!cwd || !["trust", "deny", "trust_session", "deny_session"].includes(decision))
				throw new RequestError("bad_request", "Invalid trust decision.");
			checkProjectPath(cwd, engine.sessions());
			settingsOf().setResourceTrust(
				cwd,
				resources.config.projectFingerprint(cwd),
				decision.startsWith("trust"),
				decision.endsWith("_session"),
			);
			resources.skills.invalidate();
			syncResources();
			broadcast({ type: "mcp_config_changed" });
			return empty;
		},
		"settings.prompt.get": () => settingsOf().prompt,
		"settings.prompt.save": (params) => {
			const change = promptChange.safeParse(params);
			if (!change.success) throw new RequestError("bad_request", "Invalid prompt or length limit exceeded.");
			const saved = settingsOf().savePrompt(change.data.revision, change.data.overrides);
			if (!saved) throw new RequestError("conflict", "The prompt was changed by another client.");
			return saved;
		},
		"settings.get": ({ cwd }, client) => {
			const owner = client.userId === OWNER_ID;
			return {
				...clientSettings(settingsOf(), client.userId, owner),
				...(owner ? { proxyStatus: proxyStatus(settingsOf().argon.proxy, config.providerEnv) } : {}),
				...(cwd ? { argonProject: { mcpServers: settingsOf().mcpDefaults(cwd) } } : {}),
			};
		},
		"settings.updateArgonProject": ({ cwd, set, unset }) => {
			const defaults = set?.mcpServers;
			if (
				!cwd ||
				(!defaults && !unset?.includes("mcpServers")) ||
				(defaults &&
					(typeof defaults !== "object" ||
						Array.isArray(defaults) ||
						Object.values(defaults).some((enabled) => typeof enabled !== "boolean")))
			)
				throw new RequestError("bad_request", "Expected MCP server defaults.");
			checkProjectPath(cwd, engine.sessions());
			settingsOf().setMcpDefaults(cwd, defaults);
			broadcast({ type: "mcp_config_changed" });
			return empty;
		},
		"settings.update": async (params) => {
			if (!settingsChange.safeParse(params).success)
				throw new RequestError("bad_request", "Unsupported or invalid gateway setting.");
			const { pi, defaultPermissionMode } = params;
			let { argon } = params;
			if (argon?.proxy != null) {
				try {
					argon = { ...argon, proxy: validateProxy(argon.proxy) };
				} catch (error) {
					throw new RequestError("bad_request", (error as Error).message);
				}
			}
			if (argon?.folderlessRoot != null && argon.folderlessRoot !== "")
				chatRoot(config.home, argon.folderlessRoot, engine.sessions());
			if (defaultPermissionMode !== undefined) {
				const permissions = argon?.permissions === undefined ? engine.settings.argon.permissions : argon.permissions;
				argon = { ...argon, permissions: { defaultMode: defaultPermissionMode, rules: permissions?.rules ?? [] } };
			}
			engine.settings.update({ ...(pi ? { pi } : {}), ...(argon ? { argon } : {}) });
			if (argon?.permissions !== undefined || defaultPermissionMode) syncResources();
			await engine.recheckApprovals();
			// A new default permission mode shows in every session that follows it.
			await registry.refreshAll();
			if (pi && ("defaultModel" in pi || "defaultThinkingLevel" in pi)) await registry.syncDrafts();
			return empty;
		},
		"providers.list": async (_, client) => {
			const providers = await engine.models.providers();
			// Custom headers may contain credentials. Only administrators can edit connections.
			if (client.userId !== OWNER_ID) {
				for (const provider of providers) {
					delete provider.config;
					delete provider.accountLabel;
				}
			}
			return { providers };
		},
		"providers.types": () => ({ types: engine.models.types() }),
		"providers.add": async ({ type, provider }) => {
			let id = "";
			await changeProviders(async () => {
				id = await engine.models.add(type, provider);
			});
			return { id };
		},
		"providers.update": ({ id, provider }) => changeProviders(() => engine.models.update(id, provider)),
		"providers.setEnabled": ({ id, enabled }) => changeProviders(() => engine.models.setEnabled(id, enabled)),
		"providers.catalog": (params) => {
			try {
				return {
					models: "id" in params ? engine.models.catalog(params.id) : engine.models.catalogForType(params.type),
				};
			} catch (error) {
				throw new RequestError("not_found", error instanceof Error ? error.message : String(error));
			}
		},
		"providers.references": async ({ id }) => ({
			settings: settingsNaming(id).map((entry) => entry.label),
			sessions: await engine.sessionsUsingProvider(id),
		}),
		"providers.remove": async ({ id }) => {
			const naming = settingsNaming(id);
			const affectsServices = engine.services.references(id).length > 0;
			await changeProviders(() => engine.models.remove(id));
			// Nothing is left pointing at a provider that is gone: what named it falls back to what there is.
			for (const entry of naming) entry.clear();
			engine.settings.forgetProvider(id);
			if (affectsServices) broadcast({ type: "ai_services_changed" });
			broadcast({ type: "model_defaults_changed" });
			return { cleared: naming.map((entry) => entry.label) };
		},
		"providers.discoverModels": async ({ baseUrl, apiKey, providerId, api, headers }) => {
			try {
				return { models: await engine.models.discover(baseUrl, apiKey, providerId, api, headers) };
			} catch (error) {
				throw new RequestError("bad_request", error instanceof Error ? error.message : String(error));
			}
		},
		"auth.flows": () => ({ flows: auth.list() }),
		"auth.login": ({ providerId, type }) => {
			// Two providers of one type sign in on the same local port: one at a time.
			const kind = engine.models.typeOf(providerId);
			const other = auth
				.list()
				.find(
					(flow) =>
						flow.status === "running" &&
						flow.type === "oauth" &&
						type === "oauth" &&
						flow.providerId !== providerId &&
						engine.models.typeOf(flow.providerId) === kind,
				);
			if (other)
				throw new RequestError(
					"conflict",
					`Finish or cancel the sign-in of ${other.providerName} first: two of the same kind cannot run at once.`,
				);
			try {
				const magpie = engine.models.magpie;
				const plugin = magpie?.accounts.has(providerId) ? magpie.login(providerId) : undefined;
				if (plugin && type !== "api_key") throw new Error("Unknown plugin sign-in method");
				return { flowId: auth.start(providerId, type, plugin) };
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
			const magpie = engine.models.magpie;
			if (magpie?.accounts.has(providerId)) return changeProviders(() => magpie.signOut(providerId));
			await auth.logout(providerId);
			return empty;
		},
		// Types in a project's folder are listed with the project; a person's own are the gateway's (admin-only to change).
		"subagents.list": ({ cwd, enabledOnly }) => listAgents(cwd, enabledOnly),
		"subagents.setCustomize": async ({ enabled, cwd }) => {
			engine.settings.update({ argon: { subagents: { ...engine.settings.argon.subagents, customize: enabled } } });
			// The built-in types become files to edit; ones already there are left as they are.
			if (enabled) exportBuiltins(config.home);
			return listAgents(cwd);
		},
		"subagents.save": ({ preset, cwd }) => {
			if (!engine.customAgents()) throw new RequestError("conflict", "Custom subagents are turned off.");
			const agent = saveAgent(config.home, preset);
			return { agent: agentInfo(agent), agents: listAgents(cwd).agents };
		},
		"subagents.delete": ({ name, cwd }) => {
			if (!engine.customAgents()) throw new RequestError("conflict", "Custom subagents are turned off.");
			deleteAgent(config.home, name);
			return { agents: listAgents(cwd).agents };
		},
		"subagents.mention": ({ sessionId, target, text, clientMessageId }) =>
			registry.mentionSubagent(sessionId, target, text, clientMessageId),
		"extensions.call": async ({ sessionId, namespace, method, params }, client) => {
			if (!sessionId) throw new RequestError("bad_request", "A session is required.");
			return { result: await registry.extensionCall(sessionId, namespace, method, params, client.userId) };
		},
		...options.workspace,
	};

	return async (method, params, client) => {
		const handler = handlers[method] as ((params: unknown, client: ClientConnection) => unknown) | undefined;
		if (!handler) throw new RequestError("not_found", `Not supported by this gateway: ${method}`);
		const access = accessTo(devices.users.get(client.userId), method, (params ?? {}) as Record<string, unknown>, {
			deviceUser: (deviceId) => {
				const device = devices.get(deviceId);
				return device && devices.userOf(device);
			},
		});
		if (!access.allow)
			throw new RequestError(
				"forbidden",
				access.reason === "owner"
					? "Only the gateway creator can do this."
					: "Members can only access shared conversations.",
			);
		const target = (params as { sessionId?: unknown } | undefined)?.sessionId;
		const release = typeof target === "string" ? registry.hold(target) : undefined;
		try {
			return await handler(params, client);
		} catch (error) {
			if (error instanceof SessionNotFound) throw new RequestError("not_found", error.message);
			throw error;
		} finally {
			release?.();
		}
	};
}
