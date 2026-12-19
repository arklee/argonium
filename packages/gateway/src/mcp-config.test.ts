import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MethodResult } from "@argonium/shared";
import { afterEach, beforeEach, expect, it } from "vitest";
import { McpConfig } from "./mcp-config.ts";

let home: string;
let cwd: string;
let config: McpConfig;
const global = { scope: "global" };
const http = { transport: "http", url: "https://example.org/mcp" };
const create = { ...global, name: "test", form: http, create: true };

beforeEach(() => {
	home = mkdtempSync(join(tmpdir(), "mcp-config-"));
	cwd = join(home, "repo");
	mkdirSync(cwd);
	config = new McpConfig(home);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function read() {
	return config.handle("mcp.config.getText", global) as MethodResult<"mcp.config.getText">;
}

it("round-trips raw JSON, protects credentials and refuses stale or invalid writes", () => {
	const initial = read();
	expect(initial).toMatchObject({ path: join(home, "mcp.json"), text: "" });
	const text = '{"mcpServers": {}}\n';
	const saved = config.handle("mcp.config.setText", { ...global, version: initial.version, text });
	expect(saved).toEqual({ version: read().version });
	expect(read().text).toBe(text);
	if (process.platform !== "win32") expect(statSync(initial.path).mode & 0o777).toBe(0o600);
	expect(() => config.handle("mcp.config.setText", { ...global, version: initial.version, text })).toThrow(
		expect.objectContaining({ code: "conflict" }),
	);
	for (const invalid of ["{", "[]", '{"mcpServers":[]}', '{"mcpServers":{"s":{"command":" "}}}']) {
		expect(() => config.handle("mcp.config.setText", { ...global, version: read().version, text: invalid })).toThrow();
		expect(read().text).toBe(text);
	}
});

it("edits and renames without dropping extension fields or retaining stale transport fields", () => {
	const server = { ...http, headers: { Authorization: "literal" }, description: "docs", extra: 123, enabled: false };
	writeFileSync(read().path, JSON.stringify({ custom: true, mcpServers: { old: server } }));
	const form = { transport: "stdio", command: "node", args: ["$HOME"], env: { TOKEN: "$TOKEN" }, cwd: "." };
	config.handle("mcp.config.saveServer", { ...create, create: false, previousName: "old", form, exposure: "direct" });
	const { transport: _, ...values } = form;
	expect(JSON.parse(read().text)).toEqual({
		custom: true,
		mcpServers: { test: { ...values, description: "docs", extra: 123, enabled: false, exposure: "direct" } },
	});
	expect(config.list(cwd, false)[0]).toMatchObject({ form, exposure: "direct", enabled: false });
	expect(() => config.handle("mcp.config.saveServer", create)).toThrow(expect.objectContaining({ code: "conflict" }));
	const before = read();
	expect(() => config.handle("mcp.config.saveServer", { ...create, create: false, exposure: "bad" })).toThrow();
	expect(read()).toEqual(before);
	config.handle("mcp.config.removeServer", { ...global, name: "test" });
	expect(JSON.parse(read().text)).toEqual({ custom: true, mcpServers: {} });
});

it("validates every imported entry and never partially imports", () => {
	config.handle("mcp.config.saveServer", create);
	const before = read();
	const servers = {
		good: { command: "node" },
		invalid: { url: "file:///tmp/test" },
		auth: { ...http, auth: { provider: "x" } },
		both: { command: "node", url: http.url },
		args: { command: "node", args: [2] },
		header: { url: http.url, headers: { token: "a\nb" } },
		sse: { type: "sse", url: http.url },
	};
	expect(() => config.handle("mcp.config.importServers", { ...global, servers })).toThrow(
		/invalid:.*auth:.*both:.*args:.*header:.*sse:/,
	);
	const incoming = { ...global, servers: { good: servers.good, test: servers.good } };
	expect(() => config.handle("mcp.config.importServers", incoming)).toThrow(
		expect.objectContaining({ code: "conflict" }),
	);
	expect(read()).toEqual(before);
	expect(config.handle("mcp.config.importServers", { ...incoming, replace: true })).toEqual({
		added: ["good"],
		replaced: ["test"],
	});
});

it("uses stable identities across defaults and gates project overrides and replacements on trust", () => {
	const target = { scope: "project", cwd };
	expect(config.projectFingerprint(cwd)).toBe("");
	config.handle("mcp.config.saveServer", create);
	const entry = config.list(cwd, false)[0]!;
	expect(entry).toMatchObject({ key: expect.stringMatching(/^[a-f0-9]{64}$/), exposure: "deferred" });
	expect(config.list(home, false)[0]?.key).not.toBe(entry.key);
	config.handle("mcp.config.setEnabled", { name: "test", enabled: false });
	const servers = { test: { exposure: "hidden" }, local: { command: "local" } };
	config.handle("mcp.config.importServers", { ...target, servers });
	const fingerprint = config.projectFingerprint(cwd);
	expect(fingerprint).toMatch(/^[a-f0-9]{64}$/);
	expect(config.handle("mcp.config.get", { cwd })).toMatchObject({
		project: { trusted: false, servers: [{ override: true, enabled: false }, { name: "local" }] },
	});
	expect(config.handle("mcp.config.get", { cwd }, true)).toMatchObject({ project: { trusted: true } });
	expect(config.list(cwd, false)).toEqual([{ ...entry, enabled: false }]);
	expect(config.list(cwd, true)).toMatchObject([
		{ ...entry, enabled: false, exposure: "hidden" },
		{ name: "local", scope: "project", source: join(cwd, ".argonium", "mcp.json") },
	]);
	config.handle("mcp.config.saveServer", { ...create, ...target, create: false });
	expect(config.projectFingerprint(cwd)).not.toBe(fingerprint);
	expect(config.list(cwd, true)[0]?.key).not.toBe(entry.key);
	config.handle("mcp.config.saveServer", { ...create, create: false, exposure: "direct" });
	expect(config.list(cwd, false)[0]?.key).toBe(entry.key);
	config.handle("mcp.config.saveServer", { ...create, create: false, form: { ...http, url: "https://other.test" } });
	expect(config.list(cwd, false)[0]?.key).not.toBe(entry.key);
});

it("reports invalid files without running them and allows raw editor repair", () => {
	writeFileSync(read().path, "broken");
	expect(config.list(cwd, true)).toEqual([]);
	expect(config.errors(cwd, true)).toEqual([expect.stringContaining("Invalid JSON")]);
	expect(config.handle("mcp.config.get", {})).toMatchObject({
		global: { exists: true, servers: [], error: expect.any(String) },
	});
	config.handle("mcp.config.setText", { ...global, version: read().version, text: '{"mcpServers":{}}' });
	expect(config.errors(cwd, true)).toEqual([]);
});

it("keeps valid siblings discoverable, respects disabled imports and pins trust to the exact project bytes", () => {
	writeFileSync(read().path, JSON.stringify({ mcpServers: { broken: {}, ok: { command: "demo", disabled: true } } }));
	expect(config.list(cwd, false)).toMatchObject([{ name: "ok", enabled: false }]);
	expect(config.errors(cwd, false)[0]).toContain("broken");
	const target = { scope: "project", cwd };
	config.handle("mcp.config.saveServer", { ...create, ...target });
	const fingerprint = config.projectFingerprint(cwd);
	config.handle("mcp.config.saveServer", {
		...create,
		...target,
		create: false,
		form: { ...http, url: "https://example.net" },
	});
	expect(config.effective(cwd, true, fingerprint).entries.map((s) => s.name)).toEqual(["ok"]);
});

it.each(["file", "directory"])("refuses project %s links on reads and writes", (kind) => {
	const dir = join(cwd, ".argonium");
	const outside = join(home, "outside");
	mkdirSync(outside);
	const file = join(outside, "mcp.json");
	const text = '{"mcpServers":{"secret":{"command":"run"}}}';
	writeFileSync(file, text);
	if (kind === "file") {
		mkdirSync(dir);
		symlinkSync(file, join(dir, "mcp.json"));
	} else symlinkSync(outside, dir, "dir");
	const target = { scope: "project", cwd };
	expect(config.errors(cwd, false)).toEqual([]);
	expect(config.errors(cwd, true)).toHaveLength(1);
	expect(config.list(cwd, true)).toEqual([]);
	expect(() => config.handle("mcp.config.getText", target)).toThrow();
	expect(() => config.handle("mcp.config.saveServer", { ...create, ...target })).toThrow();
	expect(readFileSync(file, "utf8")).toBe(text);
});
