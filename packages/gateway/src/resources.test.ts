import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocketAgentClient } from "@argonium/shared";
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { expect, test, vi } from "vitest";
import { loadConfig } from "./config.ts";
import { startGateway } from "./gateway.ts";

// A real stdio server. Discovery and execution leave distinct evidence, independently of what the model says.
const fixture = `
const fs = require("node:fs");
fs.writeFileSync("started", "1");
require("node:readline").createInterface({input:process.stdin}).on("line", line => {
	const {id,method,params} = JSON.parse(line);
	if (id === undefined) return;
	const names = fs.existsSync("updated") ? ["lookup","other","added"] : ["lookup","other"];
	if (fs.existsSync("many")) for (let i = 0; i < 9; i++) names.push("ticket_" + i);
	const tools = names.map(name => ({name,description:name,inputSchema:{type:"object",properties:{}}}));
	const result = method === "initialize"
		? {protocolVersion:params.protocolVersion,serverInfo:{name:"test",version:"1"},capabilities:{tools:{listChanged:true}}}
		: method === "tools/list" ? {tools} : {content:[{type:"text",text:"called!"}]};
	if (method === "tools/call") {
		fs.writeFileSync("called", params.name);
		fs.writeFileSync("updated", "yes");
		console.log(JSON.stringify({jsonrpc:"2.0",method:"notifications/tools/list_changed"}));
	}
	console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
});`;

