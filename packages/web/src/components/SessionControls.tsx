import type { SessionState } from "@argonium/shared";
import { Shield, ShieldAlert, ShieldCheck } from "lucide-react";
import { useTranslation } from "react-i18next";
import { ModelCombobox } from "@/components/ModelCombobox";
import { Button } from "@/components/ui/button";
import {
	DropdownMenu,
	DropdownMenuContent,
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

/** Shared look of the composer toolbar's pickers. */
export const toolbarButton =
	"h-7 rounded-lg px-2 text-xs font-normal text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground";

export function ModelPicker({ session }: { session: SessionState }) {
	const setModel = useApp((s) => s.setModel);
	const setThinkingLevel = useApp((s) => s.setThinkingLevel);
	return (
		<ModelCombobox
			value={
				session.model && session.modelPool
					? { provider: session.modelPool, id: session.model.id, pool: true }
					: session.model
			}
			cwd={session.cwd}
			onChange={(model, thinkingLevel) =>
				void setModel(model).then(() => (thinkingLevel ? setThinkingLevel(thinkingLevel) : undefined))
			}
			className={`${toolbarButton} min-w-0 max-w-48 gap-1 [&>svg]:size-3.5`}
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
	const sandbox = useApp((s) => s.environment?.sandbox);
	const mode = session.permissionMode;
	const modeLabel =
		mode === "read-only"
			? t("chat.readOnly")
			: mode === "full-access"
				? t("chat.fullAccess")
				: t("chat.workspaceWrite");
	const sandboxSubtitle = !sandbox
		? t("chat.workspaceWriteDescription")
		: !sandbox.supported
			? t("chat.sandboxUnavailableFallback")
			: sandbox.reason
				? t("chat.sandboxFailed", { reason: sandbox.reason })
				: sandbox.enforcement === "partial" && !sandbox.networkIsolation
					? t("chat.sandboxPartial")
					: t("chat.workspaceWriteDescription");
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant="ghost"
					size="sm"
					className={toolbarButton}
					title={`${t("chat.permissionMode")}: ${modeLabel}`}
					aria-label={modeLabel}
				>
					{mode === "read-only" ? (
						<Shield />
					) : mode === "full-access" ? (
						<ShieldAlert className="text-amber-600 dark:text-amber-400" />
					) : (
						<ShieldCheck />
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
			<DropdownMenuContent align="end" className="w-72">
				<DropdownMenuLabel>{t("chat.permissionMode")}</DropdownMenuLabel>
				<DropdownMenuSeparator />
				<DropdownMenuRadioGroup
					value={mode}
					onValueChange={(v) => void setPermissionMode(v as SessionState["permissionMode"])}
				>
					<DropdownMenuRadioItem value="read-only">
						<div>
							<div>{t("chat.readOnly")}</div>
							<div className="text-xs text-muted-foreground">{t("chat.readOnlyDescription")}</div>
						</div>
					</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="workspace-write">
						<div>
							<div>{t("chat.workspaceWrite")}</div>
							<div
								className={cn(
									"text-xs text-muted-foreground",
									sandbox?.supported && sandbox.reason && "text-destructive",
								)}
							>
								{sandboxSubtitle}
							</div>
						</div>
					</DropdownMenuRadioItem>
					<DropdownMenuRadioItem value="full-access">
						<div>
							<div className="text-amber-600 dark:text-amber-400">{t("chat.fullAccess")}</div>
							<div className="text-xs text-muted-foreground">{t("chat.fullAccessDescription")}</div>
						</div>
					</DropdownMenuRadioItem>
				</DropdownMenuRadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
