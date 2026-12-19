import type { PermissionMode, PermissionRule, PermissionRules, PermissionScope, SessionState } from "@argonium/shared";
import { RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { useDefaultPermission, usePermissionModes } from "@/components/PermissionMode";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";
import { useIsAdmin, useIsCreator } from "@/stores/users";
import { Choice, Group, Loading, Row } from "./parts";

export function PermissionSettings() {
	const { t } = useTranslation();
	const admin = useIsAdmin();
	const creator = useIsCreator();
	const { modes, sandbox, engine } = usePermissionModes();
	const { change, dialog } = useDefaultPermission();
	const session = useApp((s) => (s.activeSessionId ? s.sessionStates[s.activeSessionId] : undefined));
	const argon = useSettings((s) => s.settings?.argon);
	const updateArgon = useSettings((s) => s.updateArgon);
	const mode = session?.permissionMode;
	const planning = session?.planMode?.active;
	const risk = !planning && (mode === "full-access" || !sandbox?.supported);
	const Icon = risk ? ShieldAlert : ShieldCheck;
	return (
		<>
			<div className="mb-6 flex items-start gap-3 rounded-xl border bg-muted/20 p-3.5">
				<Icon
					className={cn(
						"mt-0.5 size-4 shrink-0",
						risk ? "text-amber-600 dark:text-amber-400" : "text-emerald-600 dark:text-emerald-400",
					)}
				/>
				<div className="min-w-0 flex-1 space-y-1.5 text-xs leading-5">
					<div className="flex flex-wrap items-center justify-between gap-x-2">
						<span className="text-sm font-medium">
							{mode ? `${t("access.current")} · ${modes[mode].label}` : t("access.sandbox")}
						</span>
						<span className="text-muted-foreground">
							{planning ? modes["read-only"].status : mode ? modes[mode].status : modes["workspace-write"].status}
						</span>
					</div>
					{mode && <p className="text-muted-foreground">{planning ? t("access.planning") : modes[mode].detail}</p>}
					<details className="text-muted-foreground">
						<summary className="cursor-pointer hover:text-foreground">{t("access.diagnostics")}</summary>
						<p className="mt-1 [overflow-wrap:anywhere]">
							{engine ?? t(sandbox ? "access.fallback" : "access.unknown")} · {modes["read-only"].status}
						</p>
						{(planning || mode !== "workspace-write") && <p>{modes["workspace-write"].detail}</p>}
						{sandbox?.reason && <p className="mt-1 font-mono [overflow-wrap:anywhere]">{sandbox.reason}</p>}
					</details>
				</div>
			</div>
			<Rules key={session?.sessionId ?? "global"} session={session} admin={admin} />
			{creator && argon && (
				<Group title={t("access.gatewaySettings")}>
					<Row label={t("settings.permissions.defaultMode")} description={t("access.defaultHint")}>
						<Choice
							ariaLabel={t("settings.permissions.defaultMode")}
							value={argon.permissions.defaultMode}
							options={(Object.keys(modes) as PermissionMode[]).map((value) => ({ value, label: modes[value].label }))}
							onChange={change}
						/>
					</Row>
					<Row label={t("settings.permissions.codemode")} description={t("settings.permissions.codemodeDescription")}>
						<Switch
							aria-label={t("settings.permissions.codemode")}
							checked={argon.codemode === true}
							onCheckedChange={(checked) => void updateArgon({ codemode: checked })}
						/>
					</Row>
				</Group>
			)}
			{dialog}
		</>
	);
}

function Rules({ session, admin }: { session?: SessionState; admin: boolean }) {
	const { t } = useTranslation();
	const creator = useIsCreator();
	const sessionId = session?.sessionId;
	const [rules, setRules] = useState<PermissionRules>();
	const [picked, pick] = useState<PermissionScope>();
	const [error, setError] = useState("");
	const [busy, setBusy] = useState(false);
	const [filter, setFilter] = useState("");
	const [confirm, setConfirm] = useState<PermissionRule>();
	const version = useRef(0);
	const refresh = useCallback(async () => {
		const request = ++version.current;
		try {
			const result = await getClient().request("sessions.permissionRules", { sessionId });
			if (request === version.current) {
				setRules(result);
				setError("");
			}
		} catch (e) {
			if (request === version.current) setError(String(e));
		}
	}, [sessionId]);
	useEffect(() => {
		if (!admin && !sessionId) return;
		void refresh();
		window.addEventListener("focus", refresh);
		return () => {
			version.current++;
			window.removeEventListener("focus", refresh);
		};
	}, [sessionId, admin, refresh]);
	if (!sessionId && !admin) return <p className="text-sm text-muted-foreground">{t("access.needSession")}</p>;
	const scopes: PermissionScope[] = sessionId ? ["session", "project", "gateway"] : ["gateway"];
	const scope = picked ?? scopes.find((s) => rules?.[s].length) ?? scopes[0]!;
	const searchable = (rules?.[scope].length ?? 0) > 6;
	const visible = rules?.[scope].filter(
		(rule) => !searchable || [rule.tool, rule.command].join(" ").toLowerCase().includes(filter.trim().toLowerCase()),
	);
	async function revoke(rule: PermissionRule) {
		setBusy(true);
		version.current++;
		try {
			const latest = await getClient().request("sessions.revokePermission", { sessionId, scope, rule });
			version.current++;
			setRules(latest);
			pick(scope);
			setConfirm(undefined);
			setError("");
			toast.success(t("access.revoked"));
		} catch (e) {
			toast.error(String(e));
		} finally {
			setBusy(false);
		}
	}
	return (
		<Group
			title={t("access.saved")}
			actions={
				<Button variant="ghost" size="icon-xs" aria-label={t("access.refresh")} onClick={() => void refresh()}>
					<RefreshCw />
				</Button>
			}
		>
			<div className="py-3">
				{scopes.length > 1 && (
					<div className="mb-3 flex gap-1 rounded-lg bg-muted/60 p-1">
						{scopes.map((s) => (
							<button
								key={s}
								type="button"
								disabled={busy}
								aria-pressed={s === scope}
								onClick={() => {
									pick(s);
									setFilter("");
									setConfirm(undefined);
								}}
								className={cn(
									"flex flex-1 flex-wrap items-center justify-center gap-x-1.5 rounded-md px-1 py-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground",
									s === scope && "bg-background font-medium text-foreground shadow-sm",
								)}
							>
								{t(`access.${s}`)} <span className="tabular-nums opacity-70">{rules?.[s].length ?? "–"}</span>
							</button>
						))}
					</div>
				)}
				<p className="text-xs leading-5 text-muted-foreground">
					{t(`access.${scope}Hint`)}{" "}
					{scope === "gateway" && !creator ? t("collab.ownerOnly") : !admin && scope !== "session" && t("access.admin")}
				</p>
				{scope === "project" && <p className="mt-1 break-all font-mono text-xs">{session?.cwd}</p>}
				{searchable && (
					<Input
						className="mt-2 h-8 text-sm"
						aria-label={t("access.search")}
						placeholder={t("access.search")}
						value={filter}
						onChange={(e) => {
							setFilter(e.target.value);
							setConfirm(undefined);
						}}
					/>
				)}
			</div>
			{error ? (
				<p role="alert" className="break-words py-3 text-sm text-destructive">
					{error}
				</p>
			) : !rules || !visible ? (
				<Loading />
			) : visible.length === 0 ? (
				<p className="py-4 text-sm text-muted-foreground">
					{t(rules[scope].length ? "access.noMatch" : "access.empty")}
				</p>
			) : (
				visible.map((rule) => {
					const other = scopes.filter(
						(s) => s !== scope && rules[s].some((r) => r.tool === rule.tool && r.command === rule.command),
					);
					const name = rule.command
						? t("approval.commandScope", { prefix: rule.command })
						: t("approval.toolScope", { tool: rule.tool });
					return (
						<div
							key={JSON.stringify([rule.tool, rule.command])}
							className="flex flex-wrap items-center justify-between gap-2 py-3"
						>
							<div className="min-w-0 flex-1 basis-32 [overflow-wrap:anywhere]">
								<p className="text-[13px] font-medium">{name}</p>
								<code className="text-xs text-muted-foreground">
									{rule.tool} · {rule.command ?? "*"}
								</code>
								{other.length > 0 && (
									<p className="mt-1 text-xs text-amber-700 dark:text-amber-400">
										{t("access.also", { scopes: other.map((s) => t(`access.${s}`)).join(" · ") })}
									</p>
								)}
							</div>
							{(scope === "gateway" ? creator : admin || scope === "session") &&
								(confirm === rule ? (
									<div className="flex gap-1">
										<Button size="sm" variant="ghost" disabled={busy} onClick={() => setConfirm(undefined)}>
											{t("common.cancel")}
										</Button>
										<Button size="sm" variant="destructive" disabled={busy} onClick={() => void revoke(rule)}>
											{t("access.confirmRevoke")}
										</Button>
									</div>
								) : (
									<Button
										size="sm"
										variant="outline"
										disabled={busy}
										aria-label={t("settings.permissions.remove", { rule: name })}
										onClick={() => setConfirm(rule)}
									>
										{t("access.revoke")}
									</Button>
								))}
						</div>
					);
				})
			)}
			<p className="pt-3 text-xs leading-5 text-muted-foreground">{t("access.boundary")}</p>
		</Group>
	);
}
