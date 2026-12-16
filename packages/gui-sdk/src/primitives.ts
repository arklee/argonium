/** Public host interaction primitives (GUI Phase 1). */
import type * as React from "react";
import type { Dispose, Scope, SessionScope } from "./index.ts";

export type BuiltinIconName =
	| "puzzle"
	| "target"
	| "compass"
	| "bot"
	| "file"
	| "folder"
	| "git-branch"
	| "terminal"
	| "sparkles"
	| "wrench"
	| "settings"
	| "search"
	| "check"
	| "x"
	| "plus"
	| "pencil"
	| "play"
	| "pause"
	| "square"
	| "info"
	| "alert-triangle"
	| "alert-circle"
	| "clock"
	| "list-todo"
	| "layers"
	| "code"
	| "globe"
	| "message-square";

export type IconName = BuiltinIconName | (string & {});

export interface GuiIcons {
	register(name: string, svg: string): Dispose;
}

export interface GuiStyles {
	add(css: string): Dispose;
}

export type PillTone = "default" | "accent" | "success" | "warning" | "danger";

export interface ComposerPillItem {
	readonly id: string;
	readonly label: string;
	readonly description?: string;
	readonly icon?: IconName;
	readonly tone?: PillTone;
	readonly disabled?: boolean;
	onSelect?(): void;
}

export interface ComposerPillView {
	readonly label: string;
	readonly title?: string;
	readonly icon?: IconName;
	readonly tone?: PillTone;
	readonly active?: boolean;
	readonly items?: readonly ComposerPillItem[];
	readonly popover?: React.FunctionComponent<{ readonly scope: SessionScope; close(): void }>;
	onClick?(): void;
}

export interface ComposerPillEntry {
	readonly id: string;
	readonly order?: number;
	usePill(scope: SessionScope): ComposerPillView | null | undefined;
}

/** One row of the composer's "+" menu. */
export interface ComposerMenuItemView {
	readonly label: string;
	/** Short hint shown after the label, e.g. what selecting the row does now. */
	readonly description?: string;
	readonly icon?: IconName;
	/** Set for on/off rows: the host shows a check mark while true. */
	readonly checked?: boolean;
	readonly disabled?: boolean;
	/**
	 * Slash command name without "/" (e.g. "goal"). The host puts it at the start of the draft and keeps the
	 * rest of the draft as its arguments, replacing a command already there. Used instead of `onSelect`.
	 */
	readonly command?: string;
	onSelect?(): void;
}

export interface ComposerMenuEntry {
	readonly id: string;
	readonly order?: number;
	/** React hook, called only while the menu is open. Return null to hide the row. */
	useMenuItem(scope: SessionScope): ComposerMenuItemView | null | undefined;
}

export interface ConfirmOptions {
	readonly title: string;
	readonly description?: string;
	readonly confirmLabel?: string;
	readonly cancelLabel?: string;
	readonly danger?: boolean;
}

export type PromptOptions = {
	readonly title: string;
	readonly description?: string;
	readonly placeholder?: string;
	readonly defaultValue?: string;
	readonly submitLabel?: string;
	readonly cancelLabel?: string;
} & (
	| { readonly multiline?: false; readonly secret?: boolean }
	| { readonly multiline?: boolean; readonly secret?: false }
);

export interface SelectOption {
	readonly value: string;
	readonly label: string;
	readonly description?: string;
	readonly group?: string;
}

export interface SelectOptions {
	readonly title: string;
	readonly description?: string;
	readonly placeholder?: string;
	readonly options: readonly SelectOption[];
	readonly current?: string;
}

export interface GuiDialogs {
	confirm(scope: Scope, options: ConfirmOptions): Promise<boolean>;
	prompt(scope: Scope, options: PromptOptions): Promise<string | undefined>;
	select(scope: Scope, options: SelectOptions): Promise<string | undefined>;
}

export interface MentionItem {
	readonly id: string;
	readonly name: string;
	readonly label?: string;
	readonly description?: string;
	readonly badge?: string;
}

export interface MentionQuery {
	readonly query: string;
	readonly atStart: boolean;
	readonly signal: AbortSignal;
}

export type MentionSource = (
	scope: SessionScope,
	input: MentionQuery,
) => readonly MentionItem[] | Promise<readonly MentionItem[]>;

export interface GuiComposer {
	getText(scope: SessionScope): string;
	setText(scope: SessionScope, text: string): void;
	insertText(scope: SessionScope, text: string): void;
	registerMention(source: MentionSource): Dispose;
}

export interface OpenFileOptions {
	readonly path: string;
	readonly line?: number;
	readonly endLine?: number;
}

export interface GuiFiles {
	open(scope: SessionScope, options: OpenFileOptions): Promise<void>;
}

export interface GuiIconProps {
	readonly name: IconName;
	readonly className?: string;
}

// biome-ignore lint/suspicious/noExplicitAny: host UI wrappers accept their React component props
type UiComponent<P = Record<string, any>> = React.ComponentType<P>;

