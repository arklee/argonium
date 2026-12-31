import { linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "../config.ts";
import { createConnection, RequestError, type RequestHandler } from "../server.ts";
import { openSettings, type TemporaryTrust } from "../settings.ts";
import type { Refresh } from "./execution.ts";
import { poolRouter, projectPlacement, sessionSlot } from "./pool.ts";
import { checkDatabase, prepareWorkers, workerCount } from "./topology.ts";

function fixture() {
	const home = mkdtempSync(join(tmpdir(), "argonium-shards-"));
	onTestFinished(() => rmSync(home, { recursive: true, force: true }));
	return loadConfig({ ARGONIUM_HOME: home });
}

it("retains the legacy database, remembers expansion and refuses to hide a shard", () => {
	const config = fixture();
	expect(workerCount(config, "inline")).toBe(1);
	for (const count of ["0", "-1", "2.5", "9", "01", " 2"])
		expect(() => loadConfig({ ARGONIUM_HOME: config.home, ARGONIUM_WORKERS: count })).toThrow("ARGONIUM_WORKERS");
	const topology = prepareWorkers(config.home, 3);
	expect(topology.slots[0]?.storage).toBe(config.home);
	for (const { storage } of topology.slots) writeFileSync(join(storage, "argonium.sqlite"), "existing");
	expect(() => workerCount(config, "inline")).toThrow("Unlisted");
	topology.commit(["main", "two", "three"]);
	expect(workerCount(config, "worker")).toBe(3);
	expect(workerCount({ ...config, workers: 4 }, "worker")).toBe(4);
	expect(() => workerCount({ ...config, workers: 2 }, "worker")).toThrow("omit");
	expect(() => workerCount(config, "inline")).toThrow("worker");
	expect(() => workerCount(config, "chord")).toThrow("worker");
	const dir = topology.slots[1]!.storage;
	rmSync(join(dir, "argonium.sqlite"));
	expect(() => workerCount(config, "worker")).toThrow("Missing");
	expect(() => checkDatabase(dir)).toThrow("Missing");
	linkSync(join(config.home, "argonium.sqlite"), join(dir, "argonium.sqlite"));
	expect(() => checkDatabase(dir)).toThrow("Invalid");
});

it("upgrades count-only pools and validates the complete database identity list", () => {
	const config = fixture();
	const { home } = config;
	const initial = prepareWorkers(home, 2);
	const file = join(home, "workers", "pool.json");
	for (const { storage } of initial.slots) writeFileSync(join(storage, "argonium.sqlite"), "existing");
	writeFileSync(file, JSON.stringify({ count: 2 }));
	expect(workerCount(config, "worker")).toBe(2);
	const legacy = prepareWorkers(home, 2);
	expect(legacy.slots.every((slot) => slot.existing && !slot.databaseId)).toBe(true);
	expect(() => legacy.commit(["one", "one"])).toThrow("duplicate");
	expect(() => legacy.commit(["one", undefined])).toThrow("Missing");
	legacy.commit(["A", "B"]);
	expect(prepareWorkers(home, 3).slots.map(({ databaseId, existing }) => [databaseId, existing])).toEqual([
		["A", true],
		["B", true],
		[undefined, false],
	]);
	for (const databases of [null, "id", [], ["A"], ["A", ""], ["A", "A"], [1, 2]]) {
		writeFileSync(file, JSON.stringify({ count: 2, databases }));
		expect(() => workerCount(config, "worker")).toThrow("identities");
	}
});

it("retains existing projects and allocates new paths once to the least populated database", () => {
	const { home } = fixture();
	const { place } = projectPlacement([[home, join(home, "other")], [], []]);
	expect(place(join(home, "child", ".."))).toBe(0);
	expect(place(join(home, "first"))).toBe(1);
	expect(place(join(home, "first"))).toBe(1);
	expect(place(join(home, "second"))).toBe(2);
	expect(place(join(home, "third"))).toBe(1);
	expect(place(join(home, "plugin"), true)).toBe(0);
	expect(place(join(home, "first"), true)).toBe(1);
});

it("routes only the identity consumed by the method and preserves parent affinity for subagents", () => {
	const params = { sessionId: "w1-c10~child", sessionPath: "argonium:w2-c42", inlineImageSessionId: "w3-c10" };
	for (const method of [
		"sessions.open",
		"sessions.setPinned",
		"sessions.setArchived",
		"sessions.delete",
		"sessions.folderlessInfo",
	] as const)
		expect(sessionSlot(method, params)).toBe(2);
	for (const method of [
		"sessions.prompt",
		"sessions.clone",
		"git.write",
		"subagents.steer",
		"interactions.respond",
		"extensions.call",
		"collaboration.ask",
	] as const)
		expect(sessionSlot(method, params)).toBe(1);
	expect(sessionSlot("fs.readFile", params)).toBe(3);
	for (const method of [
		"settings.update",
		"auth.logout",
		"providers.add",
		"subagents.save",
		"terminal.create",
		"projects.update",
	] as const)
		expect(sessionSlot(method, params)).toBe(0);
	expect(sessionSlot("sessions.attach", { sessionId: "c1~w2-c42" })).toBe(0);
});

function peer() {
	return {
		handle: vi.fn<RequestHandler>(async () => ({})),
		projectTarget: vi.fn(async (): Promise<"any" | "denied" | "primary"> => "any"),
		temporaryTrust: vi.fn(async (): Promise<TemporaryTrust> => []),
		refresh: vi.fn(async (_change: Refresh) => {}),
	};
}

function pool() {
	const config = fixture();
	const client = createConnection({ id: "test", userId: "owner", name: "web", via: "direct" }, vi.fn());
	const primary = peer();
	const second = peer();
	const peers: (ReturnType<typeof peer> | undefined)[] = [primary, second];
	const rememberTrust = vi.fn<(entries: TemporaryTrust) => void>();
	const handle = poolRouter(
		config,
		{
			protect: vi.fn(),
			place: () => 1,
			known: () => {
				throw new RequestError("unavailable", "no primary");
			},
		},
		() => peers,
		rememberTrust,
	);
	return { config, handle, client, peers, primary, second, rememberTrust };
}

it("does not fall back to a different database or create a project inside a chat directory", async () => {
	const { config, handle, client, primary, second } = pool();
	primary.projectTarget.mockResolvedValueOnce("denied");
	await expect(handle("sessions.attach", { sessionId: "w7-c1" }, client)).rejects.toMatchObject({ code: "not_found" });
	await expect(handle("sessions.create", { cwd: config.home }, client)).rejects.toMatchObject({ code: "bad_request" });
	for (const p of [primary, second]) expect(p.handle).not.toHaveBeenCalled();
	primary.handle.mockResolvedValueOnce({ state: { cwd: config.home } });
	await handle("sessions.create", { folderless: true }, client);
	expect(primary.handle).toHaveBeenCalledOnce();
	second.handle.mockRejectedValueOnce(new Error("lost"));
	await expect(handle("sessions.prompt", { sessionId: "w1-c3" }, client)).rejects.toThrow("lost");
	expect(primary.handle).toHaveBeenCalledOnce();
	expect(second.handle).toHaveBeenCalledOnce();
});

it("keeps healthy sessions usable without the primary, including approvals and replay", async () => {
	const { handle, client, peers, second } = pool();
	peers[0] = undefined;
	const sessionId = "w1-c3";
	await handle("sessions.attach", { sessionId, sinceSeq: 10 }, client);
	await handle("sessions.prompt", { sessionId }, client);
	await handle("interactions.respond", { sessionId }, client);
	await handle("sessions.setModel", { sessionId, sessionOnly: true }, client);
	await handle("sessions.revokePermission", { sessionId, scope: "session" }, client);
	await expect(handle("sessions.prompt", { sessionId: "c1" }, client)).rejects.toMatchObject({ code: "unavailable" });
	await expect(handle("sessions.create", {}, client)).rejects.toMatchObject({ code: "unavailable" });
	await expect(handle("sessions.setModel", { sessionId }, client)).rejects.toMatchObject({ code: "unavailable" });
	expect(second.handle).toHaveBeenCalledTimes(5);
});

it("only routes new projects to live workers and never moves a bound one", () => {
	const { home } = fixture();
	const missing = join(home, "missing");
	const p = projectPlacement([[home], [missing], []]);
	const available = [true, false, true];
	expect(p.place(missing, false, available)).toBe(1);
	expect(p.place(join(home, "available"), false, available)).toBe(2);
	expect(p.place(join(home, "special"), true, available)).toBe(0);
});

it("allows only previously assigned directories and safe reads on a healthy secondary", async () => {
	const { config, client, peers, second, rememberTrust } = pool();
	const project = join(config.home, "project");
	const managed = join(config.home, "managed");
	const unknown = join(config.home, "unknown");
	for (const dir of [project, managed, unknown]) mkdirSync(dir);
	const placement = projectPlacement([[], [project, managed]], [managed]);
	const handle = poolRouter(
		config,
		placement,
		() => peers,
		rememberTrust,
		() => "primary-model",
	);
	const chat = join(project, "new-chat");
	mkdirSync(chat);
	peers[0]!.handle.mockResolvedValueOnce({ state: { cwd: chat } });
	await handle("sessions.create", { folderless: true }, client);
	peers[0] = undefined;
	const offline = { code: "unavailable" };
	for (const cwd of [unknown, managed, join(project, "nested")])
		await expect(handle("sessions.create", { cwd }, client)).rejects.toMatchObject(offline);
	await expect(handle("sessions.create", { folderless: true }, client)).rejects.toMatchObject(offline);
	second.projectTarget.mockResolvedValueOnce("primary");
	await expect(handle("sessions.create", { cwd: project }, client)).rejects.toMatchObject(offline);
	second.projectTarget.mockResolvedValueOnce("denied");
	await expect(handle("sessions.create", { cwd: project }, client)).rejects.toMatchObject(offline);
	await expect(handle("fs.listDir", { path: chat }, client)).rejects.toMatchObject(offline);
	expect(second.projectTarget).toHaveBeenCalledWith(project, client.userId, "primary-model");
	const spoof = { sessionId: "w1-c42", cwd: project, target: "file.ts", path: project };
	for (const m of ["terminal.create", "fs.writeFile", "files.uploadBegin", "providers.list"] as const)
		await expect(handle(m, spoof, client)).rejects.toMatchObject(offline);
	await expect(handle("fs.readFile", { ...spoof, inlineImageSessionId: "c42" }, client)).rejects.toMatchObject(offline);
	await expect(handle("fs.readFile", { ...spoof, target: "../unknown/file" }, client)).rejects.toMatchObject(offline);
	symlinkSync(unknown, join(project, "link"), "junction");
	await expect(handle("fs.listDir", { path: join(project, "link") }, client)).rejects.toMatchObject(offline);
	expect(second.handle).not.toHaveBeenCalled();
	await handle("sessions.create", { cwd: project }, client);
	await handle("models.list", {}, client);
	await handle("fs.readFile", { ...spoof, target: "file.ts:3" }, client);
	await handle("fs.listDir", { path: project }, client);
	await handle("git.status", { repoRoot: project }, client);
	expect(second.handle).toHaveBeenCalledTimes(5);
	renameSync(project, join(config.home, "previous"));
	mkdirSync(project);
	await expect(handle("sessions.create", { cwd: project }, client)).rejects.toMatchObject(offline);
	expect(second.handle).toHaveBeenCalledTimes(5);
});

it("requires all workers for shared writes and provider totals and never relocates missing projects", async () => {
	const { handle, client, peers, primary } = pool();
	peers[1] = undefined;
	for (const method of [
		"settings.update",
		"projects.setTrust",
		"providers.remove",
		"providers.references",
		"sessions.create",
	] as const)
		await expect(handle(method, {}, client)).rejects.toMatchObject({ code: "unavailable" });
	await expect(handle("sessions.open", { sessionPath: "argonium:w1-c3" }, client)).rejects.toMatchObject({
		code: "unavailable",
	});
	await handle("sessions.prompt", { sessionId: "c1" }, client);
	expect(primary.handle).toHaveBeenCalledOnce();
});

it("never sends pending writes to a replacement, even when a project check races a restart", async () => {
	const { handle, client, peers, primary, second } = pool();
	const replacement = peer();
	second.handle.mockImplementationOnce(async () => {
		peers[1] = replacement;
		throw new Error("channel closed");
	});
	await expect(handle("sessions.prompt", { sessionId: "w1-c3" }, client)).rejects.toMatchObject({
		code: "unavailable",
	});
	primary.projectTarget.mockImplementationOnce(async () => {
		peers[1] = peer();
		return "any";
	});
	await expect(handle("sessions.create", {}, client)).rejects.toMatchObject({ code: "unavailable" });
	expect(second.handle).toHaveBeenCalledOnce();
	expect(replacement.handle).not.toHaveBeenCalled();
	expect(peers[1]!.handle).not.toHaveBeenCalled();
});

it("returns the committed write result when a different worker dies during refresh", async () => {
	const { handle, client, peers, primary, second } = pool();
	primary.handle.mockResolvedValueOnce({ saved: true });
	second.refresh.mockImplementationOnce(async () => {
		peers[1] = undefined;
		throw new Error("channel closed");
	});
	await expect(handle("settings.update", {}, client)).resolves.toEqual({ saved: true });
	expect(primary.handle).toHaveBeenCalledOnce();
	expect(second.refresh).toHaveBeenCalledOnce();
});

it("refreshes a newly ready worker after a concurrent commit without resending the write", async () => {
	const { handle, client, peers, primary, second } = pool();
	const replacement = peer();
	primary.handle.mockImplementationOnce(async () => {
		peers[1] = replacement;
		return { saved: true };
	});
	await expect(handle("settings.update", {}, client)).resolves.toEqual({ saved: true });
	expect(primary.handle).toHaveBeenCalledOnce();
	expect(second.refresh).not.toHaveBeenCalled();
	expect(replacement.handle).not.toHaveBeenCalled();
	expect(replacement.refresh).toHaveBeenCalledWith({ kind: "settings" });
});

it.each(["deny", "deny_session"])("protects a %s if the primary crashes before trust readback", async (decision) => {
	const { config, handle, client, peers, primary, second, rememberTrust } = pool();
	const open = (slot: number) => openSettings({ ...config, shard: { slot, count: 2, storage: config.home } });
	const writer = open(0);
	const survivor = open(1);
	const cwd = config.home;
	const other = join(cwd, "other");
	writer.setResourceTrust(cwd, "config", true, false);
	primary.handle.mockImplementation(async (_, raw) => {
		const change = raw as { cwd: string; decision: string };
		writer.setResourceTrust(
			change.cwd,
			"config",
			change.decision.startsWith("trust"),
			change.decision.endsWith("_session"),
		);
		return {};
	});
	primary.temporaryTrust.mockImplementation(async () => writer.temporaryTrust!());
	second.refresh.mockImplementation(async (change) => {
		if (change.kind === "trust") survivor.replaceTemporaryTrust!(change.entries);
	});
	for (const path of [cwd, other]) await handle("projects.setTrust", { cwd: path, decision: "trust_session" }, client);
	const stale = writer.temporaryTrust!();
	const replacement = open(0);
	primary.temporaryTrust.mockImplementationOnce(async () => {
		// The supervisor can already be launching a replacement before the rejected RPC settles.
		replacement.replaceTemporaryTrust!(rememberTrust.mock.lastCall![0]);
		peers[0] = undefined;
		throw new Error("channel closed");
	});
	await expect(handle("projects.setTrust", { cwd, decision }, client)).rejects.toMatchObject({ code: "unavailable" });
	for (const store of [replacement, survivor]) {
		expect(store.resourceTrust(cwd, "config")).toBe(false);
		expect(store.resourceTrust(other, "config")).toBe(true);
	}
	// A stale unrelated entry in a later full snapshot must not re-authorize the project.
	peers[0] = peer();
	peers[0].temporaryTrust.mockResolvedValue(stale);
	await handle("projects.setTrust", { cwd: other, decision: "trust_session" }, client);
	await expect(handle("projects.setTrust", { cwd, decision }, client)).rejects.toMatchObject({ code: "conflict" });
	expect(survivor.resourceTrust(cwd, "config")).toBe(false);
});

it("serializes trust changes through readback and propagates an uncertain denial to a live primary", async () => {
	const { config, handle, client, primary, second, rememberTrust } = pool();
	const writer = openSettings({ ...config, shard: { slot: 0, count: 2, storage: config.home } });
	const cwd = config.home;
	writer.setResourceTrust(cwd, "config", true, true);
	const slow = pendingRead();
	const reading = pendingRead();
	primary.temporaryTrust
		.mockImplementationOnce(async () => {
			reading.finish(null);
			await slow.result;
			return writer.temporaryTrust!();
		})
		.mockRejectedValueOnce(new Error("read failed"));
	const grant = handle("projects.setTrust", { cwd, decision: "trust_session" }, client);
	const revoke = handle("projects.setTrust", { cwd, decision: "deny" }, client);
	await reading.result;
	expect(primary.handle).toHaveBeenCalledOnce();
	slow.finish(null);
	await grant;
	await expect(revoke).rejects.toThrow("read failed");
	const entries = rememberTrust.mock.lastCall![0];
	writer.replaceTemporaryTrust!(entries);
	expect(writer.resourceTrust(cwd, "config")).toBe(false);
	for (const worker of [primary, second]) expect(worker.refresh).toHaveBeenLastCalledWith({ kind: "trust", entries });
});

it("retains the last complete developer indexes without promoting drafts or dropping healthy updates", async () => {
	const { handle, client, peers, primary, second } = pool();
	const older = { sessionId: "c1", modifiedAt: 1 };
	const newer = { sessionId: "w1-c3", modifiedAt: 2 };
	const latest = { ...older, modifiedAt: 3 };
	const project = { cwd: "/one", name: "preferred" };
	const other = { cwd: "/two" };
	primary.handle.mockResolvedValueOnce({ sessions: [older] }).mockResolvedValueOnce({ projects: [project] });
	second.handle
		.mockResolvedValueOnce({ sessions: [newer] })
		.mockResolvedValueOnce({ projects: [{ cwd: "/one" }, other] });
	await expect(handle("sessions.list", {}, client)).resolves.toEqual({ sessions: [newer, older] });
	await expect(handle("projects.list", {}, client)).resolves.toEqual({ projects: [project, other] });
	primary.handle.mockResolvedValueOnce({ sessions: [older] });
	second.handle.mockResolvedValueOnce({ sessions: [newer, { sessionId: "w1-c4", modifiedAt: 4 }] });
	await handle("sessions.list", { includeEmptyId: "w1-c4" }, client);
	primary.handle.mockResolvedValueOnce({ sessions: [latest] });
	second.handle.mockRejectedValueOnce(new RequestError("unavailable", "restarting"));
	await expect(handle("sessions.list", {}, client)).resolves.toEqual({ sessions: [latest, newer] });
	peers.fill(undefined);
	await expect(handle("sessions.list", {}, client)).resolves.toEqual({ sessions: [latest, newer] });
	await expect(handle("projects.list", {}, client)).resolves.toEqual({ projects: [project, other] });
	peers[1] = peer();
	peers[1].handle.mockResolvedValueOnce({ sessions: [] });
	await expect(handle("sessions.list", {}, client)).resolves.toEqual({ sessions: [latest] });
	peers[1].handle.mockRejectedValueOnce(new Error("invalid index"));
	await expect(handle("sessions.list", {}, client)).rejects.toThrow("invalid index");
});

it("does not cache member titles or suppress live authorization errors", async () => {
	const { handle, client, peers, primary, second } = pool();
	const member = createConnection({ id: "member", userId: "member", name: "web", via: "direct" }, vi.fn());
	primary.handle.mockResolvedValue({ sessions: [{ sessionId: "c1", modifiedAt: 1 }] });
	second.handle.mockResolvedValue({ sessions: [{ sessionId: "w1-c3", modifiedAt: 2 }] });
	await expect(handle("collaboration.list", {}, client)).resolves.toEqual({
		sessions: [{ sessionId: "w1-c3" }, { sessionId: "c1" }],
	});
	peers[1] = undefined;
	await expect(handle("collaboration.list", {}, member)).resolves.toEqual({ sessions: [{ sessionId: "c1" }] });
	primary.handle.mockRejectedValueOnce(new RequestError("forbidden", "access revoked"));
	await expect(handle("collaboration.list", {}, member)).rejects.toMatchObject({ code: "forbidden" });
	peers[0] = undefined;
	await expect(handle("collaboration.list", {}, client)).resolves.toEqual({ sessions: [] });
});

function pendingRead() {
	let finish!: (value: unknown) => void;
	const result = new Promise((resolve) => {
		finish = resolve;
	});
	return { result, finish };
}

it("discards a departed worker's reply even when it finished before the other workers", async () => {
	const { handle, client, peers, primary, second } = pool();
	const slow = pendingRead();
	const stale = { sessions: [{ sessionId: "w1-c1", modifiedAt: 2 }] };
	const current = { sessions: [{ sessionId: "w1-c2", modifiedAt: 3 }] };
	primary.handle.mockReturnValueOnce(slow.result).mockResolvedValue({ sessions: [] });
	second.handle.mockResolvedValue(stale);
	const pending = handle("sessions.list", {}, client);
	await expect(handle("sessions.list", {}, client)).resolves.toEqual(stale);
	peers[1] = peer();
	peers[1].handle.mockResolvedValue(current);
	slow.finish({ sessions: [] });
	await expect(pending).resolves.toEqual(current);
	expect(primary.handle).toHaveBeenCalledTimes(2);
	expect(peers[1].handle).toHaveBeenCalledOnce();
	peers[1] = undefined;
	await expect(handle("sessions.list", {}, client)).resolves.toEqual(current);
});

it("does not let out-of-order reads replace a newer complete summary", async () => {
	const { handle, client, peers, primary, second } = pool();
	const slow = pendingRead();
	const current = { projects: [{ cwd: "/new" }] };
	primary.handle.mockResolvedValue({ projects: [] });
	second.handle.mockReturnValueOnce(slow.result).mockResolvedValue(current);
	const pending = handle("projects.list", {}, client);
	await expect(handle("projects.list", {}, client)).resolves.toEqual(current);
	slow.finish({ projects: [{ cwd: "/old" }] });
	await expect(pending).resolves.toEqual(current);
	peers[1] = undefined;
	await expect(handle("projects.list", {}, client)).resolves.toEqual(current);
});
