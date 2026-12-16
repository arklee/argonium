import type { MessageRecord, Renderers, ToolRecord } from "@argonium/gui-sdk";
import { type ComponentType, type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { RenderBoundary } from "@/components/RenderBoundary";
import { useTranscriptSessionId } from "@/lib/transcript/session-context";
import type { NoticeItem } from "@/lib/transcript/types";
import { isOwnerAvailable, type SlotOwner } from "@/slots/registry";
import { useApp } from "@/stores/app";
import type { ToolView } from "@/tools/registry";
import { GuiError } from "../runtime/lifecycle";
import type { Bindings } from "./bindings";

type Entry = {
	readonly policy: SlotOwner;
	readonly id: number;
	readonly signal: AbortSignal;
} & (
	| { kind: "tool"; name: string; source: string; component: ComponentType<{ tool: ToolRecord }> }
	| { kind: "message"; customType: string; component: ComponentType<{ message: MessageRecord }> }
);

let nextId = 0;
const useEntries = create<{ entries: readonly Entry[] }>(() => ({ entries: [] }));

function valid(value: unknown): value is string {
	return typeof value === "string" && !!value.trim() && !value.includes("\0");
}

/** A renderer is a contribution of one activation. No name-only overrides or approval previews. */
export function createRenderers({ instance, namespace }: Bindings, owner: SlotOwner): Renderers {
	const pending = new Map<string, Entry>();
	const policy: SlotOwner = { ...owner, target: "session" };
	const { signal } = instance;
	instance.beforeCommit(() => {
		if (pending.size) useEntries.setState(({ entries }) => ({ entries: [...entries, ...pending.values()] }));
	});
	signal.addEventListener(
		"abort",
		() => {
			if (pending.size) useEntries.setState(({ entries }) => ({ entries: entries.filter((e) => e.signal !== signal) }));
			pending.clear();
		},
		{ once: true },
	);

	function add(key: string, entry: Entry) {
		if (instance.ready || signal.aborted) throw new GuiError("stale");
		if (!namespace || owner.client?.namespace !== namespace) throw new GuiError("forbidden");
		if (
			typeof entry.component !== "function" &&
			!(entry.component && typeof entry.component === "object" && "$$typeof" in entry.component)
		)
			throw new GuiError("invalid");
		if (pending.has(key)) throw new GuiError("conflict");
		pending.set(key, entry);
		return instance.onDispose(() => {
			if (pending.delete(key) && instance.ready)
				useEntries.setState(({ entries }) => ({ entries: entries.filter((e) => e !== entry) }));
		});
	}
	const renderers: Renderers = {
		tool(entry) {
			if (!entry) throw new GuiError("invalid");
			const { name, source, component } = entry;
			if (!valid(name) || !valid(source) || !/^(npm|git):\S+$/.test(source)) throw new GuiError("invalid");
			return add(`tool:\0${source}\0${name}`, { kind: "tool", policy, id: ++nextId, signal, name, source, component });
		},
		message(entry) {
			if (!entry) throw new GuiError("invalid");
			const { customType, component } = entry;
			if (!valid(customType)) throw new GuiError("invalid");
			// A custom notice's title is pi's customType. "Extension" is also the legacy placeholder.
			if (customType === "Extension" || !(customType === namespace || customType.startsWith(`${namespace}:`)))
				throw new GuiError("forbidden");
			return add(`message:\0${customType}`, { kind: "message", policy, id: ++nextId, signal, customType, component });
		},
	};
	return Object.freeze(renderers);
}

/** Never infer the target from focus. Conflicting declarations degrade to native UI in either activation order. */
function useRenderer(matches: (entry: Entry) => boolean) {
	const sessionId = useTranscriptSessionId();
	const entries = useEntries((s) => s.entries);
	return useApp((s) => {
		if (!sessionId || !entries.length || s.connection?.status !== "connected") return;
		if (s.unloadedSessions[sessionId] || s.syncingSessions[sessionId]) return;
		const session = s.sessionStates[sessionId];
		if (session?.sessionId !== sessionId) return;
		let match: Entry | undefined;
		for (const entry of entries) {
			if (
				entry.signal.aborted ||
				!matches(entry) ||
				!isOwnerAvailable(entry.policy, { session, capabilities: s.connection.capabilities })
			)
				continue;
			if (match) return;
			match = entry;
		}
		return match;
	});
}

function Presentation({ entry, children, fallback }: { entry: Entry; children: ReactNode; fallback: ReactNode }) {
	const { t } = useTranslation();
	const [open, setOpen] = useState(false);
	return (
		<RenderBoundary
			fallback={() => fallback}
			onError={() => console.warn("[GUI] renderer failed", entry.policy.client?.namespace, entry.kind)}
		>
			{children}
			<details className="text-xs" onToggle={(event) => setOpen(event.currentTarget.open)}>
				<summary className="cursor-pointer text-muted-foreground">{t("tools.rawView")}</summary>
				{open && fallback}
			</details>
		</RenderBoundary>
	);
}

export function ToolPresentation({ view, fallback }: { view: ToolView; fallback: ReactNode }) {
	const match = useRenderer(
		(entry) => entry.kind === "tool" && entry.name === view.name && entry.source === view.source,
	);
	const tool = view.tool;
	// A reopened transcript may infer source from today's tools. Only the original execution can
	// confirm that this package actually handled these arguments and this result.
	if (
		match?.kind !== "tool" ||
		tool?.recordedSource !== match.source ||
		tool.toolCallId !== view.toolCallId ||
		tool.name !== view.name ||
		tool.extensionView?.call?.length ||
		tool.extensionView?.result?.length ||
		(tool.source !== undefined && tool.source !== view.source)
	)
		return fallback;
	let args: unknown;
	try {
		args = structuredClone(view.args);
	} catch {
		return fallback;
	}
	const Component = match.component;
	return (
		<Presentation key={`${match.id}:${view.toolCallId}`} entry={match} fallback={fallback}>
			<Component
				tool={{
					toolCallId: view.toolCallId,
					parentToolCallId: tool.parentToolCallId,
					name: view.name,
					source: match.source,
					args,
					argsText: view.argsText,
					status: tool.status,
					output: tool.output,
				}}
			/>
		</Presentation>
	);
}

export function MessagePresentation({ item, fallback }: { item: NoticeItem; fallback: ReactNode }) {
	const match = useRenderer((entry) => entry.kind === "message" && entry.customType === item.title);
	if (match?.kind !== "message" || item.variant !== "custom" || item.lines?.length) return fallback;
	const Component = match.component;
	return (
		<Presentation key={`${match.id}:${item.id}`} entry={match} fallback={fallback}>
			<Component message={{ id: item.id, customType: item.title, text: item.text, timestamp: item.timestamp }} />
		</Presentation>
	);
}
