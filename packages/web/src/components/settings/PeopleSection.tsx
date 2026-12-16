import type { Methods, UserInfo } from "@argonium/shared";
import { Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Group, Row } from "@/components/settings/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { displayPath } from "@/lib/format";
import { getClient, useApp } from "@/stores/app";
import { useIsAdmin, useUsers } from "@/stores/users";

type Pairing = Methods["devices.createPairing"]["result"];

/**
 * The people on this gateway. An administrator invites someone with a pairing code that makes them when it is used,
 * and says which projects they work in; everywhere else they can only look.
 */
export function PeopleSection() {
	const { t } = useTranslation();
	const users = useUsers((s) => s.users);
	const refresh = useUsers((s) => s.refresh);
	const admin = useIsAdmin();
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
			{!admin && <p className="mb-6 text-[13px] text-muted-foreground">{t("settings.people.memberNote")}</p>}
			{admin && <Invite onError={setError} />}
			<Group title={t("settings.people.listTitle")}>
				{users.map((user) => (
					<Person key={user.id} user={user} admin={admin} run={run} />
				))}
			</Group>
		</>
	);
}

function ProjectChecks({ value, onChange }: { value: string[]; onChange: (next: string[]) => void }) {
	const { t } = useTranslation();
	const projects = useApp((s) => s.projects);
	const home = useApp((s) => s.environment?.homeDir);
	// Folders someone was given stay listed even after the project left the sidebar.
	const folders = [...new Set([...projects.map((project) => project.cwd), ...value])];
	if (folders.length === 0)
		return <p className="text-[13px] text-muted-foreground">{t("settings.people.noProjects")}</p>;
	return (
		<div className="flex flex-col gap-1.5">
			{folders.map((folder) => (
				<label key={folder} className="flex items-center gap-2.5 text-[13px]">
					<input
						type="checkbox"
						className="size-3.5 accent-foreground"
						checked={value.includes(folder)}
						onChange={(event) =>
							onChange(event.target.checked ? [...value, folder] : value.filter((other) => other !== folder))
						}
					/>
					<span className="truncate" title={folder}>
						{displayPath(folder, home)}
					</span>
				</label>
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
		: t("settings.people.projectCount", { count: user.projects.length });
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
							<div className="flex items-center justify-between gap-6 text-[13px]">
								<span>
									{t("settings.people.adminSwitch")}
									<span className="block text-xs text-muted-foreground">{t("settings.people.adminHint")}</span>
								</span>
								<Switch
									aria-label={t("settings.people.adminSwitch")}
									checked={user.admin === true}
									disabled={user.current}
									onCheckedChange={(checked) =>
										void run(() => getClient().request("users.update", { userId: user.id, admin: checked }))
									}
								/>
							</div>
							{!user.admin && (
								<div>
									<div className="mb-2 text-[13px]">{t("settings.people.projects")}</div>
									<ProjectChecks
										value={user.projects}
										onChange={(projects) =>
											void run(() => getClient().request("users.update", { userId: user.id, projects }))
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
	const [pairing, setPairing] = useState<Pairing & { name: string }>();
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
			<Row label={t("settings.people.name")}>
				<Input
					value={name}
					maxLength={40}
					placeholder={t("settings.people.namePlaceholder")}
					onChange={(event) => setName(event.target.value)}
					className="h-8 w-56"
				/>
			</Row>
			<Row label={t("settings.people.adminSwitch")} description={t("settings.people.adminHint")}>
				<Switch checked={admin} onCheckedChange={setAdmin} />
			</Row>
			{!admin && (
				<div className="py-3.5">
					<div className="mb-2 text-[14px]">{t("settings.people.projects")}</div>
					<ProjectChecks value={projects} onChange={setProjects} />
					<p className="mt-2 text-[13px] text-muted-foreground">{t("settings.people.projectsHint")}</p>
				</div>
			)}
			<div className="py-3.5">
				<Button
					size="sm"
					disabled={!name.trim()}
					onClick={async () => {
						try {
							const result = await getClient().request("devices.createPairing", {
								newUser: { name: name.trim(), admin, projects: admin ? [] : projects },
							});
							setPairing({ ...result, name: name.trim() });
							setName("");
							onError(undefined);
						} catch (cause) {
							onError(cause instanceof Error ? cause.message : String(cause));
						}
					}}
				>
					{t("settings.people.invite")}
				</Button>
				{pairing && (
					<div className="mt-4 space-y-2 text-sm">
						<p className="text-[13px] text-muted-foreground">{t("settings.people.codeFor", { name: pairing.name })}</p>
						<div className="font-mono text-2xl tracking-[0.3em] select-all">{pairing.code}</div>
						{link && <p className="font-mono text-xs break-all text-muted-foreground select-all">{link}</p>}
					</div>
				)}
			</div>
		</Group>
	);
}
