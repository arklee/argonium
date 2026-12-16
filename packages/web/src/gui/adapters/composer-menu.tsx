import type { ComposerMenuEntry, GuiUi, SessionScope } from "@argonium/gui-sdk";
import { createContext, useContext } from "react";
import { DropdownMenuCheckboxItem, DropdownMenuItem } from "@/components/ui/dropdown-menu";

/** What the open "+" menu offers its rows. Provided by ComposerAddMenu. */
export interface ComposerMenuHost {
	/** Put `/<name> ` at the start of the draft (see ComposerMenuItemView.command). */
	insertCommand(name: string): void;
}

export const ComposerMenuContext = createContext<ComposerMenuHost | undefined>(undefined);

/** Label plus inline hint, laid out like the host's own rows. */
export function MenuRowText({ label, description }: { label: string; description?: string }) {
	return (
		<span className="flex min-w-0 flex-1 items-baseline gap-2">
			<span className="shrink-0">{label}</span>
			{description && <span className="truncate text-muted-foreground">{description}</span>}
		</span>
	);
}

export function ComposerMenuItem({
	scope,
	entry,
	Icon,
}: {
	scope: SessionScope;
	entry: ComposerMenuEntry;
	Icon: GuiUi["Icon"];
}) {
	const host = useContext(ComposerMenuContext);
	const view = entry.useMenuItem(scope);
	if (!view || !host) return null;
	const select = () => {
		if (view.command !== undefined) host.insertCommand(view.command);
		else view.onSelect?.();
	};
	const body = (
		<>
			{view.icon ? <Icon name={view.icon} /> : <span className="size-4" />}
			<MenuRowText label={view.label} description={view.description} />
		</>
	);
	if (view.checked !== undefined) {
		return (
			<DropdownMenuCheckboxItem checked={view.checked} disabled={view.disabled} onSelect={select}>
				{body}
			</DropdownMenuCheckboxItem>
		);
	}
	return (
		<DropdownMenuItem disabled={view.disabled} onSelect={select}>
			{body}
		</DropdownMenuItem>
	);
}
