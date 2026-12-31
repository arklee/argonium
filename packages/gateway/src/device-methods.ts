/** Identity, device pairing and authorization stay in the gateway, including when the runtime is a worker. */
import type { MethodName } from "@argonium/shared";
import { accessTo, isAdmin, roleOf } from "./access.ts";
import type { GatewayConfig } from "./config.ts";
import { type DeviceStore, OWNER_ID, validAccess } from "./devices.ts";
import type { Handlers } from "./methods.ts";
import { type ClientConnection, RequestError, type RequestHandler } from "./server.ts";

type DeviceMethod = Extract<MethodName, `devices.${string}` | `users.${string}`>;

export function isDeviceMethod(method: MethodName): method is DeviceMethod {
	return typeof method === "string" && (method.startsWith("devices.") || method.startsWith("users."));
}

/** Check the live user and device records before dispatch to either handler. */
export function withAccess(devices: DeviceStore, next: RequestHandler): RequestHandler {
	return async (method, params, client) => {
		if (typeof method !== "string") throw new RequestError("bad_request", "Invalid method.");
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
		return next(method, params, client);
	};
}

export function createDeviceHandler(
	config: GatewayConfig,
	devices: DeviceStore,
	connections: () => ClientConnection[],
): RequestHandler {
	const empty = {} as Record<string, never>;
	const handlers: Required<Pick<Handlers, DeviceMethod>> = {
		"devices.list": (_params, client) => ({
			devices: devices
				.list()
				.filter((d) => client.userId === OWNER_ID || devices.userOf(d) === client.userId)
				.map((device) => {
					const live = connections().find((connection) => connection.deviceId === device.id);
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
			const live = new Set(connections().map((connection) => connection.userId));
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
			return empty;
		},
		"devices.revoke": ({ deviceId }) => {
			if (!devices.revoke(deviceId)) throw new RequestError("not_found", `No such device: ${deviceId}`);
			return empty;
		},
	};

	return async (method, params, client) => {
		if (!isDeviceMethod(method) || !Object.hasOwn(handlers, method))
			throw new RequestError("not_found", "Unsupported device or user method.");
		const handler = handlers[method] as (params: unknown, client: ClientConnection) => unknown;
		return handler(params, client);
	};
}
