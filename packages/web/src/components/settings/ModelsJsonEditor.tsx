/** Raw editors for pi's JSON config files (models.json, auth.json, mcp.json, settings.json). */

import { AgentClientError, type SettingsConfigTarget } from "@argonium/shared";
import { Loader2, RotateCcw } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { getClient } from "@/stores/app";

const MODELS_TEMPLATE = `{
	"$schema": "https://pi.dev/schemas/models.schema.json",
	"providers": {}
}
`;

interface Loaded {
	path: string;
	text: string;
	version: string;
	error?: string;
}

export function ModelsJsonEditor({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
	return (
		<JsonFileEditor
			open={open}
			onOpenChange={onOpenChange}
			fileName="models.json"
			template={MODELS_TEMPLATE}
			load={() => getClient().request("models.config.get", {})}
			save={(text, version) => getClient().request("models.config.set", { text, version })}
		/>
	);
}

export function AuthJsonEditor({ open, onOpenChange }: { open: boolean; onOpenChange(open: boolean): void }) {
	return (
		<JsonFileEditor
			open={open}
			onOpenChange={onOpenChange}
			fileName="auth.json"
			template={"{}\n"}
			load={() => getClient().request("auth.config.get", {})}
			save={(text, version) => getClient().request("auth.config.set", { text, version })}
		/>
	);
}

export function SettingsJsonEditor({
	open,
	onOpenChange,
	target,
	onSaved,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	target: SettingsConfigTarget;
	onSaved?(): void;
}) {
	const { t } = useTranslation();
	return (
		<JsonFileEditor
			open={open}
			onOpenChange={onOpenChange}
			fileName="settings.json"
			template={"{}\n"}
			hint={t("settings.general.settingsJsonHint")}
			load={() => getClient().request("settings.config.getText", target)}
			save={(text, version) => getClient().request("settings.config.setText", { ...target, text, version })}
			onSaved={onSaved}
		/>
	);
}

export function JsonFileEditor({
	open,
	onOpenChange,
	fileName,
	template,
	load: loadFile,
	save: saveFile,
	onSaved,
	hint,
	offline = false,
}: {
	open: boolean;
	onOpenChange(open: boolean): void;
	fileName: string;
	/** Shown when the file is empty or missing. */
	template: string;
	load(): Promise<Loaded>;
	/** Rejects with an AgentClientError "conflict" when the file changed since `version`. */
	save(text: string, version: string): Promise<unknown>;
	onSaved?(): void;
	/** Footer hint; defaults to the models.json one. */
	hint?: string;
	offline?: boolean;
}) {
	const { t } = useTranslation();
	const [loaded, setLoaded] = useState<Loaded>();
	const [text, setText] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();
	const [conflict, setConflict] = useState(false);

	const load = async () => {
		setError(undefined);
		setConflict(false);
		try {
			const result = await loadFile();
			setLoaded(result);
			setText(result.text || template);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: reload each time the dialog opens
	useEffect(() => {
		if (!open) setLoaded(undefined);
		else if (!offline && !loaded) void load();
	}, [open, offline]);

	const save = async () => {
		if (!loaded || offline || saving) return;
		setSaving(true);
		setError(undefined);
		try {
			await saveFile(text, loaded.version);
			onOpenChange(false);
			onSaved?.();
		} catch (e) {
			setConflict(e instanceof AgentClientError && e.code === "conflict");
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setSaving(false);
		}
	};

	const dirty = loaded !== undefined && text !== (loaded.text || template);

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className="flex h-[min(760px,90vh)] flex-col gap-0 p-0 sm:max-w-3xl">
				<div className="border-b px-6 py-4 pr-12">
					<DialogTitle className="text-base">{t("settings.modelsJson.title", { file: fileName })}</DialogTitle>
					<DialogDescription className="truncate font-mono text-xs" title={loaded?.path}>
						{loaded?.path ?? fileName}
					</DialogDescription>
				</div>
				{loaded?.error && !dirty && (
					<p className="max-h-28 overflow-y-auto border-b bg-destructive/5 px-6 py-2 font-mono text-xs whitespace-pre-wrap text-destructive">
						{loaded.error}
					</p>
				)}
				<div className="min-h-0 flex-1 p-3">
					{loaded ? (
						<Textarea
							value={text}
							onChange={(e) => setText(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
									e.preventDefault();
									void save();
								} else if (e.key === "Tab" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									const el = e.currentTarget;
									const { selectionStart, selectionEnd } = el;
									const next = `${text.slice(0, selectionStart)}\t${text.slice(selectionEnd)}`;
									setText(next);
									requestAnimationFrame(() => el.setSelectionRange(selectionStart + 1, selectionStart + 1));
								}
							}}
							aria-label={t("settings.modelsJson.title", { file: fileName })}
							spellCheck={false}
							autoComplete="off"
							className="field-sizing-fixed h-full resize-none font-mono text-xs leading-relaxed [tab-size:2] md:text-xs"
						/>
					) : (
						<p className="py-8 text-center text-sm text-muted-foreground">{error ?? t("common.loading")}</p>
					)}
				</div>
				<DialogFooter className="m-0 items-center px-6 py-3 sm:justify-between">
					<p className="min-w-0 flex-1 text-xs text-muted-foreground">
						{offline ? (
							<span className="text-destructive">{t("gui.errors.offline")}</span>
						) : error && loaded ? (
							<span className="block max-h-16 overflow-y-auto font-mono whitespace-pre-wrap text-destructive">
								{error}
							</span>
						) : (
							(hint ?? t("settings.modelsJson.hint"))
						)}
					</p>
					<div className="flex shrink-0 items-center gap-2">
						{conflict && (
							<Button type="button" variant="outline" size="sm" disabled={offline} onClick={() => void load()}>
								<RotateCcw />
								{t("settings.modelsJson.reload")}
							</Button>
						)}
						<Button type="button" variant="ghost" size="sm" onClick={() => onOpenChange(false)}>
							{t("common.cancel")}
						</Button>
						<Button
							type="button"
							size="sm"
							disabled={offline || !loaded || !dirty || saving}
							onClick={() => void save()}
						>
							{saving && <Loader2 className="animate-spin" />}
							{t("common.save")}
						</Button>
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
