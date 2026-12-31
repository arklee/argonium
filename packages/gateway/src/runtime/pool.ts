import { statSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";
import { type MethodName, type MethodResult, type SharedConversation, sessionWorker } from "@argonium/shared";
import { type GatewayConfig, log } from "../config.ts";
import { projectKey } from "../devices.ts";
import { canonical } from "../exec/policy.ts";
import { defaultChatRoot } from "../folderless.ts";
import { RequestError, type RequestHandler } from "../server.ts";
import type { TemporaryTrust } from "../settings.ts";
import { resolveDisplayTarget } from "../workspace/path-target.ts";
import type { executionConnection } from "./connection.ts";
import type { Refresh } from "./execution.ts";

type Peer = Pick<ReturnType<typeof executionConnection>, "handle" | "projectTarget" | "temporaryTrust" | "refresh">;
type Params = Record<string, unknown>;
type ListMethod = "sessions.list" | "projects.list" | "collaboration.list";
type Summaries<M extends ListMethod> = { order: number; value: MethodResult<M> }[];

function unavailable() {
	return new RequestError("unavailable", "Execution worker is restarting");
}

// Only use fields the actual handler uses. A sessionId added to a configuration or path RPC cannot
// divert a global write or override the path. Subagent ids share their parent's prefix.
export function sessionSlot(method: MethodName, params: Params) {
	let id: unknown;
	switch (method) {
		case "sessions.open":
		case "sessions.setArchived":
		case "sessions.setPinned":
		case "sessions.delete":
		case "sessions.folderlessInfo":
			if (typeof params.sessionPath === "string") id = params.sessionPath.replace(/^argonium:/, "");
			break;
		case "fs.readFile":
			id = params.inlineImageSessionId;
			break;
		case "git.write":
		case "interactions.respond":
		case "extensions.call":
		case "subagents.mention":
		case "subagents.steer":
		case "subagents.stop":
		case "subagents.background":
		case "subagents.deliver":
		case "collaboration.ask":
		case "collaboration.clear":
		case "collaboration.read":
			id = params.sessionId;
			break;
		default:
			if (method.startsWith("sessions.") && method !== "sessions.create" && method !== "sessions.list")
				id = params.sessionId;
	}
	return typeof id === "string" ? sessionWorker(id) : 0;
}

// A pathname alone is insufficient during an outage: a project can be replaced by another
// directory or a symlink while the only worker that knows all managed chat directories is down.
function directoryId(path: string) {
	try {
		const stat = statSync(path, { bigint: true });
		if (stat.isDirectory()) return `${stat.dev}:${stat.ino}:${stat.birthtimeNs}`;
	} catch {
		// A project on a detached volume keeps its affinity, but cannot be used as an offline fallback.
	}
}

/** Durable session ids are authoritative. Reconstruct affinity from the complete private indexes,
 * including drafts. Never assign a new owner to an existing project during a partial outage. */
export function projectPlacement(projects: string[][], chats: string[] = []) {
	const owners = new Map<string, { slot: number; identity?: string }>();
	const managed = new Set(chats.map((path) => projectKey(canonical(path))));
	function inChat(path: string) {
		for (;;) {
			if (managed.has(path)) return true;
			const parent = dirname(path);
			if (parent === path) return false;
			path = parent;
		}
	}
	const sizes = projects.map(() => 0);
	function assign(path: string, slot: number) {
		const identity = slot && !inChat(path) ? directoryId(path) : undefined;
		owners.set(path, { slot, identity });
		sizes[slot] = sizes[slot]! + 1;
		return slot;
	}
	for (const [slot, paths] of projects.entries()) {
		for (const cwd of paths) {
			const path = projectKey(canonical(cwd));
			if (!owners.has(path)) assign(path, slot);
		}
	}
	return {
		protect(cwd: string) {
			managed.add(projectKey(canonical(cwd)));
		},
		place(cwd: string, primaryOnly = false, online?: boolean[]) {
			const path = projectKey(canonical(cwd));
			const owner = owners.get(path);
			if (owner) return owner.slot;
			if (primaryOnly) return assign(path, 0);
			const loads = sizes.map((size, i) => (online && !online[i] ? Infinity : size));
			if (!loads.some(Number.isFinite)) throw unavailable();
			return assign(path, loads.indexOf(Math.min(...loads)));
		},
		known(target: unknown, descendants = false) {
			if (typeof target !== "string" || !isAbsolute(target)) throw unavailable();
			let path = projectKey(canonical(target));
			if (inChat(path)) throw unavailable();
			for (;;) {
				const owner = owners.get(path);
				if (owner) {
					if (!owner.identity || directoryId(path) !== owner.identity) throw unavailable();
					return owner.slot;
				}
				const parent = dirname(path);
				if (!descendants || path === parent) throw unavailable();
				path = parent;
			}
		},
	};
}

// Only read-only operations on a known project can substitute its worker for the primary.
// Keep the path interpretation identical to the workspace handlers. Session images use sessionSlot.
function workspaceRead(method: MethodName, params: Params): unknown {
	switch (method) {
		case "fs.listDir":
		case "fs.downloadFile":
			return params.path;
		case "fs.search":
		case "fs.findFiles":
			return params.root;
		case "fs.readFile":
			if (params.inlineImageSessionId !== undefined || typeof params.target !== "string") return;
			return params.literal
				? params.target
				: resolveDisplayTarget(params.target, typeof params.cwd === "string" ? params.cwd : undefined).path;
		case "git.repositories":
			return params.cwd;
		case "git.status":
		case "git.diff":
		case "git.log":
		case "git.commitFiles":
		case "git.commitDiff":
			return params.repoRoot;
	}
}

function refreshAfter(method: MethodName, params: Params): Refresh | undefined {
	if (method === "settings.update" || (method === "sessions.revokePermission" && params.scope !== "session"))
		return { kind: "settings" };
	if (
		method === "models.setDefaults" ||
		method === "sessions.setThinkingLevel" ||
		(method === "sessions.setModel" && !params.sessionOnly)
	)
		return { kind: "defaults" };
	if (method === "aiServices.save") return { kind: "services" };
	if (["providers.add", "providers.remove", "providers.update", "providers.setEnabled", "auth.logout"].includes(method))
		return { kind: "providers" };
	if (
		method === "settings.updateArgonProject" ||
		(method.startsWith("mcp.config.") && method !== "mcp.config.get" && method !== "mcp.config.getText")
	)
		return { kind: "resources" };
}

export function poolRouter(
	config: GatewayConfig,
	placement: ReturnType<typeof projectPlacement>,
	snapshot: () => (Peer | undefined)[],
	rememberTrust: (entries: TemporaryTrust) => void,
	primaryFallback: () => string = () => "",
): RequestHandler {
	placement.protect(defaultChatRoot(config.home));
	// Only developers can read these two indexes. Never retain a member's authorized view.
	const sessionsBySlot: Summaries<"sessions.list"> = [];
	const projectsBySlot: Summaries<"projects.list"> = [];
	let order = 0;
	let trust: TemporaryTrust = config.shard?.trust ?? [];
	let trustQueue: Promise<unknown> = Promise.resolve();

	async function refresh(method: MethodName, change: Refresh, except?: number) {
		// The original write may have committed. Don't encourage a client to repeat it on a refresh failure.
		await Promise.all(
			snapshot().map(async (peer, index) => {
				if (!peer || except === index) return;
				try {
					await peer.refresh(change);
				} catch (error) {
					log(`Worker ${index} refresh failed after ${method}`, error);
				}
			}),
		);
	}

	return async (method, raw, client) => {
		// Pin the original request to one set of generations. Never resend a write on a replacement.
		const peers = snapshot().slice();
		const params = raw as Params;
		async function onSlot<T>(slot: number, run: (peer: Peer) => Promise<T>) {
			if (slot >= peers.length) throw new RequestError("not_found", "Unknown session worker");
			const peer = peers[slot];
			if (!peer || snapshot()[slot] !== peer) throw unavailable();
			let result: T;
			try {
				result = await run(peer);
			} catch (error) {
				if (snapshot()[slot] !== peer) throw unavailable();
				throw error;
			}
			if (snapshot()[slot] !== peer) throw unavailable();
			return result;
		}
		const dispatch = (slot: number) => onSlot(slot, (peer) => peer.handle(method, params, client));

		async function list<M extends ListMethod>(name: M, cache?: Summaries<M>) {
			const complete = name !== "sessions.list" || (params.includeEmptyId === undefined && params.cwd === undefined);
			const read = async (peer?: Peer) => {
				if (!peer) return;
				// Order individual reads, including re-reads on a replacement, before awaiting the reply.
				const started = ++order;
				const value = (await peer.handle(name, params, client)) as MethodResult<M>;
				return { order: started, value };
			};
			const pending = peers.map(read);
			for (;;) {
				const results = await Promise.allSettled(pending);
				// A peer can go away after its reply, while another worker is still reading.
				// Only these side-effect-free queries may read again on the replacement.
				const current = snapshot();
				let changed = false;
				for (const [slot, peer] of current.entries()) {
					if (peers[slot] === peer) continue;
					peers[slot] = peer;
					pending[slot] = read(peer);
					changed = true;
				}
				if (changed) continue;
				const views: MethodResult<M>[] = [];
				for (const [slot, result] of results.entries()) {
					if (
						result.status === "rejected" &&
						!(result.reason instanceof RequestError && result.reason.code === "unavailable")
					)
						throw result.reason;
					const previous = cache?.[slot];
					let summary = result.status === "fulfilled" ? result.value : undefined;
					if (cache && summary && complete) {
						if (previous && previous.order > summary.order) summary = previous;
						else cache[slot] = summary;
					}
					summary ??= previous;
					if (summary) views.push(summary.value);
				}
				return views;
			}
		}
		if (!peers[0]) {
			if (method === "models.list") {
				const online = peers.findIndex(Boolean);
				if (online < 0) throw unavailable();
				return dispatch(online);
			}
			const path = workspaceRead(method, params);
			if (path !== undefined) return dispatch(placement.known(path, true));
		}
		switch (method) {
			case "sessions.list": {
				const sessions = (await list(method, sessionsBySlot)).flatMap((result) => result.sessions);
				return { sessions: sessions.sort((a, b) => b.modifiedAt - a.modifiedAt) };
			}
			case "projects.list": {
				const byPath = new Map<string, MethodResult<"projects.list">["projects"][number]>();
				for (const { projects } of await list(method, projectsBySlot))
					for (const project of projects) if (!byPath.has(project.cwd)) byPath.set(project.cwd, project);
				return { projects: [...byPath.values()] };
			}
			case "providers.references": {
				if (peers.includes(undefined)) throw unavailable();
				const results = (await Promise.all(
					peers.map((_, slot) => dispatch(slot)),
				)) as MethodResult<"providers.references">[];
				if (snapshot().some((peer, slot) => peer !== peers[slot])) throw unavailable();
				return { settings: results[0]!.settings, sessions: results.reduce((n, item) => n + (item.sessions ?? 0), 0) };
			}
			case "collaboration.list": {
				// Workers already filtered this list against each user's project grants.
				const sessions = (await list(method)).flatMap((result) => result.sessions) as (SharedConversation & {
					modifiedAt: number;
				})[];
				return {
					sessions: sessions.sort((a, b) => b.modifiedAt - a.modifiedAt).map(({ modifiedAt: _, ...view }) => view),
				};
			}
			case "sessions.create": {
				if ("folderless" in params) {
					const created = (await dispatch(0)) as MethodResult<"sessions.create">;
					placement.protect(created.state.cwd);
					return created;
				}
				const cwd = params.cwd ?? config.defaultCwd;
				if (typeof cwd !== "string") throw new RequestError("bad_request", "Invalid project path");
				if (!peers[0]) {
					const owner = placement.known(cwd);
					const target = await onSlot(owner, (peer) => peer.projectTarget(cwd, client.userId, primaryFallback()));
					if (target !== "any" || placement.known(cwd) !== owner) throw unavailable();
					return dispatch(owner);
				}
				const target = await onSlot(0, (primary) => primary.projectTarget(cwd, client.userId));
				if (snapshot()[0] !== peers[0]) throw unavailable();
				if (target === "denied")
					throw new RequestError("bad_request", "A project must be a directory outside managed chat folders.");
				const id = placement.place(cwd, target === "primary", peers.map(Boolean));
				if (id !== 0 && target === "primary")
					throw new RequestError(
						"conflict",
						"This project runs on a worker without Magpie. Choose a different default model.",
					);
				return dispatch(id);
			}
		}
		const slot = sessionSlot(method, params);
		const change = refreshAfter(method, params);
		if ((change || method === "projects.setTrust") && peers.includes(undefined)) throw unavailable();
		if (method === "projects.setTrust") {
			// Serialize the write, readback and fan-out so an older reply cannot restore a revoked grant.
			const update = trustQueue.then(async () => {
				if (snapshot().some((peer, index) => peer !== peers[index])) throw unavailable();
				if (typeof params.cwd !== "string" || !params.cwd)
					throw new RequestError("bad_request", "Invalid project path");
				const key = projectKey(canonical(params.cwd));
				const decisions = new Map(trust);
				const previous = decisions.get(key);
				const denying = params.decision === "deny" || params.decision === "deny_session";
				if (previous?.allow && denying) {
					// The primary may die after persisting a denial but before sending its new snapshot.
					// Fail closed even if an earlier permanent grant also exists for this fingerprint.
					decisions.set(key, { ...previous, allow: false });
					trust = [...decisions];
					rememberTrust(trust);
				}
				let confirmed = false;
				try {
					const result = await dispatch(0);
					const entries = await onSlot(0, (primary) => primary.temporaryTrust());
					// A failed refresh may have left other grants stale on the primary.
					const decision = new Map(entries).get(key);
					if (denying && decision?.allow) throw new RequestError("conflict", "Project access is still granted.");
					if (decision) decisions.set(key, decision);
					else decisions.delete(key);
					trust = [...decisions];
					rememberTrust(trust);
					confirmed = true;
					return result;
				} finally {
					await refresh(method, { kind: "trust", entries: trust }, confirmed ? 0 : undefined);
				}
			});
			trustQueue = update.catch(() => {});
			return update;
		}
		const result = await dispatch(slot);
		if (change) await refresh(method, change, slot);
		return result;
	};
}
