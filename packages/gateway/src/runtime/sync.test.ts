import { setImmediate as turn } from "node:timers/promises";
import type { SharedView, SyncChannel } from "@argonium/shared";
import { Development, openSync, Shared, syncLink } from "@argonium/shared/chord";
import { createHost } from "@earendil-works/chord";
import { BACKGROUND_CONTEXT as context } from "@earendil-works/chord/context";
import { expect, onTestFinished, test, vi } from "vitest";
import { createConnection, type RequestHandler } from "../server.ts";
import { Delivery, Execution } from "./channel.ts";
import { connectSync } from "./sync.ts";

function gateway(developer: boolean, handle: RequestHandler) {
	let peer: Pick<SyncChannel, "receive" | "close">;
	const lost = vi.fn();
	const gap = vi.fn();
	const events: number[] = [];
	const client = createConnection(
		{ id: "connection", userId: developer ? "admin" : "member", name: "web", via: "direct" },
		(frame) => {
			if (frame.kind === "chord") peer.receive(frame.data);
		},
	);
	const sync = connectSync(client, developer, handle, lost);
	client.sync = sync;
	onTestFinished(() => {
		client.close();
		peer.close();
	});
	return {
		client,
		sync,
		lost,
		gap,
		events,
		async probe() {
			// Bypass openSync's choice of contract. The server alone decides what this peer can see.
			const host = createHost({ principal: { kind: "gateway" }, onError: lost, readyTimeout: 1000 });
			onTestFinished(() => host.close(context));
			await host.load([], context);
			const wire = syncLink(sync.receive, lost);
			peer = wire;
			host.connect(wire.link, { principal: { kind: "gateway" } }, context);
			return host;
		},
		open() {
			const channel = openSync({
				member: !developer,
				send: sync.receive,
				lost,
				gap,
				event: ({ seq }) => events.push(seq),
			});
			peer = channel;
			return channel.ready;
		},
	};
}

const shared = (sessionId: string) => ({ sessionId, title: sessionId, project: "project", canAsk: false });

test("a member cannot reach development, private contracts or an unshared session", async () => {
	const reads: string[] = [];
	const server = gateway(false, async (name, params, client) => {
		if (name === "collaboration.list") return { sessions: [shared("allowed")] };
		const { sessionId } = params as { sessionId: string };
		reads.push(`${client.userId}/${name}/${sessionId}`);
		return { ...shared(sessionId), messages: [], answers: [] };
	});
	const host = await server.probe();
	const view = await host.get(Shared, {}, context);
	await view.select("private", context);
	expect(view.inbox.value.detail?.sessionId).toBe("allowed");
	expect(new Set(reads)).toEqual(new Set(["member/collaboration.read/allowed"]));
	for (const type of [Development, Execution, Delivery]) {
		await expect(host.get(type, {}, context)).rejects.toMatchObject({ code: "unavailable" });
	}
	expect(server.lost).not.toHaveBeenCalled();
});

test("a failed transcript clears stale text but keeps other authorized conversations usable", async () => {
	let fail = false;
	const server = gateway(false, async (name, params) => {
		if (name === "collaboration.list") return { sessions: ["a", "b"].map(shared) };
		const { sessionId } = params as { sessionId: string };
		if (fail && sessionId === "a") throw new Error("read failed");
		return { ...shared(sessionId), messages: [], answers: [] };
	});
	const api = await server.open();
	let view: SharedView | undefined;
	api.onShared((value) => {
		view = value;
	});
	expect(view).toMatchObject({ detail: { sessionId: "a" }, unavailable: false });
	fail = true;
	server.sync.refresh();
	await vi.waitFor(() => expect(view).toEqual({ sessions: ["a", "b"].map(shared), detail: null, unavailable: true }));
	await api.selectShared("b");
	await vi.waitFor(() => expect(view).toMatchObject({ detail: { sessionId: "b" }, unavailable: false }));
});

