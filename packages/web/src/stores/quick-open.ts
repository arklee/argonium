import { create } from "zustand";
import { type FileNavigation, getFileNavigation } from "@/gui/adapters/file-navigation";
import { getClient, useApp } from "./app";

/** The header and shortcut invoke the same command, never queueing it for a future workspace. */
export const useQuickOpenRequest = create<{ target?: FileNavigation; nonce: number }>(() => ({ nonce: 0 }));

export function canQuickOpen({ connection }: ReturnType<typeof useApp.getState>) {
	return connection?.status === "connected" && connection.capabilities.includes("fs.findFiles");
}

export function closeQuickOpen() {
	useQuickOpenRequest.getState().target?.signal.removeEventListener("abort", closeQuickOpen);
	useQuickOpenRequest.setState({ target: undefined });
}

export function showQuickOpen(files = getFileNavigation()) {
	if (!files || files.signal.aborted || !canQuickOpen(useApp.getState())) return false;
	if (useQuickOpenRequest.getState().target === files) return true;
	files.signal.addEventListener("abort", closeQuickOpen);
	useQuickOpenRequest.setState(({ nonce }) => ({ target: files, nonce: nonce + 1 }));
	return true;
}

export async function findFiles(files: FileNavigation, query: string) {
	if (files.signal.aborted || !canQuickOpen(useApp.getState())) return [];
	const client = getClient();
	if (client.connection !== useApp.getState().connection) return [];
	const result = await client.request("fs.findFiles", { root: files.cwd, query, limit: 50 });
	return files.signal.aborted ? [] : result.files;
}
