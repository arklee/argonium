import type { AuthFlow, AuthPromptInfo } from "@argonium/shared";
import { Check, ChevronRight, Copy, ExternalLink, Loader2, X } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { t } from "@/i18n";
import { cn } from "@/lib/utils";
import { useRemoteEnvironmentName } from "@/stores/desktop";
import { useSettings } from "@/stores/settings";

const PROMPT_LABELS: Record<string, () => string> = {
	"sign-in method": () => t("settings.accounts.prompt.signInMethod"),
	"api key": () => t("settings.accounts.prompt.apiKey"),
	"authorization code": () => t("settings.accounts.prompt.authorizationCode"),
};

function localizePromptMessage(message: string): string {
	const translate = PROMPT_LABELS[message.trim().toLowerCase()];
	return translate ? translate() : message;
}

function CopyButton({ text }: { text: string }) {
	const { t } = useTranslation();
	const [copied, setCopied] = useState(false);
	return (
		<Button
			variant="ghost"
			size="icon-xs"
			aria-label={t("common.copy")}
			onClick={() => {
				void navigator.clipboard.writeText(text).then(() => {
					setCopied(true);
					setTimeout(() => setCopied(false), 1500);
				});
			}}
		>
			{copied ? <Check /> : <Copy />}
		</Button>
	);
}

/** A login in progress: links and codes from the provider, and the question it waits on. */
export function FlowPanel({ flow, className }: { flow: AuthFlow; className?: string }) {
	const { t } = useTranslation();
	const cancelFlow = useSettings((s) => s.cancelFlow);
	const dismissFlow = useSettings((s) => s.dismissFlow);
	const running = flow.status === "running";
	// Latest link / code wins; progress shows only its newest message.
	const authUrl = flow.events.findLast((e) => e.type === "auth_url");
	const deviceCode = flow.events.findLast((e) => e.type === "device_code");
	const progress = flow.events.findLast((e) => e.type === "progress");
	const infos = flow.events.filter((e) => e.type === "info");

	return (
		<div className={cn("mt-3 space-y-3 rounded-lg bg-muted/50 p-3 text-sm", className)}>
			{infos.map((info, i) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: append-only event list
				<div key={i} className="space-y-1">
					<p className="whitespace-pre-wrap">{info.message}</p>
					{info.links?.map((link) => (
						<a
							key={link.url}
							href={link.url}
							target="_blank"
							rel="noopener noreferrer"
							className="flex items-center gap-1 text-xs text-primary underline-offset-2 hover:underline"
						>
							<ExternalLink className="size-3" />
							{link.label ?? link.url}
						</a>
					))}
				</div>
			))}

			{running && deviceCode && (
				<div className="space-y-2">
					<p className="text-muted-foreground">{t("settings.accounts.deviceCode")}</p>
					<div className="flex items-center gap-2">
						<code className="rounded-md border bg-background px-3 py-1.5 font-mono text-lg tracking-widest">
							{deviceCode.userCode}
						</code>
						<CopyButton text={deviceCode.userCode} />
					</div>
					<Button size="sm" asChild>
						<a href={deviceCode.verificationUri} target="_blank" rel="noopener noreferrer">
							<ExternalLink />
							{t("settings.accounts.openHost", { host: new URL(deviceCode.verificationUri).host })}
						</a>
					</Button>
				</div>
			)}

			{running && authUrl && !deviceCode && (
				<div className="space-y-2">
					<p className="text-muted-foreground">{authUrl.instructions ?? t("settings.accounts.finishInBrowser")}</p>
					<Button size="sm" asChild>
						<a href={authUrl.url} target="_blank" rel="noopener noreferrer">
							<ExternalLink />
							{t("common.openSignIn")}
						</a>
					</Button>
				</div>
			)}

			{running && flow.prompt && <PromptForm key={flow.prompt.id} flowId={flow.flowId} prompt={flow.prompt} />}

			{running && !flow.prompt && (
				<p className="flex items-center gap-2 text-xs text-muted-foreground">
					<Loader2 className="size-3.5 animate-spin" />
					{progress?.message ??
						(authUrl || deviceCode ? t("settings.accounts.waiting") : t("settings.accounts.starting"))}
				</p>
			)}

			{flow.status === "failed" && (
				<p className="text-xs whitespace-pre-wrap text-destructive">
					{t("settings.accounts.signInFailed", { error: flow.error ?? t("settings.accounts.unknownError") })}
				</p>
			)}

			<div className="flex justify-end">
				{running ? (
					<Button variant="ghost" size="xs" onClick={() => void cancelFlow(flow.flowId)}>
						{t("common.cancel")}
					</Button>
				) : (
					<Button variant="ghost" size="xs" onClick={() => dismissFlow(flow.flowId)}>
						<X />
						{t("settings.accounts.dismiss")}
					</Button>
				)}
			</div>
		</div>
	);
}

function PromptForm({ flowId, prompt }: { flowId: string; prompt: AuthPromptInfo }) {
	const { t } = useTranslation();
	const respondFlow = useSettings((s) => s.respondFlow);
	const [value, setValue] = useState("");
	const [sending, setSending] = useState(false);
	const remoteName = useRemoteEnvironmentName();
	const submit = async (answer: string) => {
		setSending(true);
		await respondFlow(flowId, prompt.id, answer);
		setSending(false);
	};

	if (prompt.type === "select") {
		return (
			<div className="space-y-2">
				<p>{localizePromptMessage(prompt.message)}</p>
				<div className="space-y-1">
					{prompt.options?.map((option) => (
						<button
							key={option.id}
							type="button"
							disabled={sending}
							onClick={() => void submit(option.id)}
							className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-md border bg-background px-3 py-2 text-left transition-colors hover:bg-muted disabled:opacity-50"
						>
							<div className="min-w-0 flex-1">
								<div>{option.label}</div>
								{option.description && <div className="text-xs text-muted-foreground">{option.description}</div>}
							</div>
							<ChevronRight className="size-4 shrink-0 text-muted-foreground" />
						</button>
					))}
				</div>
			</div>
		);
	}

	return (
		<form
			className="space-y-2"
			onSubmit={(e) => {
				e.preventDefault();
				if (value.trim()) void submit(value.trim());
			}}
		>
			<label htmlFor={`prompt-${prompt.id}`} className="block whitespace-pre-wrap">
				{localizePromptMessage(prompt.message)}
			</label>
			{remoteName && prompt.type === "manual_code" && (
				<p className="text-xs text-muted-foreground">{t("settings.accounts.remoteCallback", { name: remoteName })}</p>
			)}
			<div className="flex gap-2">
				<Input
					id={`prompt-${prompt.id}`}
					type={prompt.type === "secret" ? "password" : "text"}
					autoComplete="off"
					value={value}
					onChange={(e) => setValue(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
					}}
					placeholder={prompt.placeholder ?? (prompt.type === "manual_code" ? t("settings.accounts.pasteCode") : "")}
					className="h-8 flex-1 bg-background font-mono text-xs"
					autoFocus
				/>
				<Button type="submit" size="sm" disabled={!value.trim() || sending}>
					{sending && <Loader2 className="animate-spin" />}
					{prompt.type === "secret" ? t("common.save") : t("settings.accounts.continue")}
				</Button>
			</div>
		</form>
	);
}
