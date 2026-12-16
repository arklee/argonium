import type { Dispose, GuiComposer, MentionItem, MentionSource, SessionRef } from "@argonium/gui-sdk";
import { useEffect, useMemo, useState } from "react";
import { create } from "zustand";
import { mentionAtCursor, type Suggestion } from "@/lib/composer-completion";
import { captureComposer } from "@/lib/composer-insert";
import { useGlobalExtensionUi } from "@/slots/global-ui";
import { isOwnerAvailable, type SlotOwner, useSlots } from "@/slots/registry";
import { useApp } from "@/stores/app";
import { GuiError } from "../runtime/lifecycle";
import type { Bindings } from "./bindings";

interface RegisteredMention {
	readonly id: string;
	readonly bindings: Bindings;
	readonly owner: SlotOwner;
	readonly discovery: number;
	readonly source: MentionSource;
}

let mentionSeq = 0;

export const useMentionSources = create<{ entries: RegisteredMention[] }>(() => ({ entries: [] }));

export function createComposer(bindings: Bindings, owner: SlotOwner): GuiComposer {
	const { instance } = bindings;
	const pending = new Set<RegisteredMention>();
	let published = false;

	const removeAll = () => {
		if (pending.size === 0) return;
		const targets = new Set(pending);
		pending.clear();
		if (published) {
			useMentionSources.setState((s) => ({ entries: s.entries.filter((e) => !targets.has(e)) }));
		}
		published = false;
	};

	instance.signal.addEventListener("abort", removeAll, { once: true });
	instance.beforeCommit(() => {
		if (instance.signal.aborted || pending.size === 0) return;
		published = true;
		const items = [...pending];
		useMentionSources.setState((s) => ({ entries: [...s.entries, ...items] }));
	});

	const api: GuiComposer = {
		getText(scope) {
			bindings.requireAlive(scope);
			if (scope.kind !== "session") throw new GuiError("forbidden");
			const composer = captureComposer(scope.owner.id);
			if (!composer) throw new GuiError("unavailable");
			return composer.getText();
		},
		setText(scope, text) {
			if (typeof text !== "string") throw new GuiError("invalid");
			const sessionId = bindings.requireWritable(scope);
			const composer = captureComposer(sessionId);
			if (!composer?.setText(text)) throw new GuiError("unavailable");
		},
		insertText(scope, text) {
			if (typeof text !== "string") throw new GuiError("invalid");
			const sessionId = bindings.requireWritable(scope);
			const composer = captureComposer(sessionId);
			if (!composer?.insertText(text)) throw new GuiError("unavailable");
		},
		registerMention(source): Dispose {
			if (instance.ready || instance.signal.aborted) throw new GuiError("stale");
			if (typeof source !== "function") throw new GuiError("invalid");
			const entry: RegisteredMention = {
				id: `${instance.id}:mention:${++mentionSeq}`,
				bindings,
				owner: { ...owner, target: "session" },
				discovery: instance.order + 1,
				source,
			};
			pending.add(entry);
			return instance.onDispose(() => {
				if (!pending.delete(entry)) return;
				if (published) {
					useMentionSources.setState((s) => ({ entries: s.entries.filter((e) => e !== entry) }));
				}
			});
		},
	};
	return Object.freeze(api);
}

function isValidMentionItem(item: unknown): item is MentionItem {
	if (!item || typeof item !== "object") return false;
	const candidate = item as Partial<MentionItem>;
	return (
		typeof candidate.id === "string" &&
		candidate.id.length > 0 &&
		typeof candidate.name === "string" &&
		candidate.name.length > 0 &&
		!/\s/.test(candidate.name) &&
		(candidate.label === undefined || typeof candidate.label === "string") &&
		(candidate.description === undefined || typeof candidate.description === "string") &&
		(candidate.badge === undefined || typeof candidate.badge === "string")
	);
}

const noCapabilities: readonly string[] = [];
const noSuggestions: Suggestion[] = [];

export function usePluginMentionSuggestions(sessionId: string, text: string, cursor: number): Suggestion[] {
	const entries = useMentionSources((s) => s.entries);
	const globalExtensions = useSlots((s) => s.globalExtensions);
	const globalClients = useGlobalExtensionUi((s) => s.clients);
	const capabilities = useApp((s) =>
		s.connection?.status === "connected" ? s.connection.capabilities : noCapabilities,
	);
	const cwd = useApp((s) => s.sessionStates[sessionId]?.cwd);
	const readOnly = useApp((s) => !!s.sessionStates[sessionId]?.readOnly);
	const loadedExtensions = useApp((s) => s.sessionStates[sessionId]?.loadedExtensions);
	const extensionClients = useApp((s) => s.sessionStates[sessionId]?.extensionClients);
	const builtinSubagentTools = useApp((s) => s.sessionStates[sessionId]?.builtinSubagentTools);
	const yieldedBuiltins = useApp((s) => s.sessionStates[sessionId]?.yieldedBuiltins);
	const present = useApp(
		(s) => !!s.sessionStates[sessionId] && !s.unloadedSessions[sessionId] && !s.syncingSessions[sessionId],
	);

	// A query's identity includes the live source set, even if the user hasn't edited the draft.
	const request = useMemo(() => {
		if (!present || cwd === undefined || !entries.length) return;
		const match = mentionAtCursor(text, cursor);
		if (!match) return;
		const session = { loadedExtensions, extensionClients, builtinSubagentTools, yieldedBuiltins };
		const sources = entries
			.filter((entry) => isOwnerAvailable(entry.owner, { capabilities, globalExtensions, globalClients, session }))
			.sort((a, b) => a.discovery - b.discovery);
		if (!sources.length) return;
		const ref: SessionRef = { id: sessionId, cwd, readOnly };
		return { match, ref, sources, extensionClients };
	}, [
		text,
		cursor,
		sessionId,
		present,
		cwd,
		readOnly,
		entries,
		capabilities,
		globalExtensions,
		globalClients,
		loadedExtensions,
		extensionClients,
		builtinSubagentTools,
		yieldedBuiltins,
	]);

	const [results, setResults] = useState<{ request: typeof request; items: Suggestion[] }>();
	useEffect(() => {
		setResults(undefined);
		if (!request) return;
		const { match, ref, sources, extensionClients } = request;
		const batches: Suggestion[][] = [];
		const disposers = sources.map((entry, index) => {
			const namespace = entry.owner.client?.namespace;
			const { scope, dispose } = entry.bindings.bind(
				{ kind: "session", owner: ref, display: ref },
				entry.owner,
				namespace ? extensionClients?.[namespace] : undefined,
			);
			const run = async () => {
				if (scope.kind !== "session") return;
				try {
					entry.bindings.requireAlive(scope);
					const raw = await entry.source(scope, { query: match.query, atStart: match.atStart, signal: scope.signal });
					entry.bindings.requireAlive(scope);
					if (!Array.isArray(raw)) return;
					// Publish independently in discovery order. A slow source cannot block the others.
					batches[index] = raw
						.filter(isValidMentionItem)
						.slice(0, 20)
						.map((item) => ({
							key: `${entry.id}:${item.id}`,
							label: item.label ?? `@${item.name}`,
							description: item.description,
							badge: item.badge,
							kind: "mention",
							edit: match.edit(item.name),
						}));
					setResults({ request, items: batches.flat().slice(0, 20) });
				} catch {
					// One broken provider must not affect other sources or native file suggestions.
				}
			};
			void run();
			return dispose;
		});
		return () => {
			for (const dispose of disposers) dispose();
		};
	}, [request]);

	return request && results?.request === request ? results.items : noSuggestions;
}
