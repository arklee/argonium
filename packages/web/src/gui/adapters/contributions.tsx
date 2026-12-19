import type {
	ComposerMenuEntry,
	ComposerPillEntry,
	Gui,
	Label,
	Scope,
	SessionRef,
	SessionScope,
	SlotMap,
	SlotProps,
	Text,
} from "@argonium/gui-sdk";
import { Puzzle } from "lucide-react";
import { type ComponentType, memo, useLayoutEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { RenderBoundary } from "@/components/RenderBoundary";
import { useGlobalExtensionUi } from "@/slots/global-ui";
import { workSessionId } from "@/slots/hooks";
import { publishSlots, type Registration, removeSlot, type SlotLabel, type SlotOwner } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { openSettings } from "@/stores/settings";
import { GuiError } from "../runtime/lifecycle";
import { DESKTOP_MAX_OPEN, desktopOverlays } from "../surfaces/desktop";
import { useOverlay } from "../surfaces/overlay";
import { activity } from "./activity";
import { ApprovalCard } from "./approval-card";
import type { Bindings } from "./bindings";
import { createComposer } from "./composer";
import { ComposerMenuItem } from "./composer-menu";
import { createConversation } from "./conversation";
import { createDialogs } from "./dialogs";
import { createFiles } from "./files";
import { createIcons, type IconRegistry } from "./icons";
import { normalizePetSkin, petSkins } from "./pet-skins";
import { PillView } from "./pills";
import { reminders } from "./reminders";
import { createRenderers } from "./renderers";
import { createStyles } from "./styles";
import { createSubagents } from "./subagents";

function useSessionRef(id: string | undefined): SessionRef | undefined {
	const cwd = useApp((s) => (id ? s.sessionStates[id]?.cwd : undefined));
	const readOnly = useApp((s) => !!id && !!s.sessionStates[id]?.readOnly);
	return useMemo(() => (id && cwd !== undefined ? { id, cwd, readOnly } : undefined), [id, cwd, readOnly]);
}

interface MountProps {
	id: string;
	bindings: Bindings;
	policy: SlotOwner;
	sessionId?: string;
	component: ComponentType<SlotProps<Scope>>;
}

/** Create bindings at commit, not during render. StrictMode can discard a mount and create another. */
export const Mount = memo(function Mount({ id, bindings, policy, sessionId, component: Component }: MountProps) {
	const global = policy.target === "global";
	const ownerId = useApp((s) => (global ? undefined : (sessionId ?? workSessionId(s))));
	const displayId = useApp((s) => (global ? undefined : (sessionId ?? s.activeSessionId)));
	const owner = useSessionRef(ownerId);
	const display = useSessionRef(displayId);
	const namespace = policy.client?.namespace;
	const local = useApp((s) =>
		namespace && ownerId ? s.sessionStates[ownerId]?.extensionClients?.[namespace] : undefined,
	);
	const remote = useGlobalExtensionUi((s) => (global && namespace ? s.clients[namespace] : undefined));
	const declaration = global ? remote : local;
	const [bound, setBound] = useState<{ scope: Scope; declaration: typeof declaration }>();
	useLayoutEffect(() => {
		if (bindings.instance.signal.aborted) return;
		const binding = global
			? bindings.bind({ kind: "global" }, policy, declaration)
			: owner && display
				? bindings.bind({ kind: "session", owner, display }, policy, declaration)
				: undefined;
		setBound(binding && { scope: binding.scope, declaration });
		return binding?.dispose;
	}, [bindings, global, owner, display, policy, declaration]);
	if (!bound || bound.declaration !== declaration) return null;
	const { scope } = bound;
	if (scope.signal.aborted || (scope.kind === "session" && (scope.owner !== owner || scope.display !== display)))
		return null;
	return (
		<RenderBoundary
			key={scope.key}
			fallback={() => null}
			onError={() => console.warn("[GUI] render failed", bindings.instance.id, id)}
		>
			<Component scope={scope} />
		</RenderBoundary>
	);
});

function label(value: Label, fallback: string): SlotLabel {
	if (typeof value === "string") return () => value;
	if (typeof value !== "function") throw new GuiError("invalid");
	return (t) => {
		try {
			const text = value(t as Text);
			if (typeof text === "string") return text;
		} catch {
			/* A broken label must not take down the tab strip. */
		}
		return fallback;
	};
}

/** Translate the new public entries into the existing D28 registry, not a second set of renderers. */
export function createGui(
	bindings: Bindings,
	owner: SlotOwner,
	icons: IconRegistry = createIcons(bindings.instance),
): Gui {
	const { instance } = bindings;
	const pending = new Map<string, Registration>();
	let published = false;
	// Withdraw entries before running arbitrary plugin cleanup, even if a cleanup throws.
	instance.signal.addEventListener(
		"abort",
		() => {
			if (published) for (const entry of pending.values()) removeSlot(entry);
			pending.clear();
			published = false;
		},
		{ once: true },
	);
	instance.beforeCommit(() => {
		published = true;
		publishSlots([...pending.values()]);
	});
	const gui: Gui = {
		activity,
		useOverlay,
		reminders,
		ApprovalCard,
		petSkins,
		openSettings(id) {
			if (instance.signal.aborted) return;
			// Only the plugin's own settings sections; anything else falls back to the general page.
			const section =
				typeof id === "string" && pending.has(`settings.section:${id}`)
					? instance.id === `builtin:${id}`
						? id
						: `${instance.id}:${id}`
					: "general";
			window.argonDesktop?.overlays?.showMain();
			openSettings(section);
		},
		...(desktopOverlays() ? { desktopWindows: Object.freeze({ maxOpen: DESKTOP_MAX_OPEN }) } : {}),
		Conversation: createConversation(bindings),
		subagents: createSubagents(bindings, owner),
		renderers: createRenderers(bindings, owner),
		icons: icons.api,
		styles: createStyles(instance),
		dialogs: createDialogs(bindings),
		composer: createComposer(bindings, owner),
		files: createFiles(bindings),
		signal: instance.signal,
		onDispose: instance.onDispose,
		useT() {
			return useTranslation().t as Text;
		},
		add(slot: keyof SlotMap, item: SlotMap[keyof SlotMap]) {
			if (published || instance.signal.aborted) throw new GuiError("stale");
			if (
				!item ||
				typeof item.id !== "string" ||
				!/^[a-z0-9][a-z0-9._-]{0,63}$/i.test(item.id) ||
				(item.order !== undefined && !Number.isFinite(item.order))
			)
				throw new GuiError("invalid");

			const isSkin = slot === "pet.skin";
			const isPill = slot === "composer.pill";
			const isMenu = slot === "composer.menu";
			if (isPill) {
				if (typeof (item as ComposerPillEntry).usePill !== "function") throw new GuiError("invalid");
			} else if (isMenu) {
				if (typeof (item as ComposerMenuEntry).useMenuItem !== "function") throw new GuiError("invalid");
			} else if (!isSkin) {
				const comp = "component" in item ? item.component : undefined;
				if (!(typeof comp === "function" || (comp && typeof comp === "object" && "$$typeof" in comp))) {
					throw new GuiError("invalid");
				}
			}

			const target =
				slot === "settings.section" && "scope" in item
					? item.scope
					: slot === "overlay.window" || slot === "overlay.desktop" || isSkin
						? "global"
						: "session";
			if (slot === "settings.section" && (!("scope" in item) || (target !== "global" && target !== "session")))
				throw new GuiError("invalid");
			const policy: SlotOwner = { ...owner, target };
			if (target === "global" && owner.client)
				policy.capabilities = [...(owner.capabilities ?? []), "ui.extensions.global"];
			const common = {
				// A catalog plugin's primary entry retains its original key. External ids are always prefixed.
				id: instance.id === `builtin:${item.id}` ? item.id : `${instance.id}:${item.id}`,
				order: item.order ?? (slot === "settings.section" ? 1000 : 100),
				owner: policy,
				discovery: instance.order + 1,
			};
			const key = `${slot}:${item.id}`;
			if (pending.has(key)) throw new GuiError("conflict");
			let registration: Registration;
			if (isPill) {
				const pillEntry = item as ComposerPillEntry;
				// biome-ignore lint/correctness/noComponentHookFactories: Built once per registration, not per render.
				const PillComponent = ({ scope }: SlotProps<Scope>) => (
					<PillView scope={scope as SessionScope} entry={pillEntry} Icon={icons.Icon} />
				);
				const props = { id: item.id, policy, bindings, component: PillComponent };
				registration = {
					slot: "composer.pill",
					entry: { ...common, component: ({ session }) => <Mount {...props} sessionId={session.sessionId} /> },
				};
			} else if (isMenu) {
				const menuEntry = item as ComposerMenuEntry;
				// biome-ignore lint/correctness/noComponentHookFactories: Built once per registration, not per render.
				const MenuComponent = ({ scope }: SlotProps<Scope>) => (
					<ComposerMenuItem scope={scope as SessionScope} entry={menuEntry} Icon={icons.Icon} />
				);
				const props = { id: item.id, policy, bindings, component: MenuComponent };
				registration = {
					slot: "composer.menu",
					entry: { ...common, component: ({ session }) => <Mount {...props} sessionId={session.sessionId} /> },
				};
			} else if (isSkin) {
				const skin = item as SlotMap["pet.skin"];
				registration = {
					slot: "pet.skin",
					entry: { ...common, title: label(skin.title, skin.id), ...normalizePetSkin(skin) },
				};
			} else {
				const slotItem = item as Exclude<
					SlotMap[keyof SlotMap],
					ComposerPillEntry | ComposerMenuEntry | SlotMap["pet.skin"]
				>;
				const props = {
					id: item.id,
					policy,
					bindings,
					component: slotItem.component as ComponentType<SlotProps<Scope>>,
				};
				if (slot === "composer.action" || slot === "composer.status") {
					registration = {
						slot,
						entry: { ...common, component: ({ session }) => <Mount {...props} sessionId={session.sessionId} /> },
					};
				} else if (slot === "sidePanel.tab" && "title" in slotItem) {
					registration = {
						slot,
						entry: {
							...common,
							icon: icons.resolve(slotItem.icon, Puzzle),
							title: label(slotItem.title, slotItem.id),
							component: () => <Mount {...props} />,
						},
					};
				} else if ((slot === "overlay.window" || slot === "overlay.desktop") && "size" in slotItem) {
					const { size, useEnabled } = slotItem;
					if (slot === "overlay.desktop" && !desktopOverlays()) throw new GuiError("unavailable");
					const clickThrough = "clickThrough" in slotItem ? slotItem.clickThrough : undefined;
					const windowFallback = "windowFallback" in slotItem && slotItem.windowFallback === true;
					if (
						!size ||
						!Number.isFinite(size.width) ||
						!Number.isFinite(size.height) ||
						size.width <= 0 ||
						size.height <= 0 ||
						(useEnabled !== undefined && typeof useEnabled !== "function") ||
						(clickThrough !== undefined && typeof clickThrough !== "boolean")
					)
						throw new GuiError("invalid");
					const entry = {
						...common,
						icon: icons.resolve(slotItem.icon, Puzzle),
						title: label(slotItem.title, slotItem.id),
						size: { width: size.width, height: size.height },
						...(useEnabled ? { useEnabled } : {}),
						component: () => <Mount {...props} />,
					};
					registration =
						slot === "overlay.desktop"
							? { slot, entry: { ...entry, clickThrough: clickThrough ?? true, windowFallback } }
							: { slot, entry };
				} else if (slot === "settings.section" && "scope" in slotItem) {
					registration = {
						slot,
						entry: {
							...common,
							icon: icons.resolve(slotItem.icon, Puzzle),
							title: label(slotItem.title, slotItem.id),
							description: label(slotItem.description ?? "", ""),
							component: () => <Mount {...props} />,
						},
					};
				} else throw new GuiError("invalid");
			}
			pending.set(key, registration);
			return instance.onDispose(() => {
				pending.delete(key);
				if (published) removeSlot(registration);
			});
		},
	};
	return Object.freeze(gui);
}
