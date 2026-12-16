import type { DesktopSshPrompt } from "@argonium/shared";
import { KeyRound, ShieldCheck } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { useDesktop } from "@/stores/desktop";

type PersistenceChoice = "install_key" | "save_password" | "none";

export function SshAuthDialog() {
	const prompt = useDesktop((s) => s.sshPrompt);
	const respond = useDesktop((s) => s.respondSshPrompt);
	if (!prompt) return null;
	return <SshAuthDialogInner key={prompt.id} prompt={prompt} onRespond={(reply) => void respond(prompt.id, reply)} />;
}

function SshAuthDialogInner({
	prompt,
	onRespond,
}: {
	prompt: DesktopSshPrompt;
	onRespond: (reply: { accept: false } | { accept: true; secret?: string; persistence?: PersistenceChoice }) => void;
}) {
	const { t } = useTranslation();
	const [secret, setSecret] = useState("");
	const defaultPersistence: PersistenceChoice =
		prompt.kind === "password" && prompt.canInstallKey
			? "install_key"
			: prompt.kind === "password" && prompt.canSavePassword
				? "save_password"
				: "none";
	const [persistence, setPersistence] = useState<PersistenceChoice>(defaultPersistence);

	useEffect(() => {
		setSecret("");
		setPersistence(defaultPersistence);
	}, [defaultPersistence]);

	const cancel = () => onRespond({ accept: false });

	if (prompt.kind === "host_key") {
		const targetLabel = prompt.target ? `${prompt.alias} (${prompt.target})` : prompt.alias;
		return (
			<Dialog
				open
				onOpenChange={(open) => {
					if (!open) cancel();
				}}
			>
				<DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
					<DialogHeader>
						<DialogTitle className="flex items-center gap-2">
							<ShieldCheck className="size-4 text-primary" />
							{t("environments.ssh.auth.hostKeyTitle")}
						</DialogTitle>
						<DialogDescription>
							{t("environments.ssh.auth.hostKeyDescription", { alias: targetLabel })}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-2 rounded-md border bg-muted/40 p-3 text-xs">
						{prompt.keyType && (
							<div className="flex items-baseline justify-between gap-3">
								<span className="text-muted-foreground">{t("environments.ssh.auth.keyType")}</span>
								<span className="font-mono font-medium">{prompt.keyType}</span>
							</div>
						)}
						{prompt.fingerprint ? (
							<div className="space-y-1">
								<div className="text-muted-foreground">{t("environments.ssh.auth.fingerprint")}</div>
								<div className="rounded bg-background px-2 py-1.5 font-mono break-all select-all">
									{prompt.fingerprint}
								</div>
							</div>
						) : (
							<pre className="whitespace-pre-wrap break-words font-mono text-muted-foreground">{prompt.prompt}</pre>
						)}
					</div>
					<DialogFooter>
						<Button variant="ghost" onClick={cancel}>
							{t("common.cancel")}
						</Button>
						<Button onClick={() => onRespond({ accept: true })}>{t("environments.ssh.auth.trustAndContinue")}</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		);
	}

	const titleKey =
		prompt.kind === "passphrase"
			? "environments.ssh.auth.passphraseTitle"
			: prompt.kind === "otp"
				? "environments.ssh.auth.otpTitle"
				: "environments.ssh.auth.passwordTitle";
	const placeholderKey =
		prompt.kind === "passphrase"
			? "environments.ssh.auth.passphrasePlaceholder"
			: prompt.kind === "otp"
				? "environments.ssh.auth.otpPlaceholder"
				: "environments.ssh.auth.passwordPlaceholder";

	const submit = () => {
		onRespond({
			accept: true,
			secret,
			...(prompt.kind === "password" ? { persistence } : {}),
		});
	};

	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) cancel();
			}}
		>
			<DialogContent className="sm:max-w-md" onInteractOutside={(e) => e.preventDefault()}>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<KeyRound className="size-4 text-primary" />
						{t(titleKey, { alias: prompt.alias })}
					</DialogTitle>
					<DialogDescription className="font-mono text-xs break-all">
						{prompt.target ? `${prompt.target} — ${prompt.prompt}` : prompt.prompt}
					</DialogDescription>
				</DialogHeader>

				<div className="space-y-3">
					<Input
						autoFocus
						type={prompt.kind === "otp" ? "text" : "password"}
						autoComplete="off"
						value={secret}
						placeholder={t(placeholderKey)}
						onChange={(e) => setSecret(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && !e.nativeEvent.isComposing) {
								e.preventDefault();
								submit();
							}
						}}
					/>

					{prompt.kind === "password" && (
						<div className="space-y-1.5 rounded-md border p-2.5 text-xs">
							{prompt.canInstallKey && (
								<PersistenceOption
									selected={persistence === "install_key"}
									onSelect={() => setPersistence("install_key")}
									label={t("environments.ssh.auth.persistInstallKey")}
									description={t("environments.ssh.auth.persistInstallKeyHint")}
								/>
							)}
							<PersistenceOption
								selected={persistence === "save_password"}
								disabled={!prompt.canSavePassword}
								onSelect={() => prompt.canSavePassword && setPersistence("save_password")}
								label={t("environments.ssh.auth.persistSavePassword")}
								description={
									prompt.canSavePassword
										? t("environments.ssh.auth.persistSavePasswordHint")
										: t("environments.ssh.auth.persistKeychainUnavailable")
								}
							/>
							<PersistenceOption
								selected={persistence === "none"}
								onSelect={() => setPersistence("none")}
								label={t("environments.ssh.auth.persistNone")}
							/>
						</div>
					)}
				</div>

				<DialogFooter>
					<Button variant="ghost" onClick={cancel}>
						{t("common.cancel")}
					</Button>
					<Button onClick={submit}>{t("environments.ssh.auth.continue")}</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function PersistenceOption({
	selected,
	disabled = false,
	onSelect,
	label,
	description,
}: {
	selected: boolean;
	disabled?: boolean;
	onSelect: () => void;
	label: string;
	description?: string;
}) {
	return (
		<button
			type="button"
			disabled={disabled}
			onClick={onSelect}
			className={cn(
				"flex w-full items-start gap-2 rounded px-2 py-1.5 text-left transition-colors",
				disabled ? "cursor-not-allowed opacity-50" : "hover:bg-muted/70",
				selected && !disabled && "bg-muted",
			)}
		>
			<span
				className={cn(
					"mt-0.5 flex size-3.5 shrink-0 items-center justify-center rounded-full border",
					selected ? "border-primary bg-primary" : "border-muted-foreground/50",
				)}
			>
				{selected && <span className="size-1.5 rounded-full bg-primary-foreground" />}
			</span>
			<span className="min-w-0 flex-1">
				<span className="block font-medium text-foreground">{label}</span>
				{description && <span className="block text-muted-foreground">{description}</span>}
			</span>
		</button>
	);
}
