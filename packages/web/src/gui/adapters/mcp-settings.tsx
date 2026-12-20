import type { GlobalScope } from "@argonium/gui-sdk";
import type { McpConfigTarget, MethodParams, MethodResult } from "@argonium/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { lazyFeature } from "@/components/lazyFeature";
import { Loading } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { GuiError } from "../runtime/lifecycle";
import type { Bindings } from "./bindings";

const McpSection = lazyFeature(() => import("@/components/settings/McpSection").then((m) => m.McpSection));

type Props = { bindings: Bindings; scope: GlobalScope };
type Config = MethodResult<"mcp.config.get">;

/** A settings mount is bound to the selected settings project, never to the foreground chat. */
export function bindMcpConfig({ bindings, scope }: Props, cwd: string | undefined, signal: AbortSignal) {
	const { client } = bindings;
	const level = useSettings.getState().scope;
	const mounted = () =>
		!signal.aborted &&
		!scope.signal.aborted &&
		useSettings.getState().cwd === cwd &&
		useSettings.getState().scope === level;
	const check = (target?: McpConfigTarget) => {
		if (!mounted()) throw new GuiError("stale");
		if (target?.scope === "project" && target.cwd !== cwd) throw new GuiError("forbidden");
		bindings.requireGlobal(scope);
	};
	return {
		current() {
			try {
				check();
				return true;
			} catch {
				return false;
			}
		},
		read() {
			check();
			return client.request("mcp.config.get", { cwd });
		},
		load(target: McpConfigTarget) {
			check(target);
			return client.request("mcp.config.getText", target);
		},
		save(params: MethodParams<"mcp.config.setText">) {
			check(params);
			return client.request("mcp.config.setText", params);
		},
		remove(params: MethodParams<"mcp.config.removeServer">) {
			check(params);
			return client.request("mcp.config.removeServer", params);
		},
		saveServer(params: MethodParams<"mcp.config.saveServer">) {
			check(params);
			return client.request("mcp.config.saveServer", params);
		},
		importServers(params: MethodParams<"mcp.config.importServers">) {
			check(params);
			return client.request("mcp.config.importServers", params);
		},
		setEnabled(name: string, enabled: boolean) {
			check();
			return client.request("mcp.config.setEnabled", { name, enabled });
		},
		setProjectDefaults(defaults: Record<string, boolean>) {
			check();
			if (!cwd) throw new GuiError("forbidden");
			const { updateArgonProject } = useSettings.getState();
			return Object.keys(defaults).length
				? updateArgonProject({ mcpServers: defaults })
				: updateArgonProject({}, ["mcpServers"]);
		},
	};
}

export type McpConfig = ReturnType<typeof bindMcpConfig> & { offline: boolean; refresh(): Promise<void> };

export function McpSettings(props: Props) {
	const cwd = useSettings((s) => s.cwd);
	const level = useSettings((s) => s.scope);
	return <ConfigPage key={JSON.stringify([level, cwd])} {...props} cwd={cwd} />;
}

function ConfigPage({ bindings, scope, cwd }: Props & { cwd?: string }) {
	const [config, setConfig] = useState<Config>();
	const [error, setError] = useState<string>();
	const [service, setService] = useState<Omit<McpConfig, "offline">>();
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const offline = connection?.status !== "connected";
	const settingsError = useSettings((s) => s.settingsError);
	const refreshSettings = useSettings((s) => s.refreshSettings);
	useEffect(() => {
		// Load the form in parallel with its configuration request.
		void McpSection.preload();
		const controller = new AbortController();
		const signal = AbortSignal.any([scope.signal, controller.signal]);
		const api = bindMcpConfig({ bindings, scope }, cwd, signal);
		let revision = 0;
		async function refresh() {
			if (!api.current() || bindings.client.connection.status !== "connected") return;
			const id = ++revision;
			try {
				const result = await api.read();
				if (!api.current() || revision !== id) return;
				setConfig(result);
				setError(undefined);
			} catch (err) {
				if (api.current() && revision === id) setError(err instanceof Error ? err.message : String(err));
			}
		}
		setService({ ...api, refresh });
		const stop = bindings.client.onGlobalEvent((event) => {
			if (event.type === "mcp_config_changed") void refresh();
		});
		return () => {
			controller.abort();
			stop();
		};
	}, [bindings, scope, cwd]);

	// A transport drop must not unmount a dirty dialog. A new runtime issues a new scope and mount.
	useEffect(() => {
		if (!offline && service) void service.refresh();
	}, [offline, service]);
	useEffect(() => {
		if (!offline) void refreshSettings();
	}, [offline, refreshSettings]);

	const problem = error ?? settingsError;
	return (
		<>
			{offline ? (
				<p className="text-sm text-destructive">{t("gui.errors.offline")}</p>
			) : (
				problem && (
					<div className="flex items-center gap-2 text-sm text-destructive">
						{problem}
						<Button
							size="sm"
							variant="outline"
							onClick={() => {
								void service?.refresh();
								void refreshSettings();
							}}
						>
							{t("common.retry")}
						</Button>
					</div>
				)
			)}
			{service && config ? (
				<McpSection service={{ ...service, offline }} config={config} />
			) : (
				!problem && !offline && <Loading />
			)}
		</>
	);
}
