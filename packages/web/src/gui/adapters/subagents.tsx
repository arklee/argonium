import type { Scope, SessionScope, SlotProps, SubagentSource, Subagents } from "@argonium/gui-sdk";
import { Bot, Loader2 } from "lucide-react";
import { createContext, useContext, useEffect, useMemo } from "react";
import { toast } from "sonner";
import { SubagentsPanel } from "@/components/SubagentsPanel";
import { SubagentsSection } from "@/components/settings/SubagentsSection";
import { SubagentDock } from "@/components/subagents/SubagentDock";
import type { SubagentList } from "@/components/subagents/SubagentRow";
import { t } from "@/i18n";
import { canRunExternal } from "@/lib/subagent-mentions";
import { isActiveSubagent, nativeSubagentOwner, useAsyncSubagents, useNativeLinks } from "@/lib/subagents";
import {
	isOwnerAvailable,
	type MainPaneProps,
	publishSlots,
	type Registration,
	removeSlot,
	type SlotOwner,
} from "@/slots/registry";
import { useApp } from "@/stores/app";
import { useSidePanel } from "@/stores/side-panel";
import { GuiError } from "../runtime/lifecycle";
import { currentPage } from "../runtime/navigation";
import type { Bindings } from "./bindings";
import { Mount } from "./contributions";
import { createConversation } from "./conversation";
import {
	createSubagentViews,
	externalItems,
	legacyControls,
	legacyItems,
	legacyTarget,
	nativeItems,
	type SubagentViews,
	type ViewItem,
} from "./subagent-source";
import { SubagentTranscript } from "./subagent-transcript";

type Location = "dock" | "panel" | Pick<MainPaneProps, "back" | "restore">;
const Placement = createContext<Location>("panel");
type SourceProps = { scope: SessionScope; views: SubagentViews };

function useWritable(scope: SessionScope) {
	return useApp(
		(s) =>
			!scope.owner.readOnly &&
			s.activeSessionId === scope.owner.id &&
			s.connection?.status === "connected" &&
			!s.syncingSessions[scope.owner.id] &&
			!s.unloadedSessions[scope.owner.id],
	);
}

function useNativeData(parent: string) {
	const records = useApp((s) => s.sessionStates[parent]?.subagents);
	const tools = useApp((s) => s.sessionStates[parent]?.tools);
	const async = useAsyncSubagents();
	// D47 parents publish a list even when empty. It remains authoritative across disconnects.
	const historical = records !== undefined || async;
	const legacy = useMemo(() => tools && legacyItems(tools, historical), [tools, historical]);
	return { records, legacy, async };
}

function Badge() {
	const parent = useApp((s) => s.activeSessionId);
	const { records, legacy } = useNativeData(parent ?? "");
	const items = [...(records ?? []), ...(legacy ?? [])];
	if (!items.length) return null;
	const active = items.filter((item) => isActiveSubagent(item.status)).length;
	return (
		<span className="ml-0.5 inline-flex items-center gap-1 rounded-full bg-background/80 px-1.5 py-0.25 text-[11px] tabular-nums text-muted-foreground">
			{active > 0 && <Loader2 className="size-2.5 animate-spin text-primary" />}
			{active > 0 ? `${active}/${items.length}` : items.length}
		</span>
	);
}

function NativeSource({ scope, views }: SourceProps) {
	const sessionId = scope.owner.id;
	const { records, legacy, async } = useNativeData(sessionId);
	const canWrite = useWritable(scope);
	const writable = canWrite && async;
	const externalAllowed = useApp((s) => canRunExternal(s.sessionStates[sessionId]));
	const { client } = views.bindings;
	const selected = views.useSelection((s) => s.selected.get(sessionId));
	const old = !async && canWrite ? legacy?.find((item) => item.id === selected) : undefined;
	const running = useApp((app) => legacyTarget(app, sessionId, old));
	const items = useMemo(() => {
		if (running && old && legacy)
			return legacy.map((item) => (item === old ? legacyControls(views, scope, item) : item));
		return [...(legacy ?? []), ...nativeItems(views, scope, records ?? [], writable, externalAllowed)];
	}, [views, scope, records, legacy, writable, running, old, externalAllowed]);
	return (
		<View
			scope={scope}
			views={views}
			items={items}
			stopAll={
				writable && records?.length
					? () =>
							void views.run(
								sessionId,
								"subagents.stopFailed",
								() => client.request("subagents.stop", { sessionId }),
								scope,
							)
					: undefined
			}
			deliver={
				writable
					? () =>
							void views.run(
								sessionId,
								"subagents.deliverFailed",
								() => client.request("subagents.deliver", { sessionId }),
								scope,
							)
					: undefined
			}
		/>
	);
}

function ExternalSource({ scope, views, source }: SourceProps & { source: SubagentSource }) {
	const state = scope.extension!.useState();
	const writable = useWritable(scope);
	const items = useMemo(() => {
		try {
			return externalItems(views, scope, source(state, scope), writable);
		} catch {
			return undefined;
		}
	}, [state, scope, views, source, writable]);
	return <View scope={scope} views={views} items={items} />;
}

