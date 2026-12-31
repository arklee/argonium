import type { MethodName, MethodResult, SharedConversation } from "@argonium/shared";
import type { GatewayConfig } from "../config.ts";
import { projectKey } from "../devices.ts";
import { canonical } from "../exec/policy.ts";
import { RequestError, type RequestHandler } from "../server.ts";
import type { executionConnection } from "./connection.ts";
import type { Refresh } from "./execution.ts";

type Peer = Pick<ReturnType<typeof executionConnection>, "handle" | "projectTarget" | "temporaryTrust" | "refresh">;
type Params = Record<string, unknown>;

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
	return typeof id === "string" ? Number(/^w([1-9]\d*)-c/.exec(id)?.[1] ?? 0) : 0;
}

/** Durable session ids are authoritative. The affinity map only places new conversations.
 * Reconstruct it from each complete private index, including drafts, before serving any client. */
export function projectPlacement(projects: string[][]) {
	const owners = new Map<string, number>();
	const sizes = projects.map(() => 0);
	function assign(path: string, slot: number) {
		owners.set(path, slot);
		sizes[slot] = sizes[slot]! + 1;
		return slot;
	}
	for (const [slot, paths] of projects.entries()) {
		for (const cwd of paths) {
			const path = projectKey(canonical(cwd));
			if (!owners.has(path)) assign(path, slot);
		}
	}
	return (cwd: string, primaryOnly = false) => {
		const path = projectKey(canonical(cwd));
		return owners.get(path) ?? assign(path, primaryOnly ? 0 : sizes.indexOf(Math.min(...sizes)));
	};
}

function refreshAfter(method: MethodName, params: Params): Refresh | undefined {
	if (method === "settings.update" || method === "sessions.revokePermission") return { kind: "settings" };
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
	place: (cwd: string, primaryOnly: boolean) => number,
	snapshot: () => Peer[],
	rememberTrust: (entries: Awaited<ReturnType<Peer["temporaryTrust"]>>) => void,
): RequestHandler {
	return async (method, raw, client) => {
		// Pin all parts of a call to one set of generations. A failed write is never resent on a replacement.
		const peers = snapshot();
		const primary = peers[0]!;
		const params = raw as Params;
		const all = <M extends MethodName>(name: M) =>
			Promise.all(peers.map((peer) => peer.handle(name, params, client) as Promise<MethodResult<M>>));
		switch (method) {
			case "sessions.list": {
				const sessions = (await all(method)).flatMap((result) => result.sessions);
				return { sessions: sessions.sort((a, b) => b.modifiedAt - a.modifiedAt) };
			}
			case "projects.list": {
				const byPath = new Map<string, MethodResult<"projects.list">["projects"][number]>();
				for (const { projects } of await all(method))
					for (const project of projects) if (!byPath.has(project.cwd)) byPath.set(project.cwd, project);
				return { projects: [...byPath.values()] };
			}
			case "providers.references": {
				const results = await all(method);
				return { settings: results[0]!.settings, sessions: results.reduce((n, item) => n + (item.sessions ?? 0), 0) };
			}
			case "collaboration.list": {
				// Workers already filtered this list against each user's project grants.
				const sessions = (await all(method)).flatMap((result) => result.sessions) as (SharedConversation & {
					modifiedAt: number;
				})[];
				return {
					sessions: sessions.sort((a, b) => b.modifiedAt - a.modifiedAt).map(({ modifiedAt: _, ...view }) => view),
				};
			}
			case "sessions.create": {
				if ("folderless" in params) return primary.handle(method, params, client);
				const cwd = params.cwd ?? config.defaultCwd;
				if (typeof cwd !== "string") throw new RequestError("bad_request", "Invalid project path");
				const target = await primary.projectTarget(cwd, client.userId);
				if (target === "denied")
					throw new RequestError("bad_request", "A project must be a directory outside managed chat folders.");
				const id = place(cwd, target === "primary");
				if (id !== 0 && target === "primary")
					throw new RequestError(
						"conflict",
						"This project runs on a worker without Magpie. Choose a different default model.",
					);
				return peers[id]!.handle(method, params, client);
			}
		}
		const slot = sessionSlot(method, params);
		const peer = peers[slot];
		if (!peer) throw new RequestError("not_found", "Unknown session worker");
		const result = await peer.handle(method, params, client);
		let change = refreshAfter(method, params);
		if (method === "projects.setTrust") {
			const entries = await primary.temporaryTrust();
			rememberTrust(entries);
			change = { kind: "trust", entries };
		}
		if (change) await Promise.all(peers.filter((other) => other !== peer).map((other) => other.refresh(change)));
		return result;
	};
}
