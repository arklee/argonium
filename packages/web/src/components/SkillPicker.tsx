import type { SessionSkill } from "@argonium/shared";
import { BookOpen, RefreshCw, Search, Settings2 } from "lucide-react";
import { memo, useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { toolbarButton } from "@/components/SessionControls";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Switch } from "@/components/ui/switch";
import { formatNumber } from "@/lib/format";
import { useApp } from "@/stores/app";
import { openSettings } from "@/stores/settings";

function SkillRow({ skill, disabled }: { skill: SessionSkill; disabled: boolean }) {
	const { t } = useTranslation();
	const id = useId();
	const setSkillEnabled = useApp((s) => s.setSkillEnabled);
	const [busy, setBusy] = useState(false);
	return (
		<label
			htmlFor={id}
			className="flex cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 hover:bg-accent"
			title={[skill.description, skill.path].join("\n")}
		>
			<span className="min-w-0 flex-1">
				<span className="flex items-center gap-1.5 text-sm">
					<span className="truncate">{skill.name}</span>
					{skill.disableModelInvocation && (
						<span className="shrink-0 text-xs text-muted-foreground">{t("settings.resources.manualOnly")}</span>
					)}
					{skill.pending && (
						<span className="shrink-0 text-xs text-muted-foreground" title={t("skillPicker.pendingTitle")}>
							· {t("skillPicker.pending")}
						</span>
					)}
				</span>
				<span className="block truncate text-xs text-muted-foreground">{skill.description}</span>
			</span>
			<Switch
				id={id}
				aria-label={skill.name}
				checked={skill.enabled}
				disabled={disabled || busy}
				onCheckedChange={(enabled) => {
					setBusy(true);
					void setSkillEnabled(skill.path, enabled).finally(() => setBusy(false));
				}}
			/>
		</label>
	);
}

export const SkillPicker = memo(function SkillPicker({
	skills,
	disabled,
}: {
	skills: SessionSkill[];
	disabled: boolean;
}) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	const [filter, setFilter] = useState("");
	const canReload = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("sessions.reloadResources"),
	);
	const canManage = useApp(
		(s) => s.connection?.status === "connected" && s.connection.capabilities.includes("resources.manage"),
	);
	const reload = useApp((s) => s.reloadSessionResources);
	const [reloading, setReloading] = useState(false);
	const enabled = skills.filter((s) => s.enabled).length;
	const title = t("skillPicker.title", { enabled, total: skills.length });
	const query = filter.trim().toLowerCase();
	const visible = query
		? skills.filter((s) => s.name.toLowerCase().includes(query) || s.description.toLowerCase().includes(query))
		: skills;

	return (
		<Popover
			open={open}
			onOpenChange={(next) => {
				setOpen(next);
				if (next) setFilter("");
			}}
		>
			<PopoverTrigger asChild>
				<Button variant="ghost" size="sm" className={toolbarButton} title={title} aria-label={title}>
					<BookOpen />
					<span className="@max-xl/header:hidden">{t("skillPicker.label", { enabled })}</span>
				</Button>
			</PopoverTrigger>
			<PopoverContent
				align="end"
				aria-label={t("skillPicker.heading")}
				className="flex max-h-(--radix-popover-content-available-height) w-80 max-w-[95vw] flex-col p-1"
			>
				<div className="flex items-center justify-between px-2 py-1.5 text-sm font-medium">
					{t("skillPicker.heading")}
					<span className="text-xs font-normal text-muted-foreground tabular-nums">
						{formatNumber(enabled)} / {formatNumber(skills.length)}
					</span>
				</div>
				{(skills.length >= 6 || filter) && (
					<div className="mx-1 mb-1 flex items-center gap-2 rounded-md bg-muted/60 px-2 focus-within:ring-1 focus-within:ring-ring/50">
						<Search className="size-3.5 shrink-0 text-muted-foreground" />
						<input
							type="search"
							value={filter}
							onChange={(e) => setFilter(e.target.value)}
							placeholder={t("settings.resources.filterSkills")}
							aria-label={t("settings.resources.filterSkills")}
							className="h-8 min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-muted-foreground"
						/>
					</div>
				)}
				<div className="max-h-80 overflow-y-auto">
					{visible.length === 0 && (
						<p className="px-2 py-3 text-center text-xs text-muted-foreground">
							{skills.length ? t("settings.resources.noMatchingSkills") : t("skillPicker.empty")}
						</p>
					)}
					{visible.map((skill) => (
						<SkillRow key={skill.path} skill={skill} disabled={disabled || reloading} />
					))}
				</div>
				<p className="mt-1 border-t px-2 py-1.5 text-xs text-muted-foreground">{t("skillPicker.note")}</p>
				{canReload && (
					<Button
						variant="ghost"
						size="sm"
						className="h-auto justify-start py-1.5 text-left whitespace-normal"
						disabled={disabled || reloading}
						aria-busy={reloading}
						onClick={() => {
							setReloading(true);
							void reload().finally(() => setReloading(false));
						}}
					>
						<RefreshCw className={reloading ? "animate-spin" : undefined} />
						<span>
							{t("skillPicker.reload")}
							<span className="block text-xs font-normal text-muted-foreground">{t("skillPicker.reloadScope")}</span>
						</span>
					</Button>
				)}
				{canManage && (
					<Button
						variant="ghost"
						size="sm"
						className="justify-start"
						onClick={() => {
							setOpen(false);
							openSettings("resources");
						}}
					>
						<Settings2 />
						{t("skillPicker.manage")}
					</Button>
				)}
			</PopoverContent>
		</Popover>
	);
});
