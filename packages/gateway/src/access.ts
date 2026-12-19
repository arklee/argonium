/**
 * Who may call what. Administrators may do everything. Anyone else works in the projects they were given and can
 * only look at the rest: read sessions, files and changes there, but not ask, answer, edit or run anything.
 *
 * This keeps people out of each other's way; it is not a security boundary. A person who can work in one project
 * can have the agent run commands as the gateway's own account, which reaches every folder that account can.
 */

import { sep } from "node:path";
import type { MethodName } from "@argonium/shared";
import { OWNER_ID, type User } from "./devices.ts";

/** Nothing here changes anything that matters to someone else. */
const READ = new Set<string>([
	"sessions.list",
	"sessions.open",
	"sessions.attach",
	"sessions.detach",
	"sessions.getTree",
	"sessions.getContextBreakdown",
	"sessions.getImages",
	"sessions.commands",
	"sessions.completeCommand",
	"sessions.completeFile",
	"sessions.reportEditorText",
	"devices.list",
	"users.list",
	"models.list",
	"models.setDefaults",
	"projects.list",
	"onboarding.get",
	"onboarding.update",
	"settings.get",
	"providers.list",
	"auth.flows",
	"subagents.list",
	"extensions.globalUi",
	"fs.listDir",
	"fs.places",
	"fs.findFiles",
	"fs.search",
	"fs.readFile",
	"fs.downloadFile",
	"tools.status",
	"git.repositories",
	"git.status",
	"git.diff",
	"git.log",
	"git.commitFiles",
	"git.commitDiff",
	"terminal.list",
	"terminal.attach",
	"terminal.detach",
	// Attachments land in the gateway's own upload folder, and are of use only with a message.
	"files.upload",
	"files.uploadBegin",
	"files.uploadChunk",
	"files.uploadCommit",
	"files.uploadAbort",
]);

/** Changes in a folder: the caller needs the project that holds it. Each names the parameters that are paths. */
const BY_PATH: Record<string, readonly string[]> = {
	"sessions.create": ["cwd"],
	"terminal.create": ["cwd"],
	"fs.writeFile": ["path"],
	"fs.createFile": ["path"],
	"fs.createDir": ["path"],
	"fs.delete": ["path"],
	"fs.rename": ["from", "to"],
	"fs.copy": ["to"],
};

const BY_TERMINAL = new Set<string>(["terminal.write", "terminal.resize", "terminal.close", "terminal.rename"]);

export type Access =
	{ allow: true } | { allow: false; reason: "admin" } | { allow: false; reason: "project"; folder: string };

export const isAdmin = (user: User | undefined) => user?.admin === true;

/** Whether `user` may work in `folder`: an administrator, or the folder is inside one of their projects. */
export function canWorkIn(user: User | undefined, folder: string): boolean {
	if (isAdmin(user)) return true;
	return (user?.projects ?? []).some(
		(project) => folder === project || folder.startsWith(project.endsWith(sep) ? project : project + sep),
	);
}

export function accessTo(
	user: User | undefined,
	method: MethodName,
	params: Record<string, unknown>,
	lookup: {
		/** The folder a session works in, when there is such a session. */
		sessionFolder(sessionId: string): string | undefined;
		terminalFolder(terminalId: string): string | undefined;
		/** The person a device belongs to. */
		deviceUser(deviceId: string): string | undefined;
	},
): Access {
	if (method.startsWith("aiServices.") && user?.id !== OWNER_ID) return { allow: false, reason: "admin" };
	if (isAdmin(user) || READ.has(method)) return { allow: true };
	const inFolder = (folder: string | undefined): Access =>
		folder !== undefined && canWorkIn(user, folder)
			? { allow: true }
			: { allow: false, reason: "project", folder: folder ?? "" };

	const paths = BY_PATH[method];
	if (paths) {
		for (const key of paths) {
			const access = inFolder(typeof params[key] === "string" ? (params[key] as string) : undefined);
			if (!access.allow) return access;
		}
		return { allow: true };
	}
	if (BY_TERMINAL.has(method)) return inFolder(lookup.terminalFolder(String(params.terminalId)));
	// A permanent approval changes gateway-wide settings, beyond the current project.
	if (
		method === "interactions.respond" &&
		(params.response as { decision?: unknown } | undefined)?.decision === "allow_always"
	)
		return { allow: false, reason: "admin" };
	// Every other session or interaction method acts on one session.
	if (
		(method.startsWith("sessions.") || method.startsWith("interactions.") || method.startsWith("subagents.")) &&
		typeof params.sessionId === "string"
	)
		return inFolder(lookup.sessionFolder(params.sessionId));

	// One's own name and devices are one's own business.
	if (method === "users.rename" && params.userId === user?.id) return { allow: true };
	if (method === "devices.revoke" && lookup.deviceUser(String(params.deviceId)) === user?.id) return { allow: true };
	if (method === "devices.createPairing" && params.newUser === undefined)
		return params.userId === undefined || params.userId === user?.id
			? { allow: true }
			: { allow: false, reason: "admin" };

	// Providers, settings, people, projects, and anything this list has not heard of.
	return { allow: false, reason: "admin" };
}
