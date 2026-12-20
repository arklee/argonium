import {
	AgentClientError,
	normalizePrompt,
	PROMPT_LIMITS,
	type PromptOverrides,
	type PromptSettings,
	promptSections,
} from "@argonium/shared";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { getClient } from "@/stores/app";
import { Loading, useSettingsDraft } from "./parts";

export function PromptSection() {
	const [attempt, setAttempt] = useState(0);
	return <PromptLoader key={attempt} retry={() => setAttempt(attempt + 1)} />;
}

function PromptLoader({ retry }: { retry: () => void }) {
	const { t } = useTranslation();
	const [saved, setSaved] = useState<PromptSettings>();
	const [error, setError] = useState<string>();
	useEffect(() => {
		let active = true;
		void getClient()
			.request("settings.prompt.get", {})
			.then(
				(value) => {
					if (active) setSaved(value);
				},
				(e) => {
					if (active) setError(String(e));
				},
			);
		return () => {
			active = false;
		};
	}, []);
	if (error)
		return (
			<div role="alert">
				<p className="text-sm text-destructive">{error}</p>
				<Button variant="outline" onClick={retry}>
					{t("common.retry")}
				</Button>
			</div>
		);
	if (!saved) return <Loading />;
	return <PromptEditor key={saved.revision} saved={saved} onSaved={setSaved} />;
}

export function PromptEditor({ saved, onSaved }: { saved: PromptSettings; onSaved(value: PromptSettings): void }) {
	const { t } = useTranslation();
	const [draft, setDraft] = useState(saved.overrides);
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();
	const [conflict, setConflict] = useState(false);
	const dirty =
		draft.preamble !== saved.overrides.preamble ||
		draft.rules?.join("\n") !== saved.overrides.rules?.join("\n") ||
		draft.addendum !== saved.overrides.addendum;
	const preview = promptSections({ ...saved, overrides: normalizePrompt(draft, saved.defaults) });
	useSettingsDraft("prompt", dirty);

	async function commit(reload = false) {
		if (reload && !window.confirm(t("settings.prompt.discard"))) return;
		setSaving(true);
		setError(undefined);
		try {
			const client = getClient();
			const value = reload
				? await client.request("settings.prompt.get", {})
				: await client.request("settings.prompt.save", { revision: saved.revision, overrides: draft });
			onSaved(value);
			if (!reload) toast.success(t("settings.prompt.saved"));
		} catch (e) {
			if (e instanceof AgentClientError && e.code === "conflict") setConflict(true);
			else setError(t("notifications.save", { error: String(e) }));
		} finally {
			setSaving(false);
		}
	}

	function field(key: keyof PromptOverrides) {
		const value = draft[key] ?? saved.defaults[key];
		const hint = key === "preamble" ? "roleHint" : key === "rules" ? "rulesHint" : "addendumHint";
		const custom = draft[key] !== undefined;
		return (
			<div className="space-y-2">
				<div className="flex items-center gap-2">
					<label htmlFor={`prompt-${key}`} className="text-sm font-medium">
						{t(`settings.prompt.${key}`)}
						{key !== "preamble" && <code className="ml-2 text-xs text-muted-foreground">{`<${key}>`}</code>}
					</label>
					<span className="text-xs text-muted-foreground">
						{t(custom ? "settings.prompt.custom" : "settings.prompt.default")}
					</span>
					<Button
						variant="ghost"
						size="sm"
						className="ml-auto"
						disabled={!custom}
						onClick={() => setDraft({ ...draft, [key]: undefined })}
					>
						{t("settings.prompt.restore")}
					</Button>
				</div>
				<Textarea
					id={`prompt-${key}`}
					className="max-h-72 min-h-24 leading-relaxed"
					value={Array.isArray(value) ? value.join("\n") : value}
					maxLength={PROMPT_LIMITS[key]}
					onChange={({ target }) =>
						setDraft({ ...draft, [key]: key === "rules" ? target.value.split("\n") : target.value })
					}
				/>
				<p className="text-xs leading-5 text-muted-foreground">{t(`settings.prompt.${hint}`)}</p>
			</div>
		);
	}

	return (
		<fieldset className="min-w-0 space-y-4" disabled={saving}>
			{field("preamble")}
			<details className="text-xs leading-5 text-muted-foreground">
				<summary className="cursor-pointer">{t("settings.prompt.fixed")}</summary>
				<p className="mt-2 whitespace-pre-wrap">{saved.fixed}</p>
			</details>
			{field("rules")}
			{saved.defaults.addendum !== undefined && field("addendum")}
			<details className="text-xs leading-5">
				<summary className="cursor-pointer">{t("settings.prompt.preview")}</summary>
				<pre className="mt-2 rounded-lg bg-muted p-3 whitespace-pre-wrap wrap-anywhere">
					{preview.role}
					{preview.rules && `\n\n<rules>\n${preview.rules}\n</rules>`}
					{preview.addendum && `\n\n<addendum>\n${preview.addendum}\n</addendum>`}
				</pre>
			</details>
			<p className="text-xs text-muted-foreground">{t("settings.prompt.privacy")}</p>
			{error && (
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			)}
			{conflict && (
				<p role="alert" className="text-sm text-destructive">
					{t("settings.prompt.conflict")}
				</p>
			)}
			<div className="sticky bottom-0 z-10 flex justify-end gap-2 border-t bg-popover py-3">
				{conflict ? (
					<Button variant="outline" onClick={() => void commit(true)}>
						{t("settings.prompt.reload")}
					</Button>
				) : (
					<>
						<Button
							variant="outline"
							disabled={!dirty}
							onClick={() => {
								setDraft(saved.overrides);
								setError(undefined);
							}}
						>
							{t("common.cancel")}
						</Button>
						<Button disabled={!dirty} onClick={() => void commit()}>
							{t("common.save")}
						</Button>
					</>
				)}
			</div>
		</fieldset>
	);
}
