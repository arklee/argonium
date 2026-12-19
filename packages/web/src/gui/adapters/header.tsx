import type { Scope, SessionScope, SlotProps } from "@argonium/gui-sdk";
import type { NativeHeader } from "@argonium/gui-sdk/builtin";
import type { McpAction, McpExposure } from "@argonium/shared";
import { Plug } from "lucide-react";
import { toast } from "sonner";
import { DiagnosticsPanel } from "@/components/DiagnosticsPanel";
import { McpPanel } from "@/components/McpPanel";
import { t } from "@/i18n";
import { useSlot } from "@/slots/hooks";
import { publishSlots, type Registration, removeSlot, type SlotOwner } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { GuiError } from "../runtime/lifecycle";
import { asGuiError, type Bindings } from "./bindings";
import { Mount } from "./contributions";
import { McpSettings } from "./mcp-settings";

type Position = NativeHeader["header"];

/** Web-only. The status position is also available in a read-only detail. */
export function HeaderActions({ sessionId, position }: { sessionId: string; position: Position }) {
	const actions = useSlot("header.action", "session", sessionId);
	return actions.map(({ id, component: Component, position: place }) =>
		place === position ? <Component key={id} sessionId={sessionId} /> : null,
	);
}

type ActionProps = { scope: SessionScope; bindings: Bindings };

/** No active-session lookup, implicit attach or retry. Both methods are baseline RPCs. */
export function sessionActions({ scope, bindings }: ActionProps) {
	const { client } = bindings;
	const available = () => {
		try {
			bindings.requireWritable(scope);
			return true;
		} catch {
			return false;
		}
	};
	const run = async (send: (sessionId: string) => Promise<unknown>) => {
		try {
			await send(bindings.requireWritable(scope));
		} catch (error) {
			if (scope.signal.aborted) return;
			const { code, message } = asGuiError(error);
			if (code === "stale") return;
			if (code === "unknown_outcome") toast.warning(t("extensionFrame.resultUnknown"));
			else if (code === "offline" || code === "syncing" || code === "forbidden" || code === "unavailable")
				toast.error(t(`gui.errors.${code}`));
			else toast.error(message);
		}
	};
	return {
		available,
		clear: () => run((sessionId) => client.request("sessions.clearDiagnostics", { sessionId })),
		mcp: (server: string, action: McpAction | "exposure", exposure?: McpExposure) =>
			run(async (sessionId) => {
				if (!useApp.getState().sessionStates[sessionId]?.mcp?.servers.some((item) => item.name === server))
					throw new GuiError("unavailable");
				const { error } = await client.request("sessions.mcpAction", { sessionId, server, action, exposure });
				if (error) throw new Error(error);
			}),
		manage() {
			if (!available()) return;
			const session = useApp.getState().sessionStates[scope.owner.id];
			if (session) useSettings.getState().show("mcp", session.folderless ? undefined : session.cwd);
		},
	};
}

function useWritable(scope: SessionScope) {
	return useApp(
		(s) =>
			!scope.owner.readOnly &&
			s.connection?.status === "connected" &&
			!s.syncingSessions[scope.owner.id] &&
			!s.unloadedSessions[scope.owner.id],
	);
}

function Diagnostics(props: ActionProps) {
	const reports = useApp((s) => s.sessionStates[props.scope.owner.id]?.diagnostics);
	const homeDir = useApp((s) => s.environment?.homeDir);
	const writable = useWritable(props.scope);
	if (!reports?.length) return null;
	return (
		<DiagnosticsPanel
			diagnostics={reports}
			homeDir={homeDir}
			clear={writable ? sessionActions(props).clear : undefined}
		/>
	);
}

function Servers(props: ActionProps) {
	const { scope } = props;
	const mcp = useApp((s) => s.sessionStates[scope.owner.id]?.mcp);
	const settings = useSlot("settings.section", "global").some((section) => section.id === "mcp");
	const restricted = useApp(
		(s) =>
			s.connection?.status === "connected" &&
			s.connection.capabilities.includes("collaboration.roles") &&
			!s.connection.capabilities.includes("collaboration.owner"),
	);
	const writable = useWritable(scope);
	if (scope.owner.readOnly || (!mcp && restricted)) return null;
	const actions = sessionActions(props);
	return (
		<McpPanel
			mcp={mcp ?? { servers: [], configErrors: [], overridden: [] }}
			sessionId={scope.owner.id}
			available={actions.available}
			mcpAction={writable ? actions.mcp : undefined}
			manage={writable && settings && !restricted ? actions.manage : undefined}
		/>
	);
}

/** Native controls participate in the same transaction and bindings as the public slots. */
export function registerHeader(bindings: Bindings, { id, header: position, extensionId: extension }: NativeHeader) {
	const { instance } = bindings;
	const Action = { diagnostics: Diagnostics, mcp: Servers }[id];
	// The gateway provides MCP directly, without a loaded builtin:mcp extension.
	const policy: SlotOwner = id === "mcp" ? { target: "session", capability: "mcp" } : { target: "session", extension };
	const component = ({ scope }: SlotProps<Scope>) =>
		scope.kind === "session" && <Action bindings={bindings} scope={scope} />;
	const items: Registration[] = [
		{
			slot: "header.action",
			entry: {
				id,
				position,
				owner: policy,
				component: ({ sessionId }) => (
					<Mount id={id} policy={policy} bindings={bindings} component={component} sessionId={sessionId} />
				),
			},
		},
	];
	if (id === "mcp") {
		const owner: SlotOwner = { target: "global", capability: "mcp" };
		const settings = ({ scope }: SlotProps<Scope>) =>
			scope.kind === "global" && <McpSettings bindings={bindings} scope={scope} />;
		items.push({
			slot: "settings.section",
			entry: {
				id,
				owner,
				order: 75,
				icon: Plug,
				title: (t) => t("settings.mcp.title"),
				description: (t) => t("settings.mcp.description"),
				component: () => <Mount id={id} policy={owner} bindings={bindings} component={settings} />,
			},
		});
	}
	instance.beforeCommit(() => publishSlots(items));
	instance.signal.addEventListener("abort", () => items.forEach(removeSlot), { once: true });
}
