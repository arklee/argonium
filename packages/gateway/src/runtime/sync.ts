import {
	type MethodParams,
	type MethodResult,
	type SessionEventEnvelope,
	type SessionSummary,
	type SharedView,
	sessionWorker,
	type WorkerState,
} from "@argonium/shared";
import { Development, Shared, SyncHost, syncLink } from "@argonium/shared/chord";
import { createHost, defineFacet, type FollowAttach, type FollowObserver } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { diffRevisions, type JsonValue, type Op } from "@earendil-works/chord/delta";
import { log } from "../config.ts";
import { type ClientConnection, RequestError, type RequestHandler } from "../server.ts";

/** Adapt an existing immutable projection to Chord. Chord owns initial hydration, delta
 * composition, subscriber flow control and watch lifetimes. Values here already crossed JSON IPC. */
function projection<T>(initial: T) {
	let current = initial;
	const observers = new Set<FollowObserver<unknown>>();
	const attach: FollowAttach<T> = async (observer) => {
		observers.add(observer);
		return { value: current, detach: () => void observers.delete(observer) };
	};
	return {
		attach,
		get value() {
			return current;
		},
		set(value: T, ops = diffRevisions(current as JsonValue, value as JsonValue)) {
			current = value;
			if (!ops.length) return;
			for (const observer of observers) observer.advance({ kind: "value", value, ops, retired: false }, context);
		},
	};
}

// One stream per connection. Its source is already filtered by the worker's full/paged attachments.
// Keep a single oversize frame if needed. A consumer behind this tail replays via sessions.attach.
function sessionFeed() {
	const source = projection({ end: 0, frames: [] as string[] });
	let chars = 0;
	return {
		attach: source.attach,
		publish(envelope: SessionEventEnvelope) {
			const frame = JSON.stringify(envelope);
			const { end, frames } = source.value;
			let drop = 0;
			chars += frame.length;
			while (drop < frames.length && (frames.length - drop >= 128 || chars > 512 * 1024))
				chars -= frames[drop++]!.length;
			const ops: Op[] = [["s", ["end"], end + 1]];
			if (drop) ops.push(["p", ["frames"], 0, drop, []]);
			ops.push(["p", ["frames"], frames.length - drop, 0, [frame]]);
			source.set({ end: end + 1, frames: [...frames.slice(drop), frame] }, ops);
		},
	};
}

/** Public connections never join the private execution host. Each gets an untrusted link
 * to an isolated host with exactly one read model, no upstream route, and no execution methods. */
export function connectSync(client: ClientConnection, developer: boolean, handle: RequestHandler, lost: () => void) {
	const host = createHost<{ kind: string; connection?: string }>({
		address: SyncHost(),
		principal: { kind: "gateway" },
		onError: log,
	});
	const wire = syncLink((data) => client.send({ kind: "chord", data }), lost);
	const feed = sessionFeed();
	const sessions = projection<SessionSummary[]>([]);
	const inbox = projection<SharedView>({ sessions: [], detail: null, unavailable: false });
	let selected = "";
	let waitingFor: number | undefined;
	let revision = 0;
	let refreshing: Promise<void> | undefined;
	let started = false;
	let closed = false;

	// Bind every query to the authenticated connection. The execution layer checks sharing,
	// project membership and branch identity again after loading a shared conversation.
	function read<M extends "collaboration.list" | "collaboration.read" | "sessions.list">(
		name: M,
		params: MethodParams<M>,
	) {
		return handle(name, params, client) as Promise<MethodResult<M>>;
	}
	async function updateInbox(current: number) {
		const list = await read("collaboration.list", {});
		if (current !== revision || closed) return;
		if (waitingFor !== undefined) {
			inbox.set({ sessions: list.sessions, detail: null, unavailable: true });
			return;
		}
		const id = list.sessions.find((s) => s.sessionId === selected)?.sessionId ?? list.sessions[0]?.sessionId;
		selected = id ?? "";
		const view = { sessions: list.sessions, detail: null, unavailable: false };
		if (!id || inbox.value.detail?.sessionId !== id) inbox.set(view);
		if (!id) return;
		const detail = await read("collaboration.read", { sessionId: id }).catch(() => null);
		if (current !== revision || closed) return;
		if (detail) inbox.set({ ...view, detail });
		else {
			// A failed transcript must not hide the other conversations. Recheck access before showing titles.
			const latest = await read("collaboration.list", {});
			if (current === revision && !closed)
				inbox.set({ sessions: latest.sessions, detail: null, unavailable: latest.sessions.length > 0 });
		}
	}
	async function update() {
		while (!closed) {
			const current = revision;
			try {
				if (developer) {
					const list = await read("sessions.list", {});
					if (current !== revision || closed) continue;
					sessions.set(list.sessions);
				} else await updateInbox(current);
			} catch (error) {
				if (current !== revision || closed) continue;
				if (developer) {
					if (error instanceof RequestError && error.code === "unavailable") break;
					log("Session list sync failed", error);
					lost();
				} else inbox.set({ sessions: [], detail: null, unavailable: true });
			}
			if (current === revision) break;
		}
		refreshing = undefined;
	}
	function refresh() {
		revision++;
		if (!started || closed) return;
		refreshing ??= update();
		return refreshing;
	}
	// Only hydrate after the peer actually holds this view. Handshake processing never waits for a database read.
	function live<T>(attach: FollowAttach<T>): FollowAttach<T> {
		return async (observer, ctx) => {
			await refresh();
			if (!closed) return attach(observer, ctx);
		};
	}
	const facet = defineFacet((f) => {
		if (developer) {
			f.serve(Development, (_params, _principal, self) => ({
				sessions: self.follow(live(sessions.attach)),
				feed: self.follow(feed.attach),
			}));
		} else {
			f.serve(Shared, (_params, _principal, self) => ({
				inbox: self.follow(live(inbox.attach)),
				async select(id) {
					if (selected !== id) waitingFor = undefined;
					selected = id;
					await refresh();
					return null;
				},
			}));
		}
	});
	async function start() {
		started = true;
		await host.load([{ name: "@argonium/sync", facet }], context);
		if (!closed)
			host.accept(
				wire.link,
				{
					principal: { kind: "viewer", connection: client.id },
					trusted: false,
					limits: { part: 65536, decoded: 65536 },
				},
				context,
			);
	}
	client.onClose(() => {
		closed = true;
		wire.close();
		void host.close(context);
	});
	return {
		receive(data: string) {
			// Wait for the client's first frame, since the browser may still be loading the optional module.
			if (!started)
				void start().catch((error) => {
					if (!closed) {
						log("Could not start sync", error);
						lost();
					}
				});
			wire.receive(data);
		},
		workerChanged({ slot, ready }: WorkerState) {
			if (!developer) {
				if (ready) {
					if (waitingFor === slot) waitingFor = undefined;
				} else {
					// Drop affected titles and text immediately. Remember only an authorized selection,
					// and check membership again before restoring it after recovery.
					const view = inbox.value;
					const online = (id: string) => sessionWorker(id) !== slot;
					if (!online(selected) && view.sessions.some((s) => s.sessionId === selected)) waitingFor = slot;
					inbox.set({
						sessions: view.sessions.filter((s) => online(s.sessionId)),
						detail: view.detail && online(view.detail.sessionId) ? view.detail : null,
						unavailable: waitingFor !== undefined || view.unavailable,
					});
				}
			}
			void refresh();
		},
		publish: feed.publish,
		refresh: () => void refresh(),
	};
}