test("switching shared conversations discards a late read for the previous selection", async () => {
	let release: (() => void) | undefined;
	const server = gateway(false, async (name, params) => {
		if (name === "collaboration.list") return { sessions: ["a", "b", "c"].map(shared) };
		const { sessionId } = params as { sessionId: string };
		if (sessionId === "b")
			await new Promise<void>((resolve) => {
				release = resolve;
			});
		return { ...shared(sessionId), messages: [], answers: [] };
	});
	const api = await server.open();
	const seen: string[] = [];
	api.onShared(({ detail }) => {
		if (detail) seen.push(detail.sessionId);
	});
	expect(seen).toEqual(["a"]);
	const first = api.selectShared("b");
	await vi.waitFor(() => expect(release).toBeDefined());
	const second = api.selectShared("c");
	await turn();
	release!();
	await Promise.all([first, second]);
	await vi.waitFor(() => expect(seen.at(-1)).toBe("c"));
	expect(seen).not.toContain("b");
	expect(server.lost).not.toHaveBeenCalled();
});

test("development sync preserves small batches, reports an overflow and continues at the newest tail", async () => {
	const { open, sync, events, gap, lost, client } = gateway(true, async () => ({ sessions: [] }));
	await open();
	const range = (start: number, count: number) => Array.from({ length: count }, (_, i) => start + i);
	function publish(seq: number) {
		sync.publish({ sessionId: "chat", seq, event: { type: "skills_changed", skills: [] } });
	}
	range(1, 10).forEach(publish);
	await vi.waitFor(() => expect(events).toEqual(range(1, 10)));
	expect(gap).not.toHaveBeenCalled();
	range(11, 300).forEach(publish);
	await vi.waitFor(() => expect(events.at(-1)).toBe(310));
	expect(gap).toHaveBeenCalledTimes(1);
	expect(events.slice(-128)).toEqual(range(183, 128));
	publish(311);
	await vi.waitFor(() => expect(events.at(-1)).toBe(311));
	client.close();
	publish(312);
	await turn();
	expect(events.at(-1)).toBe(311);
	expect(gap).toHaveBeenCalledTimes(1);
	expect(lost).not.toHaveBeenCalled();
});

test("member sync clears an offline selection, rechecks grants and respects subsequent choices", async () => {
	let online = true;
	let granted = true;
	const reads: string[] = [];
	const server = gateway(false, async (name, params) => {
		if (name === "collaboration.list") return { sessions: (online && granted ? ["w1-c1", "c2"] : ["c2"]).map(shared) };
		const { sessionId } = params as { sessionId: string };
		reads.push(sessionId);
		return { ...shared(sessionId), messages: [], answers: [] };
	});
	const api = await server.open();
	let view: SharedView | undefined;
	api.onShared((value) => {
		view = value;
	});
	const ready = (ready: boolean) => {
		online = ready;
		server.sync.workerChanged({ slot: 1, generation: "new", ready });
	};
	const offline = async () => {
		ready(false);
		await vi.waitFor(() => expect(view).toEqual({ sessions: [shared("c2")], detail: null, unavailable: true }));
	};
	expect(view).toMatchObject({ detail: { sessionId: "w1-c1" } });
	await offline();
	ready(true);
	await vi.waitFor(() => expect(view).toMatchObject({ detail: { sessionId: "w1-c1" } }));
	await offline();
	await api.selectShared("c2");
	await vi.waitFor(() => expect(view).toMatchObject({ detail: { sessionId: "c2" } }));
	ready(true);
	await vi.waitFor(() =>
		expect(view).toMatchObject({ sessions: ["w1-c1", "c2"].map(shared), detail: { sessionId: "c2" } }),
	);
	await api.selectShared("w1-c1");
	await vi.waitFor(() => expect(view).toMatchObject({ detail: { sessionId: "w1-c1" } }));
	await offline();
	granted = false;
	reads.length = 0;
	ready(true);
	await vi.waitFor(() => expect(view).toMatchObject({ sessions: [shared("c2")], detail: { sessionId: "c2" } }));
	expect(reads).toEqual(["c2"]);
	expect(server.lost).not.toHaveBeenCalled();
});
