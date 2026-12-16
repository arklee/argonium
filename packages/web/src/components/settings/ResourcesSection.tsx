import type {
	BuiltinSkillInfo,
	ContextFileInfo,
	ManagedPromptInfo,
	ManagedResourceKind,
	ManagedResourcesSnapshot,
	ManagedSkillInfo,
	ResourceScope,
	ResourceSettings,
	ResourceTextResult,
} from "@argonium/shared";
import { AgentClientError } from "@argonium/shared";
import { AlertTriangle, Eye, FilePlus, Loader2, Pencil, Plus, RefreshCw, RotateCcw, Trash2 } from "lucide-react";
import { type FormEvent, type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { Group, Loading, ScopeSwitch } from "@/components/settings/parts";
import { Badge } from "@/components/ui/badge";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { displayPath, formatBytes, formatNumber } from "@/lib/format";
import { getClient, useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PROMPT_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

type EditorTarget = {
	kind: ManagedResourceKind;
	path: string;
	title: string;
	forceReadOnly?: boolean;
};

type DeleteTarget = {
	kind: ManagedResourceKind;
	path: string;
	name: string;
	extraFiles?: string[];
};

function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function SectionHeader({ title, action }: { title: string; action?: ReactNode }) {
	return (
		<div className="mb-2 flex items-center justify-between gap-2">
			<h3 className="text-[13px] font-medium text-muted-foreground">{title}</h3>
			{action}
		</div>
	);
}

function OriginBadge({ origin, pkg }: { origin: "local" | "agents" | "package" | "settings"; pkg?: string }) {
	const { t } = useTranslation();
	if (origin === "local") return null;
	if (origin === "agents") {
		return (
			<Badge variant="outline" className="font-mono text-[10px]">
				.agents/skills
			</Badge>
		);
	}
	if (origin === "package") {
		return (
			<Badge variant="secondary" className="max-w-44 truncate font-mono text-[10px]" title={pkg}>
				{pkg ?? t("settings.resources.originPackage")}
			</Badge>
		);
	}
	return (
		<Badge variant="outline" className="font-mono text-[10px]">
			settings.json
		</Badge>
	);
}

function ContextFileRow({
	file,
	homeDir,
	readOnlyView,
	onOpen,
	onDelete,
}: {
	file: ContextFileInfo;
	homeDir?: string;
	readOnlyView?: boolean;
	onOpen(target: EditorTarget): void;
	onDelete?(target: DeleteTarget): void;
}) {
	const { t } = useTranslation();
	const canEdit = file.editable && !readOnlyView;
	const roleLabel =
		file.role === "global"
			? t("settings.resources.roleGlobal")
			: file.role === "project"
				? t("settings.resources.roleProject")
				: t("settings.resources.roleAncestor");

	return (
		<div className="flex items-center gap-3 py-3">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5 text-sm">
					<span className="font-mono">{file.fileName}</span>
					<Badge variant="outline" className="text-[10px]">
						{roleLabel}
					</Badge>
					{!file.exists && (
						<Badge variant="secondary" className="text-[10px]">
							{t("settings.resources.notCreated")}
						</Badge>
					)}
					{file.exists && file.size !== undefined && (
						<span className="text-xs text-muted-foreground">{formatBytes(file.size)}</span>
					)}
				</div>
				<div className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={file.path}>
					{displayPath(file.path, homeDir)}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1">
				<Button
					variant={file.exists ? "ghost" : "outline"}
					size={file.exists ? "icon-xs" : "xs"}
					aria-label={
						file.exists
							? canEdit
								? t("settings.resources.editItem", { name: file.fileName })
								: t("settings.resources.viewItem", { name: file.fileName })
							: t("settings.resources.createAgents")
					}
					onClick={() =>
						onOpen({
							kind: "context",
							path: file.path,
							title: file.fileName,
							forceReadOnly: readOnlyView,
						})
					}
				>
					{file.exists ? (
						canEdit ? (
							<Pencil />
						) : (
							<Eye />
						)
					) : (
						<>
							<FilePlus />
							{t("settings.resources.createAgents")}
						</>
					)}
				</Button>
				{canEdit && file.exists && onDelete && (
					<Button
						variant="ghost"
						size="icon-xs"
						aria-label={t("settings.resources.deleteItem", { name: file.fileName })}
						onClick={() => onDelete({ kind: "context", path: file.path, name: file.fileName })}
					>
						<Trash2 />
					</Button>
				)}
			</div>
		</div>
	);
}

function SkillRow({
	skill,
	homeDir,
	inherited,
	busy,
	onToggle,
	onOpen,
	onDelete,
}: {
	skill: ManagedSkillInfo;
	homeDir?: string;
	inherited?: boolean;
	busy?: boolean;
	onToggle?(enabled: boolean): void;
	onOpen(target: EditorTarget): void;
	onDelete?(target: DeleteTarget): void;
}) {
	const { t } = useTranslation();
	const canEdit = skill.editable && !inherited;
	const extraCount = skill.extraFiles?.length ?? 0;

	return (
		<div className="flex items-start gap-3 py-3">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5 text-sm">
					<span className="font-mono">{skill.name}</span>
					<OriginBadge origin={skill.origin} pkg={skill.package} />
					{skill.disableModelInvocation && (
						<Badge variant="outline" className="text-[10px]">
							{t("settings.resources.manualOnly")}
						</Badge>
					)}
					{extraCount > 0 && (
						<Badge variant="outline" className="text-[10px]" title={skill.extraFiles?.join("\n")}>
							{t("settings.resources.extraFilesCount", { count: extraCount })}
						</Badge>
					)}
					{inherited && (
						<Badge variant="secondary" className="text-[10px]">
							{skill.enabled ? t("settings.resources.enabled") : t("settings.resources.disabled")}
						</Badge>
					)}
				</div>
				{skill.description && <p className="mt-0.5 text-xs text-muted-foreground">{skill.description}</p>}
				{skill.diagnostics?.length ? (
					<p className="mt-1 flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400">
						<AlertTriangle className="mt-0.5 size-3 shrink-0" />
						<span>{skill.diagnostics.join("; ")}</span>
					</p>
				) : null}
				<div className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={skill.path}>
					{displayPath(skill.path, homeDir)}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1.5 pt-0.5">
				{!inherited && skill.toggleable && onToggle && (
					<Switch
						checked={skill.enabled}
						disabled={busy}
						aria-label={t("settings.resources.toggleItem", { name: skill.name })}
						onCheckedChange={onToggle}
					/>
				)}
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={
						canEdit
							? t("settings.resources.editItem", { name: skill.name })
							: t("settings.resources.viewItem", { name: skill.name })
					}
					onClick={() =>
						onOpen({
							kind: "skill",
							path: skill.path,
							title: skill.name,
							forceReadOnly: inherited,
						})
					}
				>
					{canEdit ? <Pencil /> : <Eye />}
				</Button>
				{!inherited && skill.deletable && onDelete && (
					<Button
						variant="ghost"
						size="icon-xs"
						disabled={busy}
						aria-label={t("settings.resources.deleteItem", { name: skill.name })}
						onClick={() =>
							onDelete({
								kind: "skill",
								path: skill.path,
								name: skill.name,
								extraFiles: skill.extraFiles,
							})
						}
					>
						<Trash2 />
					</Button>
				)}
			</div>
		</div>
	);
}

/** A skill shipped with the backend: read-only, switched with its built-in extension (D36). */
function BuiltinSkillRow({ skill, onOpen }: { skill: BuiltinSkillInfo; onOpen(target: EditorTarget): void }) {
	const { t } = useTranslation();
	return (
		<div className="flex items-start gap-3 py-3">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5 text-sm">
					<span className="font-mono">{skill.name}</span>
					<Badge variant="secondary" className="text-[10px]">
						{skill.enabled ? t("settings.resources.enabled") : t("settings.resources.disabled")}
					</Badge>
				</div>
				{skill.description && <p className="mt-0.5 text-xs text-muted-foreground">{skill.description}</p>}
				{skill.disabledReason && (
					<p className="mt-0.5 text-xs text-muted-foreground">
						{skill.disabledReason === "subagent-customize-off"
							? t("settings.resources.builtinNeedsSubagentCustomize")
							: t("settings.resources.builtinExtensionOff")}
					</p>
				)}
				<div className="mt-0.5 truncate font-mono text-xs text-muted-foreground">{skill.extensionId}</div>
			</div>
			<div className="flex shrink-0 items-center gap-1.5 pt-0.5">
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={t("settings.resources.viewItem", { name: skill.name })}
					onClick={() => onOpen({ kind: "skill", path: skill.path, title: skill.name, forceReadOnly: true })}
				>
					<Eye />
				</Button>
			</div>
		</div>
	);
}

function PromptRow({
	prompt,
	homeDir,
	inherited,
	busy,
	onToggle,
	onOpen,
	onDelete,
}: {
	prompt: ManagedPromptInfo;
	homeDir?: string;
	inherited?: boolean;
	busy?: boolean;
	onToggle?(enabled: boolean): void;
	onOpen(target: EditorTarget): void;
	onDelete?(target: DeleteTarget): void;
}) {
	const { t } = useTranslation();
	const canEdit = prompt.editable && !inherited;

	return (
		<div className="flex items-start gap-3 py-3">
			<div className="min-w-0 flex-1">
				<div className="flex flex-wrap items-center gap-1.5 text-sm">
					<span className="font-mono">/{prompt.name}</span>
					{prompt.argumentHint && (
						<span className="font-mono text-xs text-muted-foreground">{prompt.argumentHint}</span>
					)}
					<OriginBadge origin={prompt.origin} pkg={prompt.package} />
					{inherited && (
						<Badge variant="secondary" className="text-[10px]">
							{prompt.enabled ? t("settings.resources.enabled") : t("settings.resources.disabled")}
						</Badge>
					)}
				</div>
				{prompt.description && <p className="mt-0.5 text-xs text-muted-foreground">{prompt.description}</p>}
				{prompt.diagnostics?.length ? (
					<p className="mt-1 flex items-start gap-1 text-xs text-amber-600 dark:text-amber-400">
						<AlertTriangle className="mt-0.5 size-3 shrink-0" />
						<span>{prompt.diagnostics.join("; ")}</span>
					</p>
				) : null}
				<div className="mt-0.5 truncate font-mono text-xs text-muted-foreground" title={prompt.path}>
					{displayPath(prompt.path, homeDir)}
				</div>
			</div>
			<div className="flex shrink-0 items-center gap-1.5 pt-0.5">
				{!inherited && prompt.toggleable && onToggle && (
					<Switch
						checked={prompt.enabled}
						disabled={busy}
						aria-label={t("settings.resources.toggleItem", { name: `/${prompt.name}` })}
						onCheckedChange={onToggle}
					/>
				)}
				<Button
					variant="ghost"
					size="icon-xs"
					aria-label={
						canEdit
							? t("settings.resources.editItem", { name: `/${prompt.name}` })
							: t("settings.resources.viewItem", { name: `/${prompt.name}` })
					}
					onClick={() =>
						onOpen({
							kind: "prompt",
							path: prompt.path,
							title: `/${prompt.name}`,
							forceReadOnly: inherited,
						})
					}
				>
					{canEdit ? <Pencil /> : <Eye />}
				</Button>
				{!inherited && prompt.deletable && onDelete && (
					<Button
						variant="ghost"
						size="icon-xs"
						disabled={busy}
						aria-label={t("settings.resources.deleteItem", { name: `/${prompt.name}` })}
						onClick={() => onDelete({ kind: "prompt", path: prompt.path, name: `/${prompt.name}` })}
					>
						<Trash2 />
					</Button>
				)}
			</div>
		</div>
	);
}

function ResourceTextEditor({
	target,
	cwd,
	homeDir,
	onClose,
	onSaved,
}: {
	target: EditorTarget | undefined;
	cwd?: string;
	homeDir?: string;
	onClose(): void;
	onSaved(): void;
}) {
	const { t } = useTranslation();
	const [loaded, setLoaded] = useState<ResourceTextResult>();
	const [text, setText] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();
	const [conflict, setConflict] = useState(false);

	const load = async (activeTarget: EditorTarget) => {
		setError(undefined);
		setConflict(false);
		try {
			const res = await getClient().request("resources.readText", {
				kind: activeTarget.kind,
				path: activeTarget.path,
				cwd,
			});
			setLoaded(res);
			setText(res.text);
		} catch (err) {
			setError(errorMessage(err));
		}
	};

	// biome-ignore lint/correctness/useExhaustiveDependencies: reload whenever target changes
	useEffect(() => {
		if (target) {
			setLoaded(undefined);
			void load(target);
		} else {
			setLoaded(undefined);
		}
	}, [target]);

	const readOnly = Boolean(target?.forceReadOnly || (loaded && !loaded.editable));
	const dirty = loaded !== undefined && text !== loaded.text;

	const save = async () => {
		if (!target || !loaded || readOnly) return;
		setSaving(true);
		setError(undefined);
		try {
			await getClient().request("resources.writeText", {
				kind: target.kind,
				path: target.path,
				text,
				version: loaded.version,
				cwd,
			});
			onClose();
			onSaved();
		} catch (err) {
			setConflict(err instanceof AgentClientError && err.code === "conflict");
			setError(errorMessage(err));
		} finally {
			setSaving(false);
		}
	};

	const hint = target
		? target.kind === "context"
			? t("settings.resources.editorHintContext")
			: target.kind === "skill"
				? t("settings.resources.editorHintSkill")
				: t("settings.resources.editorHintPrompt")
		: "";

	return (
		<Dialog open={target !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="flex h-[min(760px,90vh)] flex-col gap-0 p-0 sm:max-w-3xl">
				<div className="border-b px-6 py-4 pr-12">
					<DialogTitle className="flex items-center gap-2 text-base">
						<span>
							{readOnly
								? t("settings.resources.viewTitle", { name: target?.title ?? "" })
								: t("settings.resources.editTitle", { name: target?.title ?? "" })}
						</span>
						{readOnly && (
							<Badge variant="outline" className="text-[10px]">
								{t("settings.resources.readOnlyBadge")}
							</Badge>
						)}
					</DialogTitle>
					<DialogDescription className="truncate font-mono text-xs" title={target?.path}>
						{target ? displayPath(target.path, homeDir) : ""}
					</DialogDescription>
				</div>
				<div className="min-h-0 flex-1 p-3">
					{loaded ? (
						<Textarea
							value={text}
							readOnly={readOnly}
							onChange={(e) => setText(e.target.value)}
							onKeyDown={(e) => {
								if (readOnly) return;
								if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
									e.preventDefault();
									void save();
								} else if (e.key === "Tab" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									const el = e.currentTarget;
									const { selectionStart, selectionEnd } = el;
									const next = `${text.slice(0, selectionStart)}  ${text.slice(selectionEnd)}`;
									setText(next);
									requestAnimationFrame(() => el.setSelectionRange(selectionStart + 2, selectionStart + 2));
								}
							}}
							aria-label={target?.title}
							spellCheck={false}
							autoComplete="off"
							className="field-sizing-fixed h-full resize-none font-mono text-xs leading-relaxed md:text-xs"
						/>
					) : (
						<p className="py-8 text-center text-sm text-muted-foreground">{error ?? t("common.loading")}</p>
					)}
				</div>
				<DialogFooter className="m-0 items-center px-6 py-3 sm:justify-between">
					<p className="min-w-0 flex-1 text-xs text-muted-foreground">
						{error && loaded ? (
							<span className="block max-h-16 overflow-y-auto font-mono whitespace-pre-wrap text-destructive">
								{error}
							</span>
						) : (
							hint
						)}
					</p>
					<div className="flex shrink-0 items-center gap-2">
						{conflict && target && (
							<Button type="button" variant="outline" size="sm" onClick={() => void load(target)}>
								<RotateCcw />
								{t("settings.modelsJson.reload")}
							</Button>
						)}
						<Button type="button" variant="ghost" size="sm" onClick={onClose}>
							{readOnly ? t("common.close") : t("common.cancel")}
						</Button>
						{!readOnly && (
							<Button type="button" size="sm" disabled={!loaded || !dirty || saving} onClick={() => void save()}>
								{saving && <Loader2 className="animate-spin" />}
								{t("common.save")}
							</Button>
						)}
					</div>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function CreateSkillDialog({
	open,
	scope,
	cwd,
	baseDir,
	homeDir,
	onClose,
	onCreated,
}: {
	open: boolean;
	scope: ResourceScope;
	cwd?: string;
	baseDir: string;
	homeDir?: string;
	onClose(): void;
	onCreated(): void;
}) {
	const { t } = useTranslation();
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [disableModelInvocation, setDisableModelInvocation] = useState(false);
	const [body, setBody] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		if (!open) return;
		setName("");
		setDescription("");
		setDisableModelInvocation(false);
		setBody("");
		setError(undefined);
	}, [open]);

	const trimmedName = name.trim();
	const trimmedDesc = description.trim();
	const nameValid = trimmedName.length > 0 && trimmedName.length <= 64 && SKILL_NAME_RE.test(trimmedName);
	const descValid = trimmedDesc.length > 0 && trimmedDesc.length <= 1024;
	const targetPreview =
		scope === "global"
			? `${displayPath(baseDir, homeDir)}/skills/${trimmedName || "<name>"}/SKILL.md`
			: `${displayPath(baseDir, homeDir)}/.argon/skills/${trimmedName || "<name>"}/SKILL.md`;

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		if (!nameValid || !descValid) return;
		setSaving(true);
		setError(undefined);
		try {
			await getClient().request("resources.createSkill", {
				scope,
				cwd: scope === "project" ? cwd : undefined,
				name: trimmedName,
				description: trimmedDesc,
				body,
				disableModelInvocation,
			});
			onClose();
			onCreated();
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="sm:max-w-xl">
				<form
					onSubmit={(e) => void submit(e)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
					}}
					className="space-y-4"
				>
					<DialogHeader>
						<DialogTitle>{t("settings.resources.createSkillTitle")}</DialogTitle>
						<DialogDescription className="truncate font-mono text-xs" title={targetPreview}>
							{targetPreview}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-1.5">
						<label htmlFor="skill-name" className="text-sm font-medium">
							{t("settings.resources.skillName")}
						</label>
						<Input
							id="skill-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="my-skill"
							spellCheck={false}
							autoComplete="off"
						/>
						<p className={name && !nameValid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
							{t("settings.resources.skillNameHint")}
						</p>
					</div>
					<div className="space-y-1.5">
						<label htmlFor="skill-description" className="text-sm font-medium">
							{t("settings.resources.skillDescription")}
						</label>
						<Input
							id="skill-description"
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							placeholder={t("settings.resources.skillDescriptionPlaceholder")}
						/>
						<p className="text-xs text-muted-foreground">{t("settings.resources.skillDescriptionHint")}</p>
					</div>
					<div className="flex items-center justify-between gap-4 rounded-md border px-3 py-2">
						<div>
							<div className="text-sm">{t("settings.resources.disableModelInvocation")}</div>
							<div className="text-xs text-muted-foreground">{t("settings.resources.disableModelInvocationHint")}</div>
						</div>
						<Switch
							checked={disableModelInvocation}
							onCheckedChange={setDisableModelInvocation}
							aria-label={t("settings.resources.disableModelInvocation")}
						/>
					</div>
					<div className="space-y-1.5">
						<label htmlFor="skill-body" className="text-sm font-medium">
							{t("settings.resources.instructions")}
						</label>
						<Textarea
							id="skill-body"
							value={body}
							onChange={(e) => setBody(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Tab" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									const el = e.currentTarget;
									const { selectionStart, selectionEnd } = el;
									const next = `${body.slice(0, selectionStart)}  ${body.slice(selectionEnd)}`;
									setBody(next);
									requestAnimationFrame(() => el.setSelectionRange(selectionStart + 2, selectionStart + 2));
								}
							}}
							rows={8}
							placeholder={t("settings.resources.skillBodyPlaceholder")}
							className="font-mono text-xs leading-relaxed"
						/>
					</div>
					{error && <p className="text-xs text-destructive">{error}</p>}
					<DialogFooter>
						<Button type="button" variant="ghost" size="sm" onClick={onClose}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" size="sm" disabled={!nameValid || !descValid || saving}>
							{saving && <Loader2 className="animate-spin" />}
							{t("settings.resources.create")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function CreatePromptDialog({
	open,
	scope,
	cwd,
	baseDir,
	homeDir,
	onClose,
	onCreated,
}: {
	open: boolean;
	scope: ResourceScope;
	cwd?: string;
	baseDir: string;
	homeDir?: string;
	onClose(): void;
	onCreated(): void;
}) {
	const { t } = useTranslation();
	const [name, setName] = useState("");
	const [description, setDescription] = useState("");
	const [argumentHint, setArgumentHint] = useState("");
	const [body, setBody] = useState("");
	const [saving, setSaving] = useState(false);
	const [error, setError] = useState<string>();

	useEffect(() => {
		if (!open) return;
		setName("");
		setDescription("");
		setArgumentHint("");
		setBody("");
		setError(undefined);
	}, [open]);

	const cleanName = name.trim().replace(/^\/+/, "");
	const nameValid = cleanName.length > 0 && cleanName.length <= 64 && PROMPT_NAME_RE.test(cleanName);
	const targetPreview =
		scope === "global"
			? `${displayPath(baseDir, homeDir)}/prompts/${cleanName || "<name>"}.md`
			: `${displayPath(baseDir, homeDir)}/.argon/prompts/${cleanName || "<name>"}.md`;

	const submit = async (e: FormEvent) => {
		e.preventDefault();
		if (!nameValid) return;
		setSaving(true);
		setError(undefined);
		try {
			await getClient().request("resources.createPrompt", {
				scope,
				cwd: scope === "project" ? cwd : undefined,
				name: cleanName,
				description: description.trim() || undefined,
				argumentHint: argumentHint.trim() || undefined,
				body,
			});
			onClose();
			onCreated();
		} catch (err) {
			setError(errorMessage(err));
		} finally {
			setSaving(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={(next) => !next && onClose()}>
			<DialogContent className="sm:max-w-xl">
				<form
					onSubmit={(e) => void submit(e)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && e.nativeEvent.isComposing) e.preventDefault();
					}}
					className="space-y-4"
				>
					<DialogHeader>
						<DialogTitle>{t("settings.resources.createPromptTitle")}</DialogTitle>
						<DialogDescription className="truncate font-mono text-xs" title={targetPreview}>
							/{cleanName || "<name>"} · {targetPreview}
						</DialogDescription>
					</DialogHeader>
					<div className="space-y-1.5">
						<label htmlFor="prompt-name" className="text-sm font-medium">
							{t("settings.resources.promptName")}
						</label>
						<Input
							id="prompt-name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							placeholder="review"
							spellCheck={false}
							autoComplete="off"
						/>
						<p className={name && !nameValid ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
							{t("settings.resources.promptNameHint")}
						</p>
					</div>
					<div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
						<div className="space-y-1.5">
							<label htmlFor="prompt-description" className="text-sm font-medium">
								{t("settings.resources.promptDescription")}
							</label>
							<Input
								id="prompt-description"
								value={description}
								onChange={(e) => setDescription(e.target.value)}
								placeholder={t("settings.resources.optional")}
							/>
						</div>
						<div className="space-y-1.5">
							<label htmlFor="prompt-argument-hint" className="text-sm font-medium">
								{t("settings.resources.promptArgumentHint")}
							</label>
							<Input
								id="prompt-argument-hint"
								value={argumentHint}
								onChange={(e) => setArgumentHint(e.target.value)}
								placeholder="<file> [focus]"
								spellCheck={false}
							/>
						</div>
					</div>
					<div className="space-y-1.5">
						<label htmlFor="prompt-body" className="text-sm font-medium">
							{t("settings.resources.promptBody")}
						</label>
						<Textarea
							id="prompt-body"
							value={body}
							onChange={(e) => setBody(e.target.value)}
							onKeyDown={(e) => {
								if (e.key === "Tab" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									const el = e.currentTarget;
									const { selectionStart, selectionEnd } = el;
									const next = `${body.slice(0, selectionStart)}  ${body.slice(selectionEnd)}`;
									setBody(next);
									requestAnimationFrame(() => el.setSelectionRange(selectionStart + 2, selectionStart + 2));
								}
							}}
							rows={8}
							placeholder={t("settings.resources.promptBodyPlaceholder")}
							className="font-mono text-xs leading-relaxed"
						/>
						<p className="text-xs text-muted-foreground">{t("settings.resources.promptArgsHint")}</p>
					</div>
					{error && <p className="text-xs text-destructive">{error}</p>}
					<DialogFooter>
						<Button type="button" variant="ghost" size="sm" onClick={onClose}>
							{t("common.cancel")}
						</Button>
						<Button type="submit" size="sm" disabled={!nameValid || saving}>
							{saving && <Loader2 className="animate-spin" />}
							{t("settings.resources.create")}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function DeleteResourceDialog({
	target,
	cwd,
	homeDir,
	onClose,
	onDeleted,
}: {
	target: DeleteTarget | undefined;
	cwd?: string;
	homeDir?: string;
	onClose(): void;
	onDeleted(): void;
}) {
	const { t } = useTranslation();
	const [busy, setBusy] = useState(false);

	const confirmDelete = async () => {
		if (!target) return;
		setBusy(true);
		try {
			await getClient().request("resources.delete", { kind: target.kind, path: target.path, cwd });
			onClose();
			onDeleted();
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			setBusy(false);
		}
	};

	return (
		<Dialog open={target !== undefined} onOpenChange={(open) => !open && onClose()}>
			<DialogContent className="sm:max-w-md">
				<DialogHeader>
					<DialogTitle>{t("settings.resources.deleteTitle", { name: target?.name ?? "" })}</DialogTitle>
					<DialogDescription>{t("settings.resources.deleteDescription")}</DialogDescription>
				</DialogHeader>
				{target && (
					<div className="space-y-2 text-xs">
						<div className="rounded-md bg-muted px-3 py-2 font-mono break-all text-muted-foreground">
							{displayPath(target.path, homeDir)}
						</div>
						{target.extraFiles && target.extraFiles.length > 0 && (
							<div className="space-y-1">
								<p className="font-medium text-destructive">
									{t("settings.resources.deleteExtraFiles", { count: target.extraFiles.length })}
								</p>
								<ul className="max-h-28 overflow-y-auto rounded-md border px-3 py-2 font-mono text-muted-foreground">
									{target.extraFiles.map((file) => (
										<li key={file} className="truncate">
											{file}
										</li>
									))}
								</ul>
							</div>
						)}
					</div>
				)}
				<DialogFooter>
					<Button type="button" variant="ghost" size="sm" onClick={onClose} disabled={busy}>
						{t("common.cancel")}
					</Button>
					<Button type="button" variant="destructive" size="sm" onClick={() => void confirmDelete()} disabled={busy}>
						{busy && <Loader2 className="animate-spin" />}
						{t("settings.resources.deleteConfirm")}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function LegacyResourceList({ label, items }: { label: string; items: string[] }) {
	return (
		<div className="py-3">
			<div className="text-sm">
				{label} <span className="text-muted-foreground">{formatNumber(items.length)}</span>
			</div>
			{items.length > 0 && (
				<ul className="mt-1.5 space-y-1">
					{items.map((item) => (
						<li key={item} className="truncate font-mono text-xs text-muted-foreground" title={item}>
							{item}
						</li>
					))}
				</ul>
			)}
		</div>
	);
}

function LegacyResourceScope({ scope }: { scope: ResourceSettings }) {
	const { t } = useTranslation();
	return (
		<Group title={scope.scope === "global" ? t("settings.resources.global") : t("settings.resources.project")}>
			<div className="truncate py-2.5 font-mono text-xs text-muted-foreground" title={scope.path}>
				{scope.path}
			</div>
			<LegacyResourceList label={t("settings.resources.packages")} items={scope.packages} />
			<LegacyResourceList label={t("settings.resources.extensions")} items={scope.extensions} />
			<LegacyResourceList label={t("settings.resources.skills")} items={scope.skills} />
			<LegacyResourceList label={t("settings.resources.prompts")} items={scope.prompts} />
		</Group>
	);
}

function LegacyResourcesSection() {
	const { t } = useTranslation();
	const resources = useSettings((s) => s.settings?.resources);
	const cwd = useSettings((s) => s.cwd);
	if (!resources) return <Loading />;
	return (
		<>
			{resources.map((scope) => (
				<LegacyResourceScope key={scope.scope} scope={scope} />
			))}
			<p className="mb-6 text-xs text-muted-foreground">
				{cwd ? t("settings.resources.readOnly") : t("settings.resources.readOnlyAndOpenSession")}
			</p>
		</>
	);
}

export function ResourcesSection() {
	const { t } = useTranslation();
	const connection = useApp((s) => s.connection);
	const homeDir = useApp((s) => s.environment?.homeDir);
	const supported = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("resources.manage"),
	);
	const scope = useSettings((s) => s.scope);
	const cwd = useSettings((s) => s.cwd);

	const [snapshot, setSnapshot] = useState<ManagedResourcesSnapshot>();
	const [error, setError] = useState<string>();
	const [revision, setRevision] = useState(0);
	const [busy, setBusy] = useState(false);
	const [skillFilter, setSkillFilter] = useState("");
	const [editor, setEditor] = useState<EditorTarget>();
	const [creatingSkill, setCreatingSkill] = useState(false);
	const [creatingPrompt, setCreatingPrompt] = useState(false);
	const [deleting, setDeleting] = useState<DeleteTarget>();

	// biome-ignore lint/correctness/useExhaustiveDependencies: explicit refreshes cancel stale requests
	useEffect(() => {
		if (!supported || connection?.status !== "connected") return;
		const client = getClient();
		let active = true;
		let sequence = 0;
		let timer: ReturnType<typeof setTimeout> | undefined;
		const refresh = async () => {
			const request = ++sequence;
			clearTimeout(timer);
			try {
				const next = await client.request("resources.list", { cwd });
				if (!active || request !== sequence) return;
				setSnapshot(next);
				setError(undefined);
				if (next.pendingSessions.length) {
					timer = setTimeout(() => void refresh(), 2000);
				}
			} catch (err) {
				if (active && request === sequence) setError(errorMessage(err));
			}
		};
		void refresh();
		const unsubscribe = client.onGlobalEvent((event) => {
			if (
				event.type === "resources_changed" ||
				event.type === "packages_changed" ||
				event.type === "projects_changed" ||
				event.type === "extensions_changed"
			) {
				void refresh();
			}
		});
		return () => {
			active = false;
			clearTimeout(timer);
			unsubscribe();
		};
	}, [supported, connection, cwd, revision]);

	if (!supported) return <LegacyResourcesSection />;
	if (!snapshot && !error) return <Loading />;

	const activeScope: ResourceScope = scope === "project" && cwd ? "project" : "global";
	const refreshList = () => setRevision((r) => r + 1);

	const toggleResource = async (
		kind: "skill" | "prompt",
		path: string,
		targetScope: ResourceScope,
		enabled: boolean,
	) => {
		setBusy(true);
		try {
			await getClient().request("resources.setEnabled", {
				kind,
				path,
				scope: targetScope,
				cwd: targetScope === "project" ? cwd : undefined,
				enabled,
			});
			refreshList();
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			setBusy(false);
		}
	};

	const reloadSessions = async () => {
		setBusy(true);
		try {
			await getClient().request("extensions.reload", {});
			refreshList();
		} catch (err) {
			toast.error(errorMessage(err));
		} finally {
			setBusy(false);
		}
	};

	if (error && !snapshot) {
		return (
			<>
				<ScopeSwitch />
				<p role="alert" className="text-sm text-destructive">
					{error}
				</p>
			</>
		);
	}
	if (!snapshot) return null;

	const globalContexts = snapshot.contextFiles.filter((f) => f.role === "global");
	const projectContexts = snapshot.contextFiles.filter((f) => f.role === "project");
	const inheritedContexts = snapshot.contextFiles.filter((f) => f.role !== "project");

	const scopedSkills = snapshot.skills.filter((s) => s.scope === activeScope);
	const inheritedSkills = activeScope === "project" ? snapshot.skills.filter((s) => s.scope === "global") : [];
	const query = skillFilter.trim().toLowerCase();
	const visibleSkills = query
		? scopedSkills.filter((s) => s.name.toLowerCase().includes(query) || s.description.toLowerCase().includes(query))
		: scopedSkills;

	const scopedPrompts = snapshot.prompts.filter((p) => p.scope === activeScope);
	const inheritedPrompts = activeScope === "project" ? snapshot.prompts.filter((p) => p.scope === "global") : [];

	const createBaseDir =
		activeScope === "project" ? (snapshot.projectDir ?? cwd ?? snapshot.globalDir) : snapshot.globalDir;

	return (
		<>
			<ScopeSwitch />
			{error && (
				<p role="alert" className="mb-4 text-sm text-destructive">
					{error}
				</p>
			)}
			{snapshot.pendingSessions.length > 0 && (
				<div className="mb-4 flex items-center justify-between gap-3 rounded-lg border px-3 py-2 text-xs text-muted-foreground">
					<span>{t("settings.resources.pending", { count: snapshot.pendingSessions.length })}</span>
					<Button variant="outline" size="xs" disabled={busy} onClick={() => void reloadSessions()}>
						<RefreshCw />
						{t("settings.extensions.reload")}
					</Button>
				</div>
			)}
			{activeScope === "project" && snapshot.projectTrusted === false && (
				<p className="mb-4 rounded-lg border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
					{t("settings.resources.untrustedNotice")}
				</p>
			)}
			{snapshot.warnings.map((warning) => (
				<p key={warning} className="mb-3 text-xs text-destructive">
					{warning}
				</p>
			))}

			{/* Instructions (AGENTS.md / CLAUDE.md) */}
			<section className="mb-6">
				<SectionHeader title={t("settings.resources.instructionsTitle")} />
				<p className="mb-2 text-xs text-muted-foreground">{t("settings.resources.instructionsDescription")}</p>
				<div className="divide-y rounded-lg border px-4">
					{(activeScope === "global" ? globalContexts : projectContexts).map((file) => (
						<ContextFileRow
							key={`${file.role}:${file.path}`}
							file={file}
							homeDir={homeDir}
							onOpen={setEditor}
							onDelete={setDeleting}
						/>
					))}
				</div>
				{activeScope === "project" && inheritedContexts.length > 0 && (
					<div className="mt-3">
						<div className="mb-1.5 text-xs text-muted-foreground">{t("settings.resources.inheritedContext")}</div>
						<div className="divide-y rounded-lg border px-4">
							{inheritedContexts.map((file) => (
								<ContextFileRow
									key={`${file.role}:${file.path}`}
									file={file}
									homeDir={homeDir}
									readOnlyView
									onOpen={setEditor}
								/>
							))}
						</div>
					</div>
				)}
			</section>

			{/* Skills */}
			<section className="mb-6">
				<SectionHeader
					title={t("settings.resources.skills")}
					action={
						<Button variant="outline" size="xs" onClick={() => setCreatingSkill(true)}>
							<Plus />
							{t("settings.resources.newSkill")}
						</Button>
					}
				/>
				{scopedSkills.length >= 6 && (
					<Input
						value={skillFilter}
						onChange={(e) => setSkillFilter(e.target.value)}
						placeholder={t("settings.resources.filterSkills")}
						className="mb-2 h-8 text-xs"
					/>
				)}
				<div className="divide-y rounded-lg border px-4">
					{visibleSkills.length === 0 ? (
						<p className="py-4 text-center text-xs text-muted-foreground">
							{scopedSkills.length === 0
								? t("settings.resources.emptySkills")
								: t("settings.resources.noMatchingSkills")}
						</p>
					) : (
						visibleSkills.map((skill) => (
							<SkillRow
								key={skill.path}
								skill={skill}
								homeDir={homeDir}
								busy={busy}
								onToggle={(enabled) => void toggleResource("skill", skill.path, activeScope, enabled)}
								onOpen={setEditor}
								onDelete={setDeleting}
							/>
						))
					)}
				</div>
				{activeScope === "project" && inheritedSkills.length > 0 && (
					<div className="mt-3">
						<div className="mb-1.5 text-xs text-muted-foreground">{t("settings.resources.inheritedGlobal")}</div>
						<div className="divide-y rounded-lg border px-4">
							{inheritedSkills.map((skill) => (
								<SkillRow key={skill.path} skill={skill} homeDir={homeDir} inherited onOpen={setEditor} />
							))}
						</div>
					</div>
				)}
				{!!snapshot.builtinSkills?.length && (
					<div className="mt-3">
						<div className="mb-1.5 text-xs text-muted-foreground">{t("settings.resources.builtinSkills")}</div>
						<div className="divide-y rounded-lg border px-4">
							{snapshot.builtinSkills.map((skill) => (
								<BuiltinSkillRow key={skill.path} skill={skill} onOpen={setEditor} />
							))}
						</div>
					</div>
				)}
			</section>

			{/* Prompt Templates */}
			<section className="mb-2">
				<SectionHeader
					title={t("settings.resources.prompts")}
					action={
						<Button variant="outline" size="xs" onClick={() => setCreatingPrompt(true)}>
							<Plus />
							{t("settings.resources.newPrompt")}
						</Button>
					}
				/>
				<div className="divide-y rounded-lg border px-4">
					{scopedPrompts.length === 0 ? (
						<p className="py-4 text-center text-xs text-muted-foreground">{t("settings.resources.emptyPrompts")}</p>
					) : (
						scopedPrompts.map((prompt) => (
							<PromptRow
								key={prompt.path}
								prompt={prompt}
								homeDir={homeDir}
								busy={busy}
								onToggle={(enabled) => void toggleResource("prompt", prompt.path, activeScope, enabled)}
								onOpen={setEditor}
								onDelete={setDeleting}
							/>
						))
					)}
				</div>
				{activeScope === "project" && inheritedPrompts.length > 0 && (
					<div className="mt-3">
						<div className="mb-1.5 text-xs text-muted-foreground">{t("settings.resources.inheritedGlobal")}</div>
						<div className="divide-y rounded-lg border px-4">
							{inheritedPrompts.map((prompt) => (
								<PromptRow key={prompt.path} prompt={prompt} homeDir={homeDir} inherited onOpen={setEditor} />
							))}
						</div>
					</div>
				)}
			</section>

			<ResourceTextEditor
				target={editor}
				cwd={cwd}
				homeDir={homeDir}
				onClose={() => setEditor(undefined)}
				onSaved={refreshList}
			/>
			<CreateSkillDialog
				open={creatingSkill}
				scope={activeScope}
				cwd={cwd}
				baseDir={createBaseDir}
				homeDir={homeDir}
				onClose={() => setCreatingSkill(false)}
				onCreated={refreshList}
			/>
			<CreatePromptDialog
				open={creatingPrompt}
				scope={activeScope}
				cwd={cwd}
				baseDir={createBaseDir}
				homeDir={homeDir}
				onClose={() => setCreatingPrompt(false)}
				onCreated={refreshList}
			/>
			<DeleteResourceDialog
				target={deleting}
				cwd={cwd}
				homeDir={homeDir}
				onClose={() => setDeleting(undefined)}
				onDeleted={refreshList}
			/>
		</>
	);
}
