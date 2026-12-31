import { linkSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished, vi } from "vitest";
import { loadConfig } from "../config.ts";
import { createConnection } from "../server.ts";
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
	topology.commit();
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

it("retains existing projects and allocates new paths once to the least populated database", () => {
	const { home } = fixture();
	const place = projectPlacement([[home, join(home, "other")], [], []]);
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

it("does not fall back to a different database or create a project inside a chat directory", async () => {
	const config = fixture();
	const client = createConnection({ id: "test", userId: "owner", name: "web", via: "direct" }, vi.fn());
	const peer = () => ({
		handle: vi.fn(async () => ({})),
		projectTarget: vi.fn(async () => "denied" as const),
		temporaryTrust: async () => [],
		refresh: vi.fn(async () => {}),
	});
	const peers = [peer(), peer()];
	const handle = poolRouter(
		config,
		() => 1,
		() => peers,
		vi.fn(),
	);
	await expect(handle("sessions.attach", { sessionId: "w7-c1" }, client)).rejects.toMatchObject({ code: "not_found" });
	await expect(handle("sessions.create", { cwd: config.home }, client)).rejects.toMatchObject({ code: "bad_request" });
	for (const p of peers) expect(p.handle).not.toHaveBeenCalled();
	await handle("sessions.create", { folderless: true }, client);
	expect(peers[0]!.handle).toHaveBeenCalledOnce();
	peers[1]!.handle.mockRejectedValueOnce(new Error("lost"));
	await expect(handle("sessions.prompt", { sessionId: "w1-c3" }, client)).rejects.toThrow("lost");
	expect(peers[0]!.handle).toHaveBeenCalledOnce();
	expect(peers[1]!.handle).toHaveBeenCalledOnce();
});
