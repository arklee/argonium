import type { DesktopWslDistribution } from "@argonium/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useDesktop } from "@/stores/desktop";
export function WslConnectionsDialog() {
	const { t } = useTranslation();
	const state = useDesktop();
	const [distros, setDistros] = useState<DesktopWslDistribution[]>([]);
	const [distro, setDistro] = useState("");
	const [users, setUsers] = useState<string[]>([]);
	const [user, setUser] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState("");
	const open = state.manageOpen && state.wslAvailable;
	useEffect(() => {
		if (!open) return;
		let live = true;
		setBusy(true);
		setError("");
		void state
			.wslDistributions()
			.then(
				(list) => {
					if (live) {
						setDistros(list);
						setDistro(list.find((d) => d.version === 2)?.name ?? "");
					}
				},
				(e) => {
					if (live) setError(String(e));
				},
			)
			.finally(() => {
				if (live) setBusy(false);
			});
		return () => {
			live = false;
		};
	}, [open, state.wslDistributions]);
	useEffect(() => {
		if (!open || !distro) return;
		let live = true;
		setUsers([]);
		setUser("");
		setBusy(true);
		setError("");
		void state
			.wslUsers(distro)
			.then(
				(result) => {
					if (live) {
						setUsers(result.users);
						setUser(result.defaultUser);
					}
				},
				(e) => {
					if (live) setError(String(e));
				},
			)
			.finally(() => {
				if (live) setBusy(false);
			});
		return () => {
			live = false;
		};
	}, [open, distro, state.wslUsers]);
	return (
		<Dialog open={open} onOpenChange={(value) => useDesktop.setState({ manageOpen: value })}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle>{t("environments.wsl.title")}</DialogTitle>
					<DialogDescription>{t("environments.wsl.description")}</DialogDescription>
				</DialogHeader>
				{error && (
					<p className="text-sm text-destructive" role="alert">
						{error}
					</p>
				)}
				<label className="space-y-1 text-sm">
					{t("environments.wsl.distribution")}
					<select
						className="block w-full rounded border bg-background p-2"
						value={distro}
						disabled={busy}
						onChange={(e) => setDistro(e.target.value)}
					>
						<option value="">{t("environments.wsl.choose")}</option>
						{distros.map((d) => (
							<option key={d.name} value={d.name} disabled={d.version !== 2}>
								{d.name} · WSL {d.version}
							</option>
						))}
					</select>
				</label>
				<label className="space-y-1 text-sm">
					{t("environments.wsl.user")}
					<select
						className="block w-full rounded border bg-background p-2"
						value={user}
						disabled={busy}
						onChange={(e) => setUser(e.target.value)}
					>
						<option value="">{t("environments.wsl.choose")}</option>
						{users.map((u) => (
							<option key={u}>{u}</option>
						))}
					</select>
				</label>
				<Button
					disabled={
						busy || !distro || !user || state.connections.some((c) => c.wsl?.distro === distro && c.wsl?.user === user)
					}
					onClick={() => {
						setBusy(true);
						setError("");
						void state
							.addWsl({ distro, user })
							.catch((e) => setError(String(e)))
							.finally(() => setBusy(false));
					}}
				>
					{t("environments.ssh.add")}
				</Button>
				{state.connections
					.filter((c) => c.kind === "wsl")
					.map((c) => (
						<div key={c.id} className="flex items-center gap-2">
							<div className="min-w-0 flex-1">
								<p className="truncate text-sm">{c.label}</p>
								<p className="text-xs text-muted-foreground">{c.detail}</p>
							</div>
							<Button
								variant="ghost"
								disabled={busy || c.id === state.activeId}
								onClick={() => void state.remove(c.id)}
							>
								{t("environments.ssh.remove")}
							</Button>
							<Button disabled={busy || c.id === state.activeId} onClick={() => void state.switchTo(c.id)}>
								{t(c.id === state.activeId ? "environments.ssh.current" : "environments.ssh.open")}
							</Button>
						</div>
					))}
			</DialogContent>
		</Dialog>
	);
}