function View({
	scope,
	views,
	items,
	stopAll,
	deliver,
}: SourceProps & {
	items?: ViewItem[];
	stopAll?: () => void;
	deliver?: () => void;
}) {
	const location = useContext(Placement);
	const main = typeof location === "object" ? location : undefined;
	const parent = scope.owner.id;
	const selectedId = views.useSelection((s) => s.selected.get(parent));
	const selected = items?.find((r) => r.id === selectedId);
	const expanded = useSidePanel((s) => currentPage(s.mainViews, parent)?.tab === views.tab);
	const busy = scope.useOwnerStatus() !== "idle";
	const syncing = useApp((s) => s.syncingSessions[parent]);
	const sharedDock = useApp(
		(s) =>
			views.tab === "subagents" &&
			s.hasCapability("jobs.inspect") &&
			s.sessionStates[parent]?.jobs?.some((job) => job.status === "running"),
	);
	const Conversation = useMemo(() => createConversation(views.bindings), [views]);
	const showList = expanded && !main;
	useEffect(() => {
		if (scope.signal.aborted || syncing || location === "dock" || showList || selected || (!selectedId && !main))
			return;
		views.select(parent);
		main?.back();
		toast.info(t("subagents.unavailable"));
	}, [scope, syncing, location, showList, selected, selectedId, main, views, parent]);
	if (!items)
		return location === "panel" ? (
			<div className="p-3 text-sm" role="alert">
				{t("chat.renderFailed")}
			</div>
		) : null;
	const list: SubagentList = {
		records: items,
		busy,
		draft: (id) => views.draft(parent, id),
		stopAll,
		deliver,
		open: (id) => {
			if (!scope.signal.aborted) views.open(parent, id);
		},
	};
	if (location === "dock") return <SubagentDock {...list} sharedDock={sharedDock} />;
	return (
		<SubagentsPanel
			list={list}
			selectedId={selectedId}
			showList={showList}
			main={main}
			expand={() => {
				if (!scope.signal.aborted) useSidePanel.getState().expandTab(parent, views.tab);
			}}
		>
			{selected?.transcript ? (
				<SubagentTranscript
					key={JSON.stringify([selected.id, selected.transcript])}
					scope={scope}
					id={selected.id}
					path={selected.transcript.path}
					expectedId={selected.transcript.sessionId}
					compact={!main}
				/>
			) : selected?.conversation ? (
				<Conversation key={selected.id} scope={scope} source={selected.conversation} compact={!main} />
			) : null}
		</SubagentsPanel>
	);
}

/** The public entry accepts only a projection. Registration of native authority is a separate catalog path. */
export function createSubagents(bindings: Bindings, owner: SlotOwner): Subagents {
	let registered = false;
	return Object.freeze({
		register(source: SubagentSource) {
			if (bindings.instance.ready || bindings.instance.signal.aborted) throw new GuiError("stale");
			if (!owner.client || owner.client.namespace !== bindings.namespace) throw new GuiError("forbidden");
			if (typeof source !== "function") throw new GuiError("invalid");
			if (registered) throw new GuiError("conflict");
			registered = true;
			let active = true;
			const policy: SlotOwner = {
				...owner,
				target: "session",
				when: (ctx) => active && !isOwnerAvailable(nativeSubagentOwner, ctx),
			};
			const dispose = registerViews(bindings, policy, `subagents:${owner.client.namespace}`, source);
			return () => {
				active = false;
				dispose();
			};
		},
	});
}

export function registerNativeSubagents(bindings: Bindings) {
	registerViews(bindings, nativeSubagentOwner, "subagents");
}

function registerViews(bindings: Bindings, policy: SlotOwner, tab: string, source?: SubagentSource) {
	const { instance } = bindings;
	const views = createSubagentViews(bindings, policy, tab);
	const component = ({ scope }: SlotProps<Scope>) =>
		scope.kind !== "session" ? null : source ? (
			<ExternalSource scope={scope} views={views} source={source} />
		) : (
			<NativeSource scope={scope} views={views} />
		);
	const props = { id: tab, component, policy, bindings };
	const common = { id: tab, owner: policy, discovery: instance.order + 1 };
	const items: Registration[] = [
		{
			slot: "sidePanel.tab",
			entry: {
				...common,
				order: 40,
				icon: Bot,
				title: (t) => (source ? `${t("sidePanel.subagents")} · ${bindings.namespace}` : t("sidePanel.subagents")),
				badge: source ? undefined : Badge,
				component: () => <Mount {...props} />,
				main: {
					scope: "session",
					component: ({ session, back, restore }) => (
						<Placement.Provider value={{ back, restore }}>
							<Mount {...props} sessionId={session.sessionId} />
						</Placement.Provider>
					),
				},
			},
		},
		{
			slot: "composer.status",
			entry: {
				...common,
				order: 0,
				component: ({ session }) => (
					<Placement.Provider value="dock">
						<Mount {...props} sessionId={session.sessionId} />
					</Placement.Provider>
				),
			},
		},
	];
	if (!source)
		items.push({
			slot: "settings.section",
			entry: {
				id: tab,
				order: 65,
				icon: Bot,
				owner: { capability: "subagents", extension: "builtin:subagent" },
				title: (t) => t("settings.subagents.title"),
				description: (t) => t("settings.subagents.description"),
				component: SubagentsSection,
			},
		});
	let cancelled = false;
	let unwatch: (() => void) | undefined;
	instance.beforeCommit(() => {
		if (cancelled) return;
		unwatch = views.watch();
		if (!source) useNativeLinks.setState({ links: views });
		publishSlots(items);
	});
	const dispose = instance.onDispose(() => {
		cancelled = true;
		unwatch?.();
		if (useNativeLinks.getState().links === views) useNativeLinks.setState({ links: undefined });
		for (const item of items) removeSlot(item);
	});
	instance.signal.addEventListener("abort", dispose, { once: true });
	return dispose;
}
