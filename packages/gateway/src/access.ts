/** Trusted collaboration. Development access includes a terminal under the gateway OS account.
 * Members only receive a separate projection through collaboration.ts. */
import type { CollaborationRole, MethodName } from "@argonium/shared";
import { OWNER_ID, type User } from "./devices.ts";

export const roleOf = (user: User): CollaborationRole =>
	user.id === OWNER_ID ? "owner" : user.admin === true ? "admin" : "member";
export const isAdmin = (user: User | undefined) => !!user && roleOf(user) !== "member";
export const accessVersion = (user: User | undefined) =>
	user && JSON.stringify([roleOf(user), user.projects, user.askProjects]);

export type Access = { allow: true } | { allow: false; reason: "owner" | "member" };
const allow = { allow: true } as const;
const owner = { allow: false, reason: "owner" } as const;
const member = { allow: false, reason: "member" } as const;
const personal = new Set<string>([
	"users.list",
	"devices.list",
	"collaboration.list",
	"collaboration.read",
	"collaboration.ask",
	"collaboration.clear",
]);
const development = new Set<string>([
	"models.list",
	"models.setDefaults",
	"settings.get",
	"providers.list",
	"projects.list",
	"projects.update",
	"extensions.call",
	"tools.status",
	"subagents.list",
	"subagents.mention",
	"subagents.stop",
	"subagents.steer",
	"subagents.background",
	"subagents.deliver",
	"interactions.respond",
]);
export function accessTo(
	user: User | undefined,
	method: MethodName,
	params: Record<string, unknown>,
	lookup: { deviceUser(id: string): string | undefined },
): Access {
	if (!user) return member;
	if (roleOf(user) === "owner") return allow;
	if (personal.has(method)) return allow;
	if (method === "users.rename") return params.userId === user.id ? allow : owner;
	if (method === "devices.revoke") return lookup.deviceUser(String(params.deviceId)) === user.id ? allow : owner;
	if (method === "devices.createPairing")
		return params.newUser === undefined && (params.userId === undefined || params.userId === user.id) ? allow : owner;
	if (!isAdmin(user)) return member;
	if (method === "git.write") return owner;
	if (method === "sessions.revokePermission" && params.scope === "gateway") return owner;
	if (
		method === "interactions.respond" &&
		(params.response as { decision?: unknown } | undefined)?.decision === "allow_always"
	)
		return owner;
	if (development.has(method) || /^(sessions|terminal|fs|files|git|audio)\./.test(method)) return allow;
	return owner;
}
