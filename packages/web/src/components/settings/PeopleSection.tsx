import type { Methods, UserInfo } from "@argonium/shared";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Choice, Group, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { displayPath } from "@/lib/format";
import { getClient, useApp } from "@/stores/app";
import { useIsCreator, useUsers } from "@/stores/users";

type Pairing = Methods["devices.createPairing"]["result"];

/** Only the gateway creator edits invitations, roles and the audience of shared conversations. */
export function PeopleSection() {
	const { t } = useTranslation();
	const users = useUsers((s) => s.users);
	const refresh = useUsers((s) => s.refresh);
	const roles = useApp((s) => s.hasCapability("collaboration.roles"));
	const admin = useIsCreator() && roles;
	const [error, setError] = useState<string>();

	useEffect(() => {
		void refresh(getClient());
		// Someone who uses their invitation shows up without a refresh.
		const timer = setInterval(() => void refresh(getClient()), 4000);
		return () => clearInterval(timer);
	}, [refresh]);

	const run = async (action: () => Promise<unknown>) => {
		try {
			await action();
			setError(undefined);
			await refresh(getClient());
		} catch (cause) {
			setError(cause instanceof Error ? cause.message : String(cause));
		}
	};

	return (
		<>
			{error && <p className="mb-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
			{!admin && (
				<p className="mb-6 text-sm text-muted-foreground">
					{t(roles ? "settings.people.memberNote" : "collab.legacy")}
				</p>
			)}
			{admin && <Invite onError={setError} />}
			<Group title={t("settings.people.listTitle")}>
				{users.map((user) => (
					<Person key={user.id} user={user} admin={admin} run={run} />
				))}
			</Group>
		</>
	);
}

function ProjectChecks({
	value,
	ask,
	onChange,
}: {
	value: string[];
	ask: string[];
	onChange: (next: string[], ask: string[]) => void;
}) {
	const { t } = useTranslation();
	const projects = useApp((s) => s.projects);
	const home = useApp((s) => s.environment?.homeDir);
	// Folders someone was given stay listed even after the project left the sidebar.
	const folders = [...new Set([...projects.map((project) => project.cwd), ...value])];
	if (folders.length === 0) return <p className="text-sm text-muted-foreground">{t("settings.people.noProjects")}</p>;
	return (
		<div className="divide-y rounded-xl border px-3">
			{folders.map((folder) => (
				<div key={folder} className="flex flex-wrap items-center justify-between gap-2 py-2.5">
					<span className="min-w-0 flex-1 basis-24 truncate text-sm" title={folder}>
						{displayPath(folder, home)}
					</span>
					<Choice
						ariaLabel={folder}
						value={ask.includes(folder) ? "ask" : value.includes(folder) ? "view" : "none"}
						options={[
							{ value: "none", label: t("collab.none") },
							{ value: "view", label: t("collab.view") },
							{ value: "ask", label: t("collab.ask") },
						]}
						onChange={(level) =>
							onChange(
								[...value.filter((v) => v !== folder), ...(level === "none" ? [] : [folder])],
								[...ask.filter((v) => v !== folder), ...(level === "ask" ? [folder] : [])],
							)
						}
					/>
				</div>
			))}
		</div>
	);
}

function Person({
	user,
	admin,
	run,
}: {
	user: UserInfo;
	admin: boolean;
	run: (action: () => Promise<unknown>) => Promise<void>;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [name, setName] = useState(user.name);
	const editable = admin || user.current;
	const role = user.admin
		? t(user.owner ? "settings.people.owner" : "settings.people.admin")
		: admin
			? `${t("collab.member")} · ${t("settings.people.projectCount", { count: user.projects.length })}`
			: t("collab.member");
	return (
		<div className="py-2.5">
			<div className="flex items-center gap-3">
				<span className={`size-2 shrink-0 rounded-full ${user.online ? "bg-emerald-500" : "bg-muted-foreground/30"}`} />
				<button
					type="button"
					className="min-w-0 flex-1 text-left"
					disabled={!editable}
					onClick={() => setOpen((value) => !value)}
				>
					<div className="truncate text-sm">
						{user.name}
						{user.current && <span className="ml-2 text-xs text-muted-foreground">{t("settings.people.you")}</span>}
					</div>
					<div className="text-xs text-muted-foreground">
						{role} · {t("settings.people.deviceCount", { count: user.deviceCount })}
					</div>
				</button>
				{editable && (
					<Button variant="ghost" size="sm" onClick={() => setOpen((value) => !value)}>
						{t(open ? "settings.people.done" : "settings.people.edit")}
					</Button>
				)}
				{admin && !user.owner && !user.current && (
					<Button
						variant="ghost"
						size="icon-xs"
						className="text-muted-foreground hover:text-destructive"
						aria-label={`${t("settings.people.remove")}: ${user.name}`}
						title={t("settings.people.remove")}
						onClick={() => {
							if (window.confirm(t("settings.people.confirmRemove", { name: user.name })))
								void run(() => getClient().request("users.remove", { userId: user.id }));
						}}
					>
						<Trash2 />
					</Button>
				)}
			</div>
			{open && editable && (
				<div className="mt-3 ml-5 space-y-4 rounded-xl bg-foreground/[0.03] p-4">
					<div className="flex items-center gap-2">
						<Input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} className="h-8" />
						<Button
							size="sm"
							variant="outline"
							disabled={!name.trim() || name.trim() === user.name}
							onClick={() => void run(() => getClient().request("users.rename", { userId: user.id, name }))}
						>
							{t("settings.people.rename")}
						</Button>
					</div>
					{admin && !user.owner && (
						<>
							<div className="flex items-center justify-between gap-6 text-sm">
								<span>
									{t("settings.people.adminSwitch")}
									<span className="block text-xs text-muted-foreground">{t("settings.people.adminHint")}</span>
								</span>
								<Switch
									aria-label={t("settings.people.adminSwitch")}
									checked={user.admin === true}
									disabled={user.current}
									onCheckedChange={(checked) =>
										window.confirm(t(checked ? "collab.promote" : "collab.demote", { name: user.name })) &&
										void run(() =>
											getClient().request("users.update", {
												userId: user.id,
												admin: checked,
												projects: [],
												askProjects: [],
											}),
										)
									}
								/>
							</div>
							{!user.admin && (
								<div>
									<div className="mb-2 text-sm">{t("settings.people.projects")}</div>
									<ProjectChecks
										value={user.projects}
										ask={user.askProjects ?? []}
										onChange={(projects, askProjects) =>
											void run(() => getClient().request("users.update", { userId: user.id, projects, askProjects }))
										}
									/>
									<p className="mt-2 text-xs text-muted-foreground">{t("settings.people.projectsHint")}</p>
								</div>
							)}
						</>
					)}
				</div>
			)}
		</div>
	);
}

function Invite({ onError }: { onError: (message: string | undefined) => void }) {
	const { t } = useTranslation();
	const [name, setName] = useState("");
	const [admin, setAdmin] = useState(false);
	const [projects, setProjects] = useState<string[]>([]);
	const [ask, setAsk] = useState<string[]>([]);
	const [pairing, setPairing] = useState<
		Pairing & { name: string; admin: boolean; projects: string[]; ask: string[] }
	>();
	const [generating, setGenerating] = useState(false);
	useEffect(() => {
		if (!pairing) return;
		const timer = setTimeout(() => setPairing(undefined), Math.max(0, pairing.expiresAt - Date.now()));
		return () => clearTimeout(timer);
	}, [pairing]);
	const servedByGateway = /^https?:$/.test(window.location.protocol) && !import.meta.env.DEV;
	const link = !pairing
		? undefined
		: pairing.relay
			? `${pairing.relay.url.replace(/^ws/, "http")}/#pair=${pairing.linkCode}&gateway=${pairing.relay.gatewayId}&relay=${encodeURIComponent(pairing.relay.url)}`
			: servedByGateway
				? `${window.location.origin}/#pair=${pairing.linkCode}`
				: undefined;
	return (
		<Group title={t("settings.people.inviteTitle")}>
			{pairing ? (
				<div className="space-y-3 py-4 text-sm">
					<div className="rounded-xl border bg-muted/30 p-3">
						<div className="flex items-center justify-between gap-3">
							<strong className="truncate">{pairing.name}</strong>
							<span className="shrink-0 rounded-lg bg-background px-2 py-1 text-xs">
								{t(pairing.admin ? "settings.people.admin" : "collab.member")}
							</span>
						</div>
						{pairing.admin ? (
							<p className="mt-2 text-xs leading-5 text-amber-700 dark:text-amber-400">
								{t("settings.people.adminHint")}
							</p>
						) : pairing.projects.length === 0 ? (
							<p className="mt-2 text-xs text-muted-foreground">{t("collab.noGrants")}</p>
						) : (
							pairing.projects.map((path) => (
								<div key={path} className="mt-2 flex items-center justify-between gap-2 text-xs">
									<span className="break-all text-muted-foreground">{path}</span>
									<span className="shrink-0">{t(pairing.ask.includes(path) ? "collab.ask" : "collab.view")}</span>
								</div>
							))
						)}
					</div>
					<p className="text-sm text-muted-foreground">{t("settings.people.codeFor", { name: pairing.name })}</p>
					<div className="font-mono text-2xl tracking-[0.3em] select-all">{pairing.code}</div>
					{link && <p className="font-mono text-xs break-all text-muted-foreground select-all">{link}</p>}
					<Button size="sm" variant="outline" onClick={() => setPairing(undefined)}>
						{t("settings.people.done")}
					</Button>
				</div>
			) : (
				<>
					<Row label={t("settings.people.name")}>
						<Input
							value={name}
							maxLength={40}
							placeholder={t("settings.people.namePlaceholder")}
							onChange={(event) => setName(event.target.value)}
							className="h-8 w-40 sm:w-56"
						/>
					</Row>
					<Row label={t("collab.role")} description={admin ? t("settings.people.adminHint") : t("collab.memberHint")}>
						<Choice
							ariaLabel={t("collab.role")}
							value={admin ? "admin" : "member"}
							options={[
								{ value: "member", label: t("collab.member") },
								{ value: "admin", label: t("settings.people.admin") },
							]}
							onChange={(role) => setAdmin(role === "admin")}
						/>
					</Row>
					{!admin && (
						<div className="py-3.5">
							<div className="mb-2 text-[length:calc(var(--ui-font-size)+1px)]">{t("settings.people.projects")}</div>
							<ProjectChecks
								value={projects}
								ask={ask}
								onChange={(p, a) => {
									setProjects(p);
									setAsk(a);
								}}
							/>
							<p className="mt-2 text-sm text-muted-foreground">{t("settings.people.projectsHint")}</p>
						</div>
					)}
					<div className="py-3.5">
						<Button
							size="sm"
							disabled={generating || !name.trim()}
							onClick={async () => {
								try {
									setGenerating(true);
									const result = await getClient().request("devices.createPairing", {
										newUser: {
											name: name.trim(),
											admin,
											projects: admin ? [] : projects,
											askProjects: admin ? [] : ask,
										},
									});
									setPairing({ ...result, name: name.trim(), admin, projects: admin ? [] : projects, ask });
									setName("");
									setAdmin(false);
									setProjects([]);
									setAsk([]);
									onError(undefined);
								} catch (cause) {
									onError(cause instanceof Error ? cause.message : String(cause));
								} finally {
									setGenerating(false);
								}
							}}
						>
							{t("settings.people.invite")}
						</Button>
					</div>
				</>
			)}
		</Group>
	);
}
