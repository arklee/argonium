import type { ToolDisplay } from "@argonium/shared";
import {
	Ban,
	Bot,
	CircleDashed,
	Code,
	FileMinus,
	FilePen,
	FilePlus,
	FileText,
	FolderOpen,
	Globe,
	Hand,
	ImageIcon,
	Loader2,
	type LucideIcon,
	Search,
	TerminalSquare,
	TriangleAlert,
	Wrench,
} from "lucide-react";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import type { CategoryCount } from "@/lib/transcript/types";
import { cn } from "@/lib/utils";
import { mediaKind } from "@/tools/registry";

type ProcessAction = Extract<ToolDisplay, { kind: "process" }>["action"];

const PROCESS_VERBS: Record<ProcessAction, "tools.inspectProcess" | "tools.sendInput" | "tools.stopProcess"> = {
	poll: "tools.inspectProcess",
	write: "tools.sendInput",
	stop: "tools.stopProcess",
};

/** "Edited a file, read files, ran commands": the first three kinds, in order. */
export function usePhrase(): (counts: readonly CategoryCount[]) => string {
	const { t } = useTranslation();
	return useCallback(
		(counts) => {
			const clauses = counts
				.slice(0, 3)
				.map(({ category, title, count }) =>
					category === "process"
						? t(PROCESS_VERBS[(title as ProcessAction | undefined) ?? "poll"] ?? "tools.inspectProcess")
						: category === "other"
							? t("tools.phrase.other", { title: title ?? "" })
							: t(`tools.phrase.${category}`, { count }),
				);
			const text = clauses.join(t("tools.phrase.separator"));
			return text.charAt(0).toUpperCase() + text.slice(1);
		},
		[t],
	);
}

type VerbKey =
	| "file_add"
	| "file_change"
	| "file_delete"
	| "file_move"
	| "file_read"
	| "file_write"
	| "imagegen"
	| "list"
	| "script"
	| "search"
	| "search_files"
	| "shell"
	| "subagent"
	| "web_search";

function verbKeyOf(display: ToolDisplay, name: string, source?: string): VerbKey | undefined {
	switch (display.kind) {
		case "file_read":
			return "file_read";
		case "search":
			if (display.mode === "list") return "list";
			return display.mode === "files" ? "search_files" : "search";
		case "file_change": {
			if (display.files.length === 1) {
				const op = display.files[0]?.op;
				if (op === "add") return "file_add";
				if (op === "delete") return "file_delete";
				if (op === "move") return "file_move";
				if (!op && name === "write") return "file_write";
			} else if (display.files.length === 0 && name === "write") {
				return "file_write";
			}
			return "file_change";
		}
		case "shell":
			return "shell";
		case "script":
		case "script_wait":
			return "script";
		case "subagent":
		case "agent":
			return "subagent";
		case "generic":
			return mediaKind(source, name);
		default:
			return undefined;
	}
}

/** State-aware verb for a call's row ("Reading" -> "Read", "Editing" -> "Edited"). */
export function useToolVerb(): (display: ToolDisplay, name: string, active?: boolean, source?: string) => string {
	const { t } = useTranslation();
	return useCallback(
		(display, name, active = false, source) => {
			if (display.kind === "process") return t(PROCESS_VERBS[display.action] ?? "tools.inspectProcess");
			const key = verbKeyOf(display, name, source);
			if (!key) return display.title || name;
			return active ? t(`tools.activeVerb.${key}`) : t(`tools.verb.${key}`);
		},
		[t],
	);
}

function iconForDisplay(display?: ToolDisplay, name?: string, source?: string): LucideIcon {
	if (!display) return Wrench;
	switch (display.kind) {
		case "shell":
		case "process":
			return TerminalSquare;
		case "file_read":
			return FileText;
		case "search":
			return display.mode === "list" ? FolderOpen : Search;
		case "file_change": {
			const op = display.files.length === 1 ? display.files[0]?.op : undefined;
			if (op === "add") return FilePlus;
			if (op === "delete") return FileMinus;
			return FilePen;
		}
		case "script":
		case "script_wait":
			return Code;
		case "subagent":
		case "agent":
			return Bot;
		case "generic": {
			const media = mediaKind(source, name);
			return media === "web_search" ? Globe : media === "imagegen" ? ImageIcon : Wrench;
		}
	}
}

export type CallState = "pending" | "running" | "done" | "error" | "blocked" | "approval";

/** Status for live states, the tool's semantic icon once settled. */
export function CallIcon({
	state,
	display,
	name,
	source,
	className,
}: {
	state: CallState;
	display?: ToolDisplay;
	name?: string;
	source?: string;
	className?: string;
}) {
	const base = cn("size-3.5 shrink-0", className);
	switch (state) {
		case "approval":
			return <Hand className={cn(base, "text-amber-600 dark:text-amber-400")} />;
		case "pending":
			return <CircleDashed className={cn(base, "text-muted-foreground")} />;
		case "running":
			return <Loader2 className={cn(base, "motion-safe:animate-spin text-muted-foreground")} />;
		case "error":
			return <TriangleAlert className={cn(base, "text-destructive")} />;
		case "blocked":
			return <Ban className={cn(base, "text-amber-600 dark:text-amber-400")} />;
		default: {
			const Icon = iconForDisplay(display, name, source);
			return <Icon className={cn(base, "text-muted-foreground")} />;
		}
	}
}
