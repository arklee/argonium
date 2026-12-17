import type { ComposerMenuEntry, GuiUi, SessionScope } from "@argonium/gui-sdk";
import { type BrowserStatus, createEmptySessionState, type SessionSkill, type SessionState } from "@argonium/shared";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";
import { ComposerMenuItem } from "@/gui/adapters/composer-menu";
import { BrowserMenuRow, ComposerAddMenu } from "./ComposerAddMenu";

type Row = { label: string; checked?: boolean; disabled?: boolean; onSelect?: () => void };

const captured = vi.hoisted(() => ({
	selects: [] as Row[],
	sessionStates: {} as Record<string, SessionState>,
	slotRows: [] as Array<{ id: string; component: (props: { session: unknown }) => ReactNode }>,
	connection: { status: "connected", capabilities: ["sessions.skills"] },
}));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: (key: string) => key }),
}));

vi.mock("@/stores/app", () => ({
	useApp: (selector: (state: Pick<typeof captured, "connection" | "sessionStates">) => unknown) => selector(captured),
	getClient: () => ({ request: vi.fn().mockResolvedValue(null) }),
}));

vi.mock("@/lib/shortcuts", () => ({ shortcutLabels: { attach: "⌘U" } }));

vi.mock("@/slots/hooks", () => ({
	useSlot: (slot: string) => (slot === "composer.menu" ? captured.slotRows : []),
}));

vi.mock("@/components/ui/dropdown-menu", () => {
	function textOf(node: ReactNode): string {
		if (typeof node === "string" || typeof node === "number") return String(node);
		if (Array.isArray(node)) return node.map(textOf).join(" ");
		if (node && typeof node === "object" && "props" in node) {
			const props = (node as { props?: { children?: ReactNode; label?: string } }).props;
			return props?.label ?? textOf(props?.children);
		}
		return "";
	}
	const Pass = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
	return {
		DropdownMenu: Pass,
		DropdownMenuTrigger: Pass,
		DropdownMenuContent: Pass,
		DropdownMenuGroup: Pass,
		DropdownMenuSub: Pass,
		DropdownMenuSubTrigger: Pass,
		DropdownMenuSubContent: Pass,
		DropdownMenuShortcut: Pass,
		DropdownMenuSeparator: () => <hr />,
		DropdownMenuItem: ({ children, ...props }: Omit<Row, "label"> & { children?: ReactNode }) => {
			captured.selects.push({ label: textOf(children).trim(), ...props });
			return <div data-menuitem>{children}</div>;
		},
		DropdownMenuCheckboxItem: ({ children, ...props }: Omit<Row, "label"> & { children?: ReactNode }) => {
			captured.selects.push({ label: textOf(children).trim(), ...props });
			return <div data-menuitemcheckbox>{children}</div>;
		},
	};
});

const Icon = (() => null) as unknown as GuiUi["Icon"];
const scope = { kind: "session", owner: { id: "s1", cwd: "/repo", readOnly: false } } as unknown as SessionScope;

/** A slot row as contributions.tsx mounts it, minus the scope binding. */
function slotRow(id: string, view: ReturnType<ComposerMenuEntry["useMenuItem"]>) {
	const entry: ComposerMenuEntry = { id, useMenuItem: () => view };
	return { id, component: () => <ComposerMenuItem scope={scope} entry={entry} Icon={Icon} /> };
}

function makeSkill(name: string, enabled: boolean, description = ""): SessionSkill {
	return { name, path: `/skills/${name}/SKILL.md`, description, enabled, disableModelInvocation: false };
}

function render(session: SessionState, onInsertCommand = vi.fn(), onAttachFiles = vi.fn()) {
	captured.sessionStates = { [session.sessionId]: session };
	const html = renderToStaticMarkup(
		<ComposerAddMenu
			session={session}
			onAttachFiles={onAttachFiles}
			onInsertCommand={onInsertCommand}
			onFocusEditor={vi.fn()}
		/>,
	);
	const row = (label: string) => captured.selects.find((s) => s.label.includes(label));
	return { html, row, onInsertCommand, onAttachFiles };
}

beforeEach(() => {
	captured.selects = [];
	captured.slotRows = [];
	captured.connection = { status: "connected", capabilities: ["sessions.skills"] };
});

it("host rows: attach, slash commands, enabled skills", () => {
	const session = {
		...createEmptySessionState({ sessionId: "s1", cwd: "/repo" }),
		skills: [makeSkill("alpha", true, "Alpha skill"), makeSkill("beta", false, "Disabled skill")],
	};
	const { html, row, onInsertCommand, onAttachFiles } = render(session);

	expect(html).not.toContain("beta");
	expect(html).not.toContain("<hr");
	row("composer.menu.attach")?.onSelect?.();
	expect(onAttachFiles).toHaveBeenCalledTimes(1);
	row("composer.menu.slashCommands")?.onSelect?.();
	expect(onInsertCommand).toHaveBeenLastCalledWith("");
	row("alpha")?.onSelect?.();
	expect(onInsertCommand).toHaveBeenLastCalledWith("skill:alpha");
});

it("hides skills without the capability or without enabled skills", () => {
	const session = { ...createEmptySessionState({ sessionId: "s1", cwd: "/repo" }), skills: [makeSkill("beta", false)] };
	expect(render(session).html).not.toContain("composer.menu.skills");
	captured.connection = { status: "connected", capabilities: [] };
	const withSkill = { ...session, skills: [makeSkill("alpha", true)] };
	expect(render(withSkill).html).not.toContain("composer.menu.skills");
});

it("plugin rows: command rows go through the host, others call onSelect", () => {
	const onSelect = vi.fn();
	captured.slotRows = [
		slotRow("goal", { label: "Goal", description: "Set a goal", icon: "target", command: "goal" }),
		slotRow("plan", { label: "Plan", checked: true, onSelect }),
		slotRow("hidden", null),
	];
	const { html, row, onInsertCommand } = render(createEmptySessionState({ sessionId: "s1", cwd: "/repo" }));

	expect(html).toContain("<hr");
	expect(html).toContain("Set a goal");
	row("Goal")?.onSelect?.();
	expect(onInsertCommand).toHaveBeenLastCalledWith("goal");
	const plan = row("Plan");
	expect(plan?.checked).toBe(true);
	plan?.onSelect?.();
	expect(onSelect).toHaveBeenCalledTimes(1);
	expect(captured.selects.filter((s) => s.label.includes("hidden"))).toEqual([]);
});

it("browser menu row: hidden unless chrome mode is connected or launchable, and toggles between open and connected", () => {
	const renderBrowser = (status: BrowserStatus | null, onLaunch = vi.fn()) => {
		captured.selects = [];
		const html = renderToStaticMarkup(<BrowserMenuRow status={status} launching={false} onLaunch={onLaunch} />);
		return { html, item: captured.selects[0], onLaunch };
	};

	expect(renderBrowser(null).html).toBe("");
	expect(renderBrowser({ mode: "headless", connected: false, canLaunch: false }).html).toBe("");
	expect(renderBrowser({ mode: "chrome", connected: false, canLaunch: false }).html).toBe("");

	const launchable = renderBrowser({ mode: "chrome", connected: false, canLaunch: true });
	expect(launchable.html).toContain("composer.menu.openBrowser");
	expect(launchable.item?.disabled).toBe(false);
	launchable.item?.onSelect?.();
	expect(launchable.onLaunch).toHaveBeenCalledTimes(1);

	const connected = renderBrowser({ mode: "chrome", connected: true, canLaunch: true });
	expect(connected.html).toContain("composer.menu.browserConnected");
	expect(connected.item?.disabled).toBe(true);
});