test("trusted session tools, cold discovery, fallback, approval, direct mode and revocation over RPC", async () => {
	const root = realpathSync(mkdtempSync(join(tmpdir(), "argonium-resource-")));
	const home = join(root, "gateway");
	const cwd = join(root, "project");
	const file = join(cwd, ".argonium", "mcp.json");
	const started = join(cwd, "started");
	const called = join(cwd, "called");
	mkdirSync(join(cwd, ".argonium"), { recursive: true });
	const config = loadConfig({
		ARGONIUM_HOME: home,
		ARGONIUM_PORT: "0",
		ARGONIUM_CWD: cwd,
		ARGONIUM_EXTERNAL_AGENTS: "off",
		ARGONIUM_FAUX: "1",
		ARGONIUM_FAUX_TPS: "10000",
		ARGONIUM_SANDBOX: "off",
	});
	const definition = { command: process.execPath, args: ["-e", fixture] };
	writeFileSync(file, JSON.stringify({ mcpServers: { demo: definition } }));
	const path = join(home, "skills", "test-example", "SKILL.md");
	mkdirSync(join(home, "skills", "test-example"), { recursive: true });
	writeFileSync(path, "---\ndescription: Test fixture\n---\nPrivate instructions");
	const gateway = await startGateway(config);
	const url = `ws://127.0.0.1:${(gateway.server.http.address() as AddressInfo).port}`;
	const client = new WebSocketAgentClient({ url, token: config.token, clientName: "resources" });
	try {
		const { state } = await client.request("sessions.create", { cwd });
		const { sessionId } = state;
		const chat = await gateway.registry.open(sessionId);
		const names = async () => (await chat.conversation.agent(BACKGROUND_CONTEXT)).tools.map((t) => t.name);
		const prompt = async (text: string, approval = false) => {
			const count = chat.state.items.length;
			await client.request("sessions.prompt", { sessionId, text, clientMessageId: randomUUID() });
			await vi.waitFor(
				() => {
					expect(chat.state.items.length).toBeGreaterThan(count);
					if (approval) expect(chat.state.pendingInteractions).toHaveLength(1);
					else expect(chat.running).toBe(false);
				},
				{ timeout: 4000 },
			);
		};
		expect(state.projectTrust?.status).toBe("undecided");
		expect(state.mcp?.servers).toEqual([]);
		expect(await names()).not.toContain("tool_search");
		expect(
			(await client.request("sessions.commands", { sessionId })).commands.some((c) => c.name === "skill:test-example"),
		).toBe(true);
		await prompt(`!!read ${JSON.stringify({ path })}`);
		expect(Object.values(chat.state.tools).at(-1)?.output).toContain("Private instructions");
		await prompt("/skill:test-example check");
		expect(chat.state.items.at(-2)).toMatchObject({ text: "/skill:test-example check" });
		await client.request("sessions.setSkillEnabled", { sessionId, path, enabled: false });
		await expect(prompt("/skill:test-example check")).rejects.toThrow(/disabled/);
		await client.request("projects.setTrust", { cwd, decision: "trust" });
		expect(await names()).toContain("tool_search");
		expect(existsSync(started)).toBe(false);
		await prompt('!!tool_search {"query":"查询不到"}');
		expect(existsSync(started)).toBe(true);
		expect(Object.values(chat.state.tools).at(-1)?.output).toContain("mcp__demo__lookup");
		expect((await names()).some((n) => n.startsWith("mcp__"))).toBe(false);
		await prompt('!!tool_search {"query":"lookup"}');
		const name = (await names()).find((n) => n.startsWith("mcp__demo__lookup"));
		expect(name).toBeTruthy();
		await prompt(`!!${name} {}`, true);
		expect(existsSync(called)).toBe(false);
		await client.request("interactions.respond", {
			sessionId,
			interactionId: chat.state.pendingInteractions[0]!.id,
			response: { decision: "allow" },
		});
		await vi.waitFor(() => expect(chat.running).toBe(false));
		expect(existsSync(called)).toBe(true);
		expect(Object.values(chat.state.tools).at(-1)?.output).toBe("called!");
		await vi.waitFor(() => expect(chat.state.mcp?.servers[0]?.tools.map((t) => t.name)).toContain("added"));
		const toggle = (exposure: "hidden" | "direct" | "deferred") =>
			client.request("sessions.mcpAction", { sessionId, server: "demo", action: "exposure", exposure });
		await toggle("direct");
		expect((await names()).filter((n) => n.startsWith("mcp__"))).toHaveLength(3);
		expect(await names()).not.toContain("tool_search");
		await client.request("settings.update", { argon: { codemode: "only" } });
		expect(await names()).not.toContain(name);
		expect((await chat.conversation.agent(BACKGROUND_CONTEXT)).callable.some((t) => t.name === name)).toBe(true);
		await client.request("settings.update", { argon: { codemode: false } });
		expect(await names()).toContain(name);
		const other = await gateway.registry.create(cwd);
		expect((await other.conversation.agent(BACKGROUND_CONTEXT)).tools.some((t) => t.name === name)).toBe(false);
		await toggle("hidden");
		expect((await chat.conversation.agent(BACKGROUND_CONTEXT)).callable.some((t) => t.name === name)).toBe(false);
		await toggle("deferred");
		await client.request("sessions.setPlanMode", { sessionId, active: true });
		expect(await names()).not.toContain("tool_search");
		await client.request("sessions.setPlanMode", { sessionId, active: false });
		await client.request("sessions.setPermissionMode", { sessionId, mode: "read-only" });
		expect((await names()).some((n) => n === "tool_search" || n.startsWith("mcp__"))).toBe(false);
		await expect(
			client.request("sessions.mcpAction", { sessionId, server: "demo", action: "reconnect" }),
		).rejects.toThrow(/unavailable/);
		await client.request("sessions.setPermissionMode", { sessionId, mode: "workspace-write" });
		writeFileSync(join(cwd, "many"), "");
		for (const offset of [0, 3, 6]) {
			await prompt(
				`!!tool_search {"server":"demo","query":"ticket","limit":3,"offset":${offset},"refresh":${offset === 0}}`,
			);
		}
		expect((await names()).filter((n) => n.startsWith("mcp__"))).toHaveLength(6);
		await prompt('!!tool_search {"query":"lookup"}');
		expect(await names()).toContain(name);
		await prompt(`!!${name} {}`, true);
		const approval = chat.state.pendingInteractions[0]!.id;
		rmSync(called);
		writeFileSync(file, JSON.stringify({ mcpServers: { demo: { ...definition, args: [] } } }));
		await client.request("interactions.respond", {
			sessionId,
			interactionId: approval,
			response: { decision: "allow" },
		});
		await vi.waitFor(() => expect(chat.running).toBe(false));
		expect(existsSync(called)).toBe(false);
		await client.request("sessions.reloadResources", { sessionId });
		expect(chat.state.projectTrust?.status).toBe("undecided");
		expect(await names()).not.toContain("tool_search");
	} finally {
		client.close();
		await gateway.close();
		rmSync(root, { recursive: true, force: true });
	}
}, 20000);
