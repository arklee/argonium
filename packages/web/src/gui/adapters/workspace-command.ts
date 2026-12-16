import type { Capability } from "@argonium/shared";
import { create } from "zustand";
import { shallow } from "zustand/vanilla/shallow";
import { workSessionId } from "@/slots/hooks";
import { isOwnerAvailable, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import type { FileLocation } from "./file-navigation";

/** Typed, internal commands, not a generic RPC bridge or part of the external tab API. */
interface Requests {
	"files.open": FileLocation;
	"git.history": string;
	"terminal.open": string;
}

interface Workspace {
	readonly cwd: string;
	readonly signal: AbortSignal;
}

export type WorkspaceCommands = {
	[K in keyof Requests]?: {
		readonly major: number;
		readonly requires?: Capability;
		run(workspace: Workspace, request: Requests[K]): void;
	};
};

export interface WorkspaceBinding<Request> extends Workspace {
	/** Returns whether the command was accepted, not whether an async operation succeeded. */
	open(request: Request, caller?: AbortSignal): boolean;
}

/** Resolve by id and version; use identity only to detect replacement of a live registration. */
export function bindWorkspaceCommand<K extends keyof Requests>(tab: string, id: K, major: number) {
	const useBinding = create<{ current?: WorkspaceBinding<Requests[K]> }>(() => ({}));

	function target() {
		const app = useApp.getState();
		const { connection, activeSessionId: display } = app;
		if (connection?.status !== "connected" || !display || app.unloadedSessions[display]) return;
		const cwd = app.sessionStates[display]?.cwd;
		if (cwd === undefined) return;
		const { entries, globalExtensions } = useSlots.getState();
		const entry = entries["sidePanel.tab"].find((item) => item.id === tab);
		const command = entry?.commands?.[id];
		if (!entry || !command || command.major !== major) return;
		if (command.requires && !connection.capabilities.includes(command.requires)) return;
		const owner = workSessionId(app);
		const session = owner && !app.unloadedSessions[owner] ? app.sessionStates[owner] : undefined;
		if (!isOwnerAvailable(entry.owner, { session, capabilities: connection.capabilities, globalExtensions })) return;
		return { connection, environment: app.environment?.id, display, owner, cwd, entry, command };
	}

	/** Observe transitions synchronously, including A → B → A within a single React render. */
	function watch() {
		let previous: ReturnType<typeof target>;
		let controller: AbortController | undefined;
		function refresh() {
			const next = target();
			if (shallow(previous, next)) return;
			previous = next;
			controller?.abort();
			if (!next) {
				useBinding.setState({ current: undefined });
				return;
			}
			controller = new AbortController();
			const workspace = { cwd: next.cwd, signal: controller.signal };
			useBinding.setState({
				current: {
					...workspace,
					open(request, caller) {
						if (caller?.aborted || workspace.signal.aborted || !shallow(next, target())) return false;
						const signal = caller ? AbortSignal.any([workspace.signal, caller]) : workspace.signal;
						next.command.run({ cwd: workspace.cwd, signal }, request);
						return true;
					},
				},
			});
		}
		const stopApp = useApp.subscribe(refresh);
		const stopSlots = useSlots.subscribe(refresh);
		refresh();
		return () => {
			stopApp();
			stopSlots();
			controller?.abort();
			useBinding.setState({ current: undefined });
		};
	}

	return {
		watch,
		get: () => useBinding.getState().current,
		useCommand(cwd?: string) {
			return useBinding(({ current }) => (cwd === undefined || current?.cwd === cwd ? current : undefined));
		},
	};
}
