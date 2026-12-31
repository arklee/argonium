/** Optional client entry point. Import this subpath only in builds that opt into live sync. */
import {
	arr,
	bool,
	createHost,
	hostKind,
	int,
	memoryLinkPair,
	method,
	nul,
	obj,
	oneOf,
	remote,
	str,
	union,
	unknown,
} from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import type { Watchable } from "@earendil-works/chord/watch";
import { fromBase64, toBase64 } from "./base64.ts";
import type { ClientSync, SharedView, SyncChannel, SyncTransport } from "./client.ts";
import type { SessionEventEnvelope, SessionSummary } from "./protocol.ts";

export const SyncHost = hostKind("argonium.sync");
const shared = { sessionId: str(), project: str(), title: str(), canAsk: bool() };
const messages = arr(obj({ role: oneOf("user", "assistant"), text: str() }));

// Both contracts are singletons for the authenticated connection. There is no caller-supplied user,
// device, worker address, method name, or development session id in the public Chord interface.
export const Shared = remote("argonium.sync.shared", {
	version: 1,
	params: {},
	hostAddress: () => SyncHost(),
	state: {
		inbox: obj({
			sessions: arr(obj(shared)),
			detail: union([nul(), obj({ ...shared, messages, answers: messages })]),
			unavailable: bool(),
		}),
	},
	methods: { select: method(str({ max: 128 })) },
});

export const Development = remote("argonium.sync.development", {
	version: 1,
	params: {},
	hostAddress: () => SyncHost(),
	state: {
		sessions: arr(unknown()),
		// Chord watches may coalesce revisions. A short tail preserves every intermediate event.
		feed: obj({ end: int(), frames: arr(str()) }),
	},
});

/** Bridge Chord's binary codec to the existing text transport, including encrypted relay tunnels. */
export function syncLink(send: (data: string) => void, lost: () => void) {
	const [link, wire] = memoryLinkPair();
	let closed = false;
	wire.onMessage((bytes) => {
		if (!closed) send(toBase64(bytes));
	});
	wire.onClose(() => {
		if (!closed) lost();
	});
	return {
		link,
		receive(data: string) {
			if (closed) return;
			try {
				wire.send(fromBase64(data));
			} catch {
				link.close();
			}
		},
		close() {
			closed = true;
			wire.close();
		},
	};
}

export function openSync(transport: SyncTransport): SyncChannel {
	const host = createHost({ onError: (error) => console.warn("Chord sync failed", error) });
	const wire = syncLink(transport.send, transport.lost);
	let closed = false;
	async function watch<T>(source: Watchable<T>, update: (value: T) => void) {
		const subscription = await source.watch(context);
		if (closed) return;
		update(subscription.value);
		subscription.start(async (call) => {
			if (closed) return;
			if (call.kind === "failed") throw call.error;
			update(call.value);
		});
		void subscription.closed.then(() => {
			if (!closed) transport.lost();
		});
	}

	async function connect(): Promise<ClientSync> {
		await host.load([], context);
		host.connect(wire.link, { principal: { kind: "gateway" } }, context);
		if (transport.member) {
			const ref = await host.get(Shared, {}, context);
			const listeners = new Set<(value: SharedView) => void>();
			let value: SharedView;
			await watch(ref.inbox, (next) => {
				value = next;
				for (const listener of listeners) listener(next);
			});
			return {
				onShared(listener) {
					listeners.add(listener);
					listener(value);
					return () => void listeners.delete(listener);
				},
				async selectShared(id) {
					await ref.select(id, context);
				},
				onSessions: () => () => {},
			};
		}
		const ref = await host.get(Development, {}, context);
		let end = 0;
		let sessions: SessionSummary[];
		const listeners = new Set<(value: SessionSummary[]) => void>();
		await watch(ref.feed, (next) => {
			const start = next.end - next.frames.length;
			if (start > end) transport.gap();
			for (let i = Math.max(0, end - start); i < next.frames.length; i++) {
				transport.event(JSON.parse(next.frames[i]!) as SessionEventEnvelope);
			}
			end = next.end;
		});
		await watch(ref.sessions, (next) => {
			sessions = next as SessionSummary[];
			for (const listener of listeners) listener(sessions);
		});
		return {
			onSessions(listener) {
				listeners.add(listener);
				listener(sessions);
				return () => void listeners.delete(listener);
			},
			onShared: () => () => {},
			async selectShared() {
				throw new Error("Member view required");
			},
		};
	}
	return {
		receive: wire.receive,
		ready: connect(),
		close() {
			closed = true;
			wire.close();
			void host.close(context);
		},
	};
}
