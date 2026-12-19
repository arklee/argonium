/** The people on the connected gateway (capability "users"), and which of them this client is. */

import type { AgentClient, UserInfo } from "@argonium/shared";
import { create } from "zustand";

interface UsersState {
	users: UserInfo[];
	/** False until the first answer, and on gateways without people: then nothing is held back. */
	loaded: boolean;
	refresh(client: Pick<AgentClient, "request">): Promise<void>;
	clear(): void;
}

export const useUsers = create<UsersState>((set) => ({
	users: [],
	loaded: false,
	async refresh(client) {
		try {
			set({ users: (await client.request("users.list", {})).users, loaded: true });
		} catch {
			set({ users: [], loaded: false });
		}
	},
	clear: () => set({ users: [], loaded: false }),
}));

export const useMe = () => useUsers((s) => s.users.find((user) => user.current));

/** A gateway without people, or one that has not answered yet, treats everyone as an administrator. */
export const useIsAdmin = () => useUsers((s) => !s.loaded || s.users.find((user) => user.current)?.admin === true);

export function useIsCreator() {
	const me = useMe();
	return me?.role ? me.role === "owner" : !!me?.admin;
}

export function canWorkIn(me: UserInfo | undefined, loaded: boolean, folder: string): boolean {
	if (!loaded || !me || me.admin) return true;
	if (me.role === "member") return false;
	const separator = folder.includes("\\") && !folder.includes("/") ? "\\" : "/";
	return me.projects.some(
		(project) => folder === project || folder.startsWith(project.endsWith(separator) ? project : project + separator),
	);
}

/** Whether this person may ask, answer and change things in `folder`; elsewhere they only look. */
export const useCanWorkIn = (folder: string | undefined) =>
	useUsers(
		(s) =>
			folder === undefined ||
			canWorkIn(
				s.users.find((user) => user.current),
				s.loaded,
				folder,
			),
	);

/** Other people's names, for messages and sessions that are not one's own. Undefined on a gateway of one. */
export const useUserName = (id: string | undefined) =>
	useUsers((s) => {
		if (!id || s.users.length < 2) return undefined;
		const user = s.users.find((candidate) => candidate.id === id);
		return user && !user.current ? user.name : undefined;
	});
