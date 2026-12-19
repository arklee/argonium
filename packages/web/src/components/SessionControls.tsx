import type { PermissionMode, SessionState } from "@argonium/shared";
import { Settings2, Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ModelCombobox } from "@/components/ModelCombobox";
import { FullAccessDialog, usePermissionModes } from "@/components/PermissionMode";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuRadioGroup,
	DropdownMenuRadioItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectTrigger,
	SelectValue,
} from "@/components/ui/select";
import { thinkingPreferenceLabel } from "@/lib/format";
import { canSaveMax, selectableLevels } from "@/lib/thinking-options";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app";
import { useSettings } from "@/stores/settings";

/** Shared look of the composer toolbar's pickers. */
export const toolbarButton =
	"h-7 rounded-lg px-2 text-xs font-normal text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground";

export function ModelPicker({ session }: { session: SessionState }) {
	const setModel = useApp((s) => s.setModel);
	const allowTemporary = useApp((s) => s.hasCapability("models.preferences"));
	return (
		<ModelCombobox
			align="start"
			compact
			value={session.model}
			cwd={session.cwd}
			allowTemporary={allowTemporary}
			running={session.status === "running" && allowTemporary}
			onChange={(model, level, sessionOnly) => void setModel(model, level, sessionOnly)}
			className={`${toolbarButton} min-w-0 max-w-64 gap-1 font-medium text-foreground/85 [&>svg]:size-3.5`}
		/>
	);
}

export function ThinkingPicker({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const setThinkingLevel = useApp((s) => s.setThinkingLevel);
	const supportsMax = useApp((s) => canSaveMax(s.connection));
	const levels = selectableLevels(session.availableThinkingLevels, supportsMax);
	// A restored max session on a legacy backend can still switch to its only other level.
	if (!levels.length || (levels.length === 1 && levels[0] === session.thinkingLevel)) return null;
	return (
		<Select value={session.thinkingLevel} onValueChange={(v) => void setThinkingLevel(v)}>
			<SelectTrigger
				size="sm"
				title={t("chat.thinking")}
				className={`${toolbarButton} gap-1 border-none bg-transparent shadow-none hover:bg-muted dark:bg-transparent dark:hover:bg-muted/50 [&_svg]:size-3.5`}
			>
				{/* Explicit label: Radix fills an empty SelectValue a frame late, which jolts the toolbar on remount. */}
				<SelectValue>
					{session.thinkingLevel ? thinkingPreferenceLabel(session.thinkingLevel, t, supportsMax) : null}
				</SelectValue>
			</SelectTrigger>
			<SelectContent position="popper" align="end">
				<SelectGroup>
					<SelectLabel>{t("chat.thinking")}</SelectLabel>
					{levels.map((level) => (
						<SelectItem key={level} value={level}>
							{thinkingPreferenceLabel(level, t, supportsMax)}
						</SelectItem>
					))}
				</SelectGroup>
			</SelectContent>
		</Select>
	);
}

export function PermissionPicker({ session }: { session: SessionState }) {
	const { t } = useTranslation();
	const setPermissionMode = useApp((s) => s.setPermissionMode);
	const { modes, sandbox } = usePermissionModes();
	const [confirmFor, setConfirmFor] = useState<string>();
	const scoped = useApp((s) => s.hasCapability("permissions.scopes"));
	const mode = session.permissionMode;
	const modeLabel = modes[mode].label;
	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant="ghost"
						size="sm"
						className={cn(
							toolbarButton,
							mode === "full-access" && "bg-amber-500/10 text-amber-800 ring-1 ring-amber-500/30 dark:text-amber-300",
						)}
						title={`${modeLabel} · ${modes[mode].status}\n${modes[mode].detail}`}
						aria-label={modeLabel}
					>
						{mode === "read-only" ? (
							<Shield />
						) : mode === "full-access" ? (
							<ShieldAlert className="text-amber-600 dark:text-amber-400" />
						) : (
							<ShieldCheck className={cn(sandbox && !sandbox.supported && "text-amber-600 dark:text-amber-400")} />
						)}
						<span className="@max-[28rem]/toolbar:hidden">{modeLabel}</span>
						<span className="hidden @min-[18rem]/toolbar:@max-[28rem]/toolbar:inline">
							{mode === "workspace-write"
								? t("chat.writeShort")
								: mode === "full-access"
									? t("chat.fullShort")
									: modeLabel}
						</span>
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align="end" className="w-80 max-w-[calc(100vw-1.5rem)]">
					<DropdownMenuLabel className="text-xs text-muted-foreground">{t("access.current")}</DropdownMenuLabel>
					{session.planMode?.active && (
						<p className="px-2 py-1 text-xs text-muted-foreground">{t("access.planning")}</p>
					)}
					<DropdownMenuRadioGroup
						value={mode}
						onValueChange={(next) => {
							if (next === mode) return;
							if (next === "full-access") setConfirmFor(session.sessionId);
							else void setPermissionMode(next as PermissionMode);
						}}
					>
						{(Object.keys(modes) as PermissionMode[]).map((value) => {
							const item = modes[value];
							return (
								<DropdownMenuRadioItem value={value} key={value} className="items-start py-2">
									<div className="flex-1 space-y-1">
										<div className="flex items-center justify-between gap-2">
											<span
												className={cn("font-medium", value === "full-access" && "text-amber-700 dark:text-amber-400")}
											>
												{item.label}
											</span>
											<span className="text-[11px] text-muted-foreground">{item.status}</span>
										</div>
										<p className="text-xs leading-5 text-muted-foreground">{item.detail}</p>
									</div>
								</DropdownMenuRadioItem>
							);
						})}
					</DropdownMenuRadioGroup>
					{scoped && (
						<>
							<DropdownMenuSeparator />
							<DropdownMenuItem onSelect={() => useSettings.getState().show("permissions", session.cwd, "global")}>
								<Settings2 />
								{t("access.manage")}
							</DropdownMenuItem>
						</>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
			<FullAccessDialog
				open={confirmFor === session.sessionId}
				close={() => setConfirmFor(undefined)}
				confirm={() => void setPermissionMode("full-access")}
			/>
		</>
	);
}
