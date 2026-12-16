import type { DesktopSshHost, ParsedSshHostPreview } from "@argonium/shared";
import { AlertTriangle, LoaderCircle, Plus, Server } from "lucide-react";
import { useEffect, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cleanIpcError, useDesktop } from "@/stores/desktop";

function hostDetail(host: DesktopSshHost): string | undefined {
	if (!host.hostname && !host.user) return undefined;
	const port = host.port && host.port !== 22 ? `:${host.port}` : "";
	return `${host.user ? `${host.user}@` : ""}${host.hostname ?? host.alias}${port}`;
}

function previewTargetText(preview: ParsedSshHostPreview): string {
	const host = preview.hostname.includes(":") ? `[${preview.hostname}]` : preview.hostname;
	const port = preview.port && preview.port !== 22 ? `:${preview.port}` : "";
	const base = `${preview.user ? `${preview.user}@` : ""}${host}${port}`;
	const extras = [
		preview.proxyJump ? `via ${preview.proxyJump}` : undefined,
		preview.identityFile ? `key ${preview.identityFile}` : undefined,
	].filter(Boolean);
	return extras.length > 0 ? `${base} (${extras.join(", ")})` : base;
}

export function SshConnectionsDialog() {
	const { t } = useTranslation();
	const {
		manageOpen,
		connections,
		activeId,
		sshCreateAvailable,
		sshHosts,
		addSsh,
		previewSshCommand,
		createSshHost,
		remove,
		switchTo,
	} = useDesktop();
	const [hosts, setHosts] = useState<DesktopSshHost[] | undefined>();
	const [busy, setBusy] = useState<string | undefined>();

	const [spec, setSpec] = useState("");
	const [customAlias, setCustomAlias] = useState("");
	const [aliasEdited, setAliasEdited] = useState(false);
	const [overwriteExisting, setOverwriteExisting] = useState(false);
	const [preview, setPreview] = useState<ParsedSshHostPreview | undefined>();
	const [previewError, setPreviewError] = useState<string | undefined>();

	const open = manageOpen && !useDesktop.getState().wslAvailable;

	useEffect(() => {
		if (!open) return;
		setHosts(undefined);
		setSpec("");
		setCustomAlias("");
		setAliasEdited(false);
		setOverwriteExisting(false);
		setPreview(undefined);
		setPreviewError(undefined);
		void sshHosts().then(setHosts, () => setHosts([]));
	}, [open, sshHosts]);

	useEffect(() => {
		if (!open || !sshCreateAvailable) return;
		const trimmed = spec.trim();
		if (!trimmed) {
			setPreview(undefined);
			setPreviewError(undefined);
			return;
		}
		let canceled = false;
		const timer = window.setTimeout(() => {
			void previewSshCommand(trimmed, aliasEdited ? customAlias : undefined).then(
				(result) => {
					if (canceled) return;
					setPreview(result);
					setPreviewError(undefined);
					if (!aliasEdited) setCustomAlias(result.alias);
					if (result.conflict !== "different_target") setOverwriteExisting(false);
				},
				(error) => {
					if (canceled) return;
					setPreview(undefined);
					setPreviewError(cleanIpcError(error));
				},
			);
		}, 120);
		return () => {
			canceled = true;
			window.clearTimeout(timer);
		};
	}, [open, sshCreateAvailable, spec, customAlias, aliasEdited, previewSshCommand]);

	const connectionFor = (alias: string) => connections.find((c) => c.kind === "ssh" && c.alias === alias);

	const run = async (key: string, action: () => Promise<unknown>) => {
		setBusy(key);
		try {
			await action();
			setHosts(await sshHosts());
		} finally {
			setBusy(undefined);
		}
	};

	const canSubmitNew =
		!!preview && busy === undefined && (preview.conflict !== "different_target" || overwriteExisting);

	const submitNewHost = async (connectAfter: boolean) => {
		if (!preview || !canSubmitNew) return;
		setBusy("__create__");
		try {
			const created = await createSshHost({
				spec: spec.trim(),
				alias: preview.alias,
				overwriteExisting: preview.conflict === "different_target" ? overwriteExisting : undefined,
			});
			if (!created) return;
			setSpec("");
			setCustomAlias("");
			setAliasEdited(false);
			setOverwriteExisting(false);
			setPreview(undefined);
			setHosts(await sshHosts());
			if (connectAfter) {
				useDesktop.setState({ manageOpen: false });
				if (created.id !== activeId) {
					await switchTo(created.id);
				}
			}
		} finally {
			setBusy(undefined);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => useDesktop.setState({ manageOpen: next })}>
			<DialogContent className="sm:max-w-lg">
				<DialogHeader>
					<DialogTitle>{t("environments.ssh.title")}</DialogTitle>
					<DialogDescription>
						<Trans
							t={t}
							i18nKey="environments.ssh.description"
							components={{ code: <code className="rounded bg-muted px-1 text-xs" /> }}
						/>
					</DialogDescription>
				</DialogHeader>

				{sshCreateAvailable && (
					<div className="space-y-2.5 rounded-md border bg-muted/20 p-3">
						<label htmlFor="ssh-new-host-spec" className="block text-xs font-medium text-foreground">
							{t("environments.ssh.newHost.label")}
						</label>
						<Input
							id="ssh-new-host-spec"
							autoFocus
							value={spec}
							placeholder={t("environments.ssh.newHost.placeholder")}
							disabled={busy === "__create__"}
							onChange={(e) => setSpec(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing && canSubmitNew) {
									e.preventDefault();
									void submitNewHost(true);
								}
							}}
							className="font-mono text-xs"
						/>

						{previewError && <p className="text-xs text-destructive">{previewError}</p>}

						{preview && (
							<div className="space-y-2.5 rounded-md border bg-background p-2.5 text-xs">
								<div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2">
									<span className="text-muted-foreground">{t("environments.ssh.newHost.targetLabel")}</span>
									<span className="truncate font-mono">{previewTargetText(preview)}</span>
									<label htmlFor="ssh-new-host-alias" className="text-muted-foreground">
										{t("environments.ssh.newHost.aliasLabel")}
									</label>
									<Input
										id="ssh-new-host-alias"
										value={customAlias}
										disabled={busy === "__create__"}
										onChange={(e) => {
											setAliasEdited(true);
											setCustomAlias(e.target.value);
										}}
										onKeyDown={(e) => {
											if (e.key === "Enter" && !e.nativeEvent.isComposing && canSubmitNew) {
												e.preventDefault();
												void submitNewHost(true);
											}
										}}
										className="h-7 font-mono text-xs"
									/>
								</div>

								{preview.conflict === "different_target" && (
									<div className="space-y-2 rounded border border-amber-500/40 bg-amber-500/5 p-2">
										<div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-400">
											<AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
											<span>{t("environments.ssh.newHost.conflictDifferent", { alias: preview.alias })}</span>
										</div>
										<div className="flex flex-wrap items-center gap-2">
											{preview.suggestedAlias && (
												<Button
													type="button"
													size="xs"
													variant="outline"
													onClick={() => {
														setAliasEdited(true);
														setCustomAlias(preview.suggestedAlias!);
														setOverwriteExisting(false);
													}}
												>
													{t("environments.ssh.newHost.useSuggested", { alias: preview.suggestedAlias })}
												</Button>
											)}
											<label className="inline-flex cursor-pointer items-center gap-1.5 text-muted-foreground">
												<input
													type="checkbox"
													checked={overwriteExisting}
													onChange={(e) => setOverwriteExisting(e.target.checked)}
													className="rounded border"
												/>
												<span>{t("environments.ssh.newHost.overwriteExisting", { alias: preview.alias })}</span>
											</label>
										</div>
									</div>
								)}

								<div className="flex items-center justify-end gap-2">
									{!preview.alreadyAdded && (
										<Button
											type="button"
											size="sm"
											variant="outline"
											disabled={!canSubmitNew}
											onClick={() => void submitNewHost(false)}
										>
											{t("environments.ssh.newHost.addOnly")}
										</Button>
									)}
									<Button type="button" size="sm" disabled={!canSubmitNew} onClick={() => void submitNewHost(true)}>
										{busy === "__create__" ? <LoaderCircle className="animate-spin" /> : <Plus />}
										{preview.alreadyAdded && preview.conflict === "same_target"
											? t("environments.ssh.newHost.connectExisting")
											: t("environments.ssh.newHost.addAndConnect")}
									</Button>
								</div>
							</div>
						)}
					</div>
				)}

				<div className="space-y-1.5">
					{hosts && hosts.length > 0 && (
						<div className="text-xs font-medium text-muted-foreground">
							{t("environments.ssh.newHost.savedListTitle")}
						</div>
					)}
					{hosts === undefined ? (
						<div className="flex justify-center py-6">
							<LoaderCircle className="size-4 animate-spin text-muted-foreground" />
						</div>
					) : hosts.length === 0 ? (
						<p className="py-3 text-sm text-muted-foreground">
							<Trans
								t={t}
								i18nKey="environments.ssh.empty"
								components={{ code: <code className="rounded bg-muted px-1 text-xs" /> }}
							/>
						</p>
					) : (
						<ul className="-mx-2 max-h-64 divide-y overflow-y-auto">
							{hosts.map((host) => {
								const connection = connectionFor(host.alias);
								const active = connection?.id === activeId;
								const detail = hostDetail(host);
								return (
									<li key={host.alias} className="flex items-center gap-3 px-2 py-2">
										<Server className="size-4 shrink-0 text-muted-foreground" />
										<div className="min-w-0 flex-1">
											<div className="truncate text-sm font-medium">{host.alias}</div>
											{detail && <div className="truncate text-xs text-muted-foreground">{detail}</div>}
										</div>
										{busy === host.alias && <LoaderCircle className="size-3.5 animate-spin text-muted-foreground" />}
										{connection ? (
											<>
												<Button
													variant="ghost"
													size="sm"
													disabled={busy !== undefined || active}
													title={active ? t("environments.ssh.removeActive") : undefined}
													onClick={() => void run(host.alias, () => remove(connection.id))}
												>
													{t("environments.ssh.remove")}
												</Button>
												<Button
													size="sm"
													disabled={busy !== undefined || active}
													onClick={() => {
														useDesktop.setState({ manageOpen: false });
														void switchTo(connection.id);
													}}
												>
													{active ? t("environments.ssh.current") : t("environments.ssh.open")}
												</Button>
											</>
										) : (
											<Button
												variant="outline"
												size="sm"
												disabled={busy !== undefined}
												onClick={() => void run(host.alias, () => addSsh(host.alias))}
											>
												{t("environments.ssh.add")}
											</Button>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</div>
			</DialogContent>
		</Dialog>
	);
}