export interface GuiUi {
	readonly Badge: UiComponent<
		React.ComponentProps<"span"> & {
			variant?: "default" | "secondary" | "destructive" | "outline" | "ghost" | "link";
			asChild?: boolean;
		}
	>;
	readonly Button: UiComponent<
		React.ButtonHTMLAttributes<HTMLButtonElement> & {
			variant?: "default" | "destructive" | "outline" | "secondary" | "ghost" | "link";
			size?: "default" | "xs" | "sm" | "lg" | "icon" | "icon-xs" | "icon-sm" | "icon-lg";
			asChild?: boolean;
		}
	>;
	readonly Input: UiComponent<React.ComponentProps<"input">>;
	readonly Textarea: UiComponent<React.ComponentProps<"textarea">>;
	readonly Switch: UiComponent<
		Omit<React.ComponentProps<"button">, "onChange"> & {
			checked?: boolean;
			defaultChecked?: boolean;
			onCheckedChange?(checked: boolean): void;
		}
	>;
	readonly Select: UiComponent<{
		value?: string;
		defaultValue?: string;
		onValueChange?(value: string): void;
		open?: boolean;
		onOpenChange?(open: boolean): void;
		disabled?: boolean;
		children?: React.ReactNode;
	}>;
	readonly SelectContent: UiComponent<React.ComponentProps<"div"> & { position?: "item-aligned" | "popper" }>;
	readonly SelectGroup: UiComponent<React.ComponentProps<"div">>;
	readonly SelectItem: UiComponent<React.ComponentProps<"div"> & { value: string; disabled?: boolean }>;
	readonly SelectLabel: UiComponent<React.ComponentProps<"div">>;
	readonly SelectSeparator: UiComponent<React.ComponentProps<"div">>;
	readonly SelectTrigger: UiComponent<React.ComponentProps<"button"> & { size?: "sm" | "default" }>;
	readonly SelectValue: UiComponent<React.ComponentProps<"span"> & { placeholder?: React.ReactNode }>;
	readonly Dialog: UiComponent<{
		open?: boolean;
		defaultOpen?: boolean;
		onOpenChange?(open: boolean): void;
		modal?: boolean;
		children?: React.ReactNode;
	}>;
	readonly DialogClose: UiComponent<React.ComponentProps<"button"> & { asChild?: boolean }>;
	readonly DialogContent: UiComponent<React.ComponentProps<"div"> & { showCloseButton?: boolean }>;
	readonly DialogDescription: UiComponent<React.ComponentProps<"p">>;
	readonly DialogFooter: UiComponent<React.ComponentProps<"div"> & { showCloseButton?: boolean }>;
	readonly DialogHeader: UiComponent<React.ComponentProps<"div">>;
	readonly DialogTitle: UiComponent<React.ComponentProps<"h2">>;
	readonly DialogTrigger: UiComponent<React.ComponentProps<"button"> & { asChild?: boolean }>;
	readonly DropdownMenu: UiComponent<{
		open?: boolean;
		defaultOpen?: boolean;
		onOpenChange?(open: boolean): void;
		modal?: boolean;
		children?: React.ReactNode;
	}>;
	readonly DropdownMenuContent: UiComponent<
		React.ComponentProps<"div"> & { align?: "start" | "center" | "end"; sideOffset?: number }
	>;
	readonly DropdownMenuGroup: UiComponent<React.ComponentProps<"div">>;
	readonly DropdownMenuItem: UiComponent<
		React.ComponentProps<"div"> & {
			inset?: boolean;
			variant?: "default" | "destructive";
			onSelect?(event: Event): void;
		}
	>;
	readonly DropdownMenuLabel: UiComponent<React.ComponentProps<"div"> & { inset?: boolean }>;
	readonly DropdownMenuSeparator: UiComponent<React.ComponentProps<"div">>;
	readonly DropdownMenuTrigger: UiComponent<React.ComponentProps<"button"> & { asChild?: boolean }>;
	readonly Popover: UiComponent<{
		open?: boolean;
		defaultOpen?: boolean;
		onOpenChange?(open: boolean): void;
		modal?: boolean;
		children?: React.ReactNode;
	}>;
	readonly PopoverContent: UiComponent<
		React.ComponentProps<"div"> & { align?: "start" | "center" | "end"; sideOffset?: number }
	>;
	readonly PopoverTrigger: UiComponent<React.ComponentProps<"button"> & { asChild?: boolean }>;
	readonly Tooltip: UiComponent<{
		open?: boolean;
		defaultOpen?: boolean;
		onOpenChange?(open: boolean): void;
		delayDuration?: number;
		children?: React.ReactNode;
	}>;
	readonly TooltipContent: UiComponent<React.ComponentProps<"div"> & { sideOffset?: number }>;
	readonly TooltipTrigger: UiComponent<React.ComponentProps<"button"> & { asChild?: boolean }>;
	readonly Tabs: UiComponent<
		Omit<React.ComponentProps<"div">, "dir"> & {
			dir?: "ltr" | "rtl";
			value?: string;
			defaultValue?: string;
			onValueChange?(value: string): void;
		}
	>;
	readonly TabsList: UiComponent<React.ComponentProps<"div">>;
	readonly TabsTrigger: UiComponent<React.ComponentProps<"button"> & { value: string }>;
	readonly TabsContent: UiComponent<React.ComponentProps<"div"> & { value: string }>;
	readonly Collapsible: UiComponent<
		React.ComponentProps<"div"> & {
			open?: boolean;
			defaultOpen?: boolean;
			onOpenChange?(open: boolean): void;
			disabled?: boolean;
		}
	>;
	readonly CollapsibleContent: UiComponent<React.ComponentProps<"div">>;
	readonly CollapsibleTrigger: UiComponent<React.ComponentProps<"button"> & { asChild?: boolean }>;
	readonly ScrollArea: UiComponent<Omit<React.ComponentProps<"div">, "dir"> & { dir?: "ltr" | "rtl" }>;
	readonly Icon: React.ComponentType<GuiIconProps>;
}
