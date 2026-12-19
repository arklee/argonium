import { createHash, randomUUID } from "node:crypto";
import {
	closeSync,
	constants,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import type {
	McpConfigFile,
	McpConfigScope,
	McpConfigServer,
	McpExposure,
	McpServerForm,
	MethodName,
} from "@argonium/shared";
import * as z from "zod";
import { RequestError } from "./server.ts";

export interface McpEntry {
	name: string;
	source: string;
	scope: McpConfigScope;
	enabled: boolean;
	exposure: McpExposure;
	form: McpServerForm;
	description?: string;
	key: string;
}

type ConfigMethod = Extract<MethodName, `mcp.config.${string}`>;
type Fields = Record<string, unknown>;
type Location = { path: string; scope: McpConfigScope };
const formKeys = ["command", "args", "env", "cwd", "url", "headers", "transport", "type"];
const literal = z.string().refine((s) => !s.includes("\0"));
const required = literal.refine((s) => !!s.trim());
const stdio = z.object({
	transport: z.literal("stdio"),
	command: required,
	args: z.array(literal).optional(),
	env: z.record(z.string().regex(/^[^=\0]+$/), literal).optional(),
	cwd: required.optional(),
	url: z.never().optional(),
	headers: z.never().optional(),
});
const http = z.object({
	transport: z.literal("http"),
	url: required.refine((s) => {
		if (!/^https?:\/\//i.test(s) || !URL.canParse(s)) return false;
		const url = new URL(s);
		return !url.username && !url.password;
	}),
	headers: z.record(z.string().regex(/^[!#$%&'*+.^_`|~\w-]+$/), z.string().regex(/^[\t -~]*$/)).optional(),
	command: z.never().optional(),
	args: z.never().optional(),
	env: z.never().optional(),
	cwd: z.never().optional(),
});
const metadata = z.object({
	enabled: z.boolean().optional(),
	exposure: z.enum(["codemode", "deferred", "direct", "hidden"]).optional(),
	description: z.string().optional(),
});

function check(condition: unknown, message: string): asserts condition {
	if (!condition) throw new RequestError("bad_request", message);
}

function fields(value: unknown): Fields {
	check(value && typeof value === "object" && !Array.isArray(value), "Expected an object");
	return value as Fields;
}

function serverName(value: unknown): string {
	check(typeof value === "string" && /^[\w-]+$/.test(value) && value !== "__proto__", "Invalid MCP server name");
	return value;
}

function server(name: string, raw: Fields, scope: McpConfigScope): McpConfigServer {
	serverName(name);
	check(!("auth" in raw || "oauth" in raw || "authProvider" in raw), "Unsupported MCP authentication");
	check(!("shell" in raw) || raw.shell === false, "Shell execution is unsupported");
	check(!("disabled" in raw) || typeof raw.disabled === "boolean", "Invalid disabled flag");
	const meta = metadata.safeParse(raw);
	check(meta.success, "Invalid enabled, exposure or description");
	const base = { name, enabled: meta.data.enabled ?? !raw.disabled, exposure: meta.data.exposure };
	if (scope === "project" && ("enabled" in raw || "exposure" in raw)) {
		if (Object.keys(raw).every((k) => k === "enabled" || k === "exposure")) return { ...base, override: true };
	}
	const transport = "command" in raw ? "stdio" : "http";
	for (const key of ["type", "transport"]) {
		check(!(key in raw) || raw[key] === transport, `Unsupported or inconsistent ${key}`);
	}
	const parsed = (transport === "stdio" ? stdio : http).safeParse({ ...raw, transport });
	check(
		parsed.success,
		`Invalid ${transport} configuration: ${parsed.error?.issues.map((i) => i.path.join(".")).join(", ")}`,
	);
	return { ...base, form: parsed.data };
}

function validate(servers: Fields, scope: McpConfigScope, diagnostics?: string[]) {
	const result: McpConfigServer[] = [];
	const errors: string[] = [];
	for (const [name, value] of Object.entries(servers)) {
		try {
			result.push(server(name, fields(value), scope));
		} catch (error) {
			errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
		}
	}
	if (diagnostics) diagnostics.push(...errors);
	else check(!errors.length, errors.join("; "));
	return result;
}

function parse(text: string | undefined) {
	if (text === undefined) return { mcpServers: {} as Fields };
	let value: unknown;
	try {
		value = JSON.parse(text);
	} catch {
		throw new RequestError("bad_request", "Invalid JSON in mcp.json");
	}
	const root = fields(value);
	check("mcpServers" in root, "Expected an mcpServers object");
	return { ...root, mcpServers: fields(root.mcpServers) };
}

function hash(value: string | Buffer) {
	return createHash("sha256").update(value).digest("hex");
}

function project(cwd: unknown): Location {
	check(typeof cwd === "string" && required.safeParse(cwd).success, "Project cwd required");
	return { scope: "project", path: resolve(cwd, ".argonium", "mcp.json") };
}

function versionCheck(actual: string, expected: unknown) {
	check(typeof expected === "string", "Version required");
	if (actual !== expected) throw new RequestError("conflict", "mcp.json changed on disk");
}

export class McpConfig {
	private readonly global: Location;

	constructor(home: string) {
		this.global = { scope: "global", path: resolve(home, "mcp.json") };
	}

	private guard({ path, scope }: Location) {
		const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
		check(!dir || dir.isDirectory(), "Unsafe MCP config directory");
		if (scope === "project") {
			// With the default home, a session rooted at ~ would otherwise edit global defaults as project settings.
			check(path !== this.global.path, "Project directory is gateway home");
			const cwd = lstatSync(dirname(dirname(path)), { throwIfNoEntry: false });
			check(!cwd || cwd.isDirectory(), "Unsafe MCP project directory");
			const home = lstatSync(dirname(this.global.path), { throwIfNoEntry: false });
			check(!dir || !home || dir.dev !== home.dev || dir.ino !== home.ino, "Project directory is gateway home");
		}
	}

	private read(target: Location) {
		this.guard(target);
		const info = lstatSync(target.path, { throwIfNoEntry: false });
		if (!info) return { text: undefined, version: "missing" };
		check(info.isFile() && info.nlink === 1, "Unsafe MCP config file");
		const fd = openSync(target.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
		try {
			this.guard(target);
			const opened = fstatSync(fd);
			check(opened.dev === info.dev && opened.ino === info.ino && opened.nlink === 1, "MCP config file changed");
			check(opened.size <= 2 * 1024 * 1024, "MCP config too large");
			const data = readFileSync(fd);
			return { text: data.toString("utf8"), version: hash(data) };
		} finally {
			closeSync(fd);
		}
	}

	private write(target: Location, text: string, version: string) {
		check(Buffer.byteLength(text) <= 2 * 1024 * 1024, "MCP config too large");
		validate(parse(text).mcpServers, target.scope);
		const dir = dirname(target.path);
		if (!lstatSync(dir, { throwIfNoEntry: false })) mkdirSync(dir, { mode: 0o700 });
		this.guard(target);
		const temp = join(dir, `.mcp-${randomUUID()}.tmp`);
		const fd = openSync(temp, "wx", 0o600);
		try {
			try {
				writeFileSync(fd, text);
			} finally {
				closeSync(fd);
			}
			versionCheck(this.read(target).version, version);
			renameSync(temp, target.path);
		} catch (error) {
			unlinkSync(temp);
			throw error;
		}
		return { version: hash(text) };
	}

	projectFingerprint(cwd: string): string {
		try {
			const { text, version } = this.read(project(cwd));
			return text === undefined ? "" : version;
		} catch {
			return "";
		}
	}

	private load(target: Location, expected?: string) {
		const file: McpConfigFile = { ...target, exists: false, servers: [] };
		let raw: Fields = {};
		try {
			const { text, version } = this.read(target);
			if (expected !== undefined && (text === undefined ? "" : version) !== expected)
				throw new Error("MCP configuration changed. Review project trust again.");
			file.exists = text !== undefined;
			raw = parse(text).mcpServers;
			// An invalid external entry must not hide unrelated servers. Writes still validate the entire file.
			const errors: string[] = [];
			file.servers = validate(raw, target.scope, errors);
			if (errors.length) file.error = errors.join("; ");
		} catch (error) {
			file.error = error instanceof Error ? error.message : String(error);
		}
		return { file, raw };
	}

	effective(cwd: string, trusted: boolean, expected?: string) {
		const entries = new Map<string, McpEntry>();
		const errors: string[] = [];
		for (const target of trusted ? [this.global, project(cwd)] : [this.global]) {
			const { file, raw } = this.load(target, target.scope === "project" ? expected : undefined);
			if (file.error) errors.push(`${target.path}: ${file.error}`);
			for (const { name, form, enabled, exposure } of file.servers) {
				const config = fields(raw[name]);
				if (!form) {
					const inherited = entries.get(name);
					if (!inherited) {
						errors.push(`${target.path}: No global server to override: ${name}`);
						continue;
					}
					if ("enabled" in config) inherited.enabled = enabled;
					if (exposure) inherited.exposure = exposure;
					continue;
				}
				entries.set(name, {
					name,
					source: target.path,
					scope: target.scope,
					form,
					enabled,
					exposure: exposure ?? "deferred",
					description: config.description as string | undefined,
					// A defaults-only change must not reset session overrides or invalidate the transport cache.
					key: hash(JSON.stringify([resolve(cwd), name, target.scope, form])),
				});
			}
		}
		return { entries: [...entries.values()], errors };
	}

	list(cwd: string, trusted: boolean): McpEntry[] {
		return this.effective(cwd, trusted).entries;
	}

	errors(cwd: string, trusted: boolean): string[] {
		return this.effective(cwd, trusted).errors;
	}

	handle(method: ConfigMethod, params: unknown, trusted = false): unknown {
		const p = fields(params);
		if (method === "mcp.config.get") {
			const global = this.load(this.global).file;
			if (p.cwd === undefined) return { global };
			const loaded = this.load(project(p.cwd));
			for (const s of loaded.file.servers) {
				if (s.override && !("enabled" in fields(loaded.raw[s.name]))) {
					s.enabled = global.servers.find((g) => g.name === s.name)?.enabled ?? true;
				}
			}
			return { global, project: { ...loaded.file, trusted } };
		}
		const scope = method === "mcp.config.setEnabled" ? "global" : p.scope;
		check(scope === "global" || scope === "project", "Invalid MCP scope");
		const target = scope === "global" ? this.global : project(p.cwd);
		const { text, version } = this.read(target);
		if (method === "mcp.config.getText") return { path: target.path, text: text ?? "", version };
		if (method === "mcp.config.setText") {
			versionCheck(version, p.version);
			check(typeof p.text === "string", "Text required");
			return this.write(target, p.text, version);
		}
		const root = parse(text);
		const servers = root.mcpServers;
		let result = {};
		if (method === "mcp.config.importServers") {
			const incoming = fields(p.servers);
			check(Object.keys(incoming).length, "No servers to import");
			check(p.replace === undefined || typeof p.replace === "boolean", "Invalid replace flag");
			validate(incoming, scope);
			const added: string[] = [];
			const replaced: string[] = [];
			for (const [name, config] of Object.entries(incoming)) {
				const exists = Object.hasOwn(servers, name);
				if (exists && !p.replace) throw new RequestError("conflict", `Server already exists: ${name}`);
				(exists ? replaced : added).push(name);
				servers[name] = config;
			}
			result = { added, replaced };
		} else {
			const name = serverName(p.name);
			if (method === "mcp.config.saveServer") {
				check(typeof p.create === "boolean", "Invalid create flag");
				const previous = p.previousName === undefined ? name : serverName(p.previousName);
				if ((p.create || previous !== name) && Object.hasOwn(servers, name)) {
					throw new RequestError("conflict", `Server already exists: ${name}`);
				}
				check(p.create || Object.hasOwn(servers, previous), `Unknown server: ${previous}`);
				const config = p.create ? {} : fields(servers[previous]);
				const form = fields(p.form);
				check(form.transport === "http" || form.transport === "stdio", "Invalid transport");
				check(
					Object.keys(form).every((key) => formKeys.includes(key) && key !== "type"),
					"Invalid form field",
				);
				const parsed = server(name, form, scope).form;
				check(parsed, "Invalid form");
				const { transport: _, ...values } = parsed;
				for (const key of formKeys) delete config[key];
				if (p.exposure !== undefined) config.exposure = p.exposure;
				if (!p.create && previous !== name) delete servers[previous];
				servers[name] = { ...config, ...values };
			} else {
				check(Object.hasOwn(servers, name), `Unknown server: ${name}`);
				if (method === "mcp.config.removeServer") delete servers[name];
				else {
					check(method === "mcp.config.setEnabled" && typeof p.enabled === "boolean", "Invalid enabled flag");
					fields(servers[name]).enabled = p.enabled;
				}
			}
		}
		this.write(target, `${JSON.stringify(root, null, "\t")}\n`, version);
		return result;
	}
}
