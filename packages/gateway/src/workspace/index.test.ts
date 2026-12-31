import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import type { GlobalEvent, MethodName, MethodParams, MethodResult, ServerFrame } from "@argonium/shared";
import { afterEach, expect, it } from "vitest";
import type { ClientConnection } from "../server.ts";
import { findFd } from "./file-completion.ts";
import { findRipgrep } from "./find-files.ts";
import { gitInstalled } from "./git.ts";
import { createWorkspace, type WorkspaceDeps } from "./index.ts";
import { loadTerminalSpawn } from "./terminals.ts";

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
	for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function temp(prefix: string): string {
	const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
	cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function setup(extra: Partial<WorkspaceDeps> = {}) {
	const home = temp("argonium-workspace-home-");
	const events: GlobalEvent[] = [];
	const workspace = createWorkspace({
		home,
		broadcast: (event) => events.push(event),
		sessionCwd: async () => undefined,
		...extra,
	});
	cleanups.push(() => workspace.dispose());
	const call = <M extends MethodName>(method: M, params: MethodParams<M>, client = connect().client) => {
		const handler = workspace.handlers[method] as (p: MethodParams<M>, c: ClientConnection) => Promise<MethodResult<M>>;
		return Promise.resolve().then(() => handler(params, client));
	};
	return { home, events, workspace, call };
}

function connect() {
	const frames: ServerFrame[] = [];
	const closers = new Set<() => void>();
	const client: ClientConnection = {
		id: "test",
		name: "test",
		userId: "owner",
		attached: new Set(),
		via: "direct",
		send: (frame) => void frames.push(frame),
		onClose(listener) {
			closers.add(listener);
			return () => void closers.delete(listener);
		},
	};
	return {
		client,
		frames,
		close: () => {
			for (const listener of closers) listener();
			closers.clear();
		},
	};
}

it("scopes automatic image reads to the named session, including symlink targets", async () => {
	const dir = temp("argonium-inline-");
	const { call, workspace, home } = setup({ sessionCwd: async (id) => (id === "child" ? dir : undefined) });
	expect(workspace.capabilities).toContain("fs.inlineImage");
	const path = join(dir, "demo 1.png");
	const outside = join(home, "demo 1.png");
	writeFileSync(path, "inside");
	writeFileSync(outside, "outside");
	writeFileSync(join(dir, "notes.txt"), "text");
	const preview = (target: string, inlineImageSessionId = "child") =>
		call("fs.readFile", { target, cwd: home, inlineImageSessionId });
	for (const target of ["demo%201.png", path]) {
		await expect(preview(target)).resolves.toMatchObject({ kind: "image", path, image: { mimeType: "image/png" } });
	}
	for (const target of ["notes.txt", outside, `../${basename(home)}/demo%201.png`])
		await expect(preview(target)).rejects.toMatchObject({ code: "bad_request" });
	await expect(preview("missing.png")).rejects.toMatchObject({ code: "not_found" });
	await expect(preview(path, "missing")).rejects.toMatchObject({ code: "bad_request" });
	symlinkSync(home, join(dir, "linked"), process.platform === "win32" ? "junction" : "dir");
	await expect(preview("linked/demo%201.png")).rejects.toMatchObject({ code: "bad_request" });
	await expect(call("fs.readFile", { target: outside })).resolves.toMatchObject({ path: outside, kind: "image" });
});

it("lists, writes, reads, manages, finds and searches files", async () => {
	const { call, events, workspace, home } = setup();
	const dir = temp("argonium-workspace-files-");
	expect(workspace.capabilities).toEqual(
		expect.arrayContaining(["fs.tree", "fs.manage", "fs.write", "fs.findFiles", "upload.chunked"]),
	);

	const created = await call("fs.createFile", { path: join(dir, "notes.txt") });
	expect(events.at(-1)).toEqual({ type: "fs_changed", directories: [dir] });
	const written = await call("fs.writeFile", { path: created.path, text: "needle in a haystack\n" });
	const read = await call("fs.readFile", { target: "notes.txt:1", cwd: dir });
	expect(read).toMatchObject({
		path: created.path,
		kind: "text",
		text: "needle in a haystack\n",
		hash: written.hash,
		line: 1,
	});
	await expect(
		call("fs.writeFile", { path: created.path, text: "x", expected: { size: 1, modifiedAt: 1, hash: "0" } }),
	).rejects.toMatchObject({ code: "conflict" });

	await call("fs.createDir", { path: join(dir, "sub") });
	await call("fs.copy", { from: created.path, to: join(dir, "sub", "copy.txt") });
	await call("fs.rename", { from: join(dir, "sub", "copy.txt"), to: join(dir, "sub", "moved.txt") });
	writeFileSync(join(dir, ".hidden"), "");
	expect((await call("fs.listDir", { path: dir, dirsOnly: false })).entries.map((entry) => entry.name)).toEqual([
		"sub",
		"notes.txt",
	]);
	expect(
		(await call("fs.listDir", { path: dir, dirsOnly: false, tree: true })).entries.map((entry) => entry.name),
	).toEqual(["sub", ".hidden", "notes.txt"]);
	expect((await call("fs.findFiles", { root: dir, query: "moved" })).files.map((file) => file.relative)).toEqual([
		"sub/moved.txt",
	]);
	const download = await call("fs.downloadFile", { path: created.path });
	expect(Buffer.from(download.data, "base64").toString()).toBe("needle in a haystack\n");
	await call("fs.delete", { path: join(dir, "sub") });
	expect((await call("fs.listDir", { path: dir, dirsOnly: true })).entries).toEqual([]);
	await expect(call("fs.createFile", { path: join(dir, ".git", "config") })).rejects.toMatchObject({
		code: "bad_request",
	});

	// fs.search runs ripgrep, and is only announced where there is one.
	expect(workspace.capabilities.includes("fs.search")).toBe(Boolean(findRipgrep(home)));
	if (workspace.capabilities.includes("fs.search")) {
		const found = await call("fs.search", { root: dir, query: "NEEDLE" });
		expect(found.matches).toEqual([{ path: "notes.txt", line: 1, column: 1, text: "needle in a haystack" }]);
	} else await expect(call("fs.search", { root: dir, query: "NEEDLE" })).rejects.toMatchObject({ code: "internal" });
});

it("completes @file references in a session's cwd", async () => {
	const dir = temp("argonium-workspace-complete-");
	writeFileSync(join(dir, "alpha.ts"), "");
	const { call, home } = setup({ sessionCwd: async (id) => (id === "s1" ? dir : undefined) });
	await expect(call("sessions.completeFile", { sessionId: "nope", textBeforeCursor: "@al" })).rejects.toMatchObject({
		code: "not_found",
	});
	expect(await call("sessions.completeFile", { sessionId: "s1", textBeforeCursor: "no reference" })).toBeNull();
	const result = await call("sessions.completeFile", { sessionId: "s1", textBeforeCursor: "see @al" });
	// Fuzzy matching is fd's; without it a partial name is completed from the folder itself, where that can be done.
	if (!findFd(home) && result === null) return;
	expect(result?.prefix).toBe("@al");
	expect(result?.items.map((item) => item.label)).toContain("alpha.ts");
});

it("stores whole and chunked uploads under the home's uploads directory", async () => {
	const { call, home } = setup();
	const whole = await call("files.upload", { name: "../a b.txt", data: Buffer.from("hello").toString("base64") });
	expect(whole.path.startsWith(join(home, "uploads"))).toBe(true);
	expect(whole.path.endsWith("/a b.txt")).toBe(true);
	expect(readFileSync(whole.path, "utf8")).toBe("hello");

	const bytes = Buffer.from("chunked content");
	const { uploadId } = await call("files.uploadBegin", { name: "big.bin", size: bytes.length });
	await expect(call("files.uploadChunk", { uploadId, offset: 3, data: "" })).rejects.toMatchObject({
		code: "conflict",
	});
	expect(
		await call("files.uploadChunk", { uploadId, offset: 0, data: bytes.subarray(0, 7).toString("base64") }),
	).toEqual({ received: 7 });
	await call("files.uploadChunk", { uploadId, offset: 7, data: bytes.subarray(7).toString("base64") });
	const committed = await call("files.uploadCommit", {
		uploadId,
		sha256: createHash("sha256").update(bytes).digest("hex"),
	});
	expect(readFileSync(committed.path, "utf8")).toBe("chunked content");
	expect(await call("files.uploadAbort", { uploadId })).toEqual({});
});

it.skipIf(!gitInstalled())("reads status, diffs and history of a repository", async () => {
	const { call, workspace } = setup();
	const repo = temp("argonium-workspace-git-");
	const git = (...args: string[]) =>
		execFileSync("git", [
			"-C",
			repo,
			"-c",
			"user.name=Test",
			"-c",
			"user.email=test@example.com",
			"-c",
			"commit.gpgsign=false",
			...args,
		]);
	git("init", "-q", "-b", "main");
	writeFileSync(join(repo, "a.txt"), "one\n");
	git("add", ".");
	git("commit", "-q", "-m", "first");
	writeFileSync(join(repo, "a.txt"), "one\ntwo\n");
	writeFileSync(join(repo, "new.txt"), "new\n");
	expect(workspace.capabilities).toEqual(expect.arrayContaining(["git", "git.commitDiff", "git.commitFiles"]));

	expect((await call("git.repositories", { cwd: repo })).repositories.map((entry) => entry.root)).toEqual([repo]);
	const status = await call("git.status", { repoRoot: repo });
	expect(status.branch).toBe("main");
	expect(status.files.map((file) => file.path)).toEqual(["a.txt", "new.txt"]);
	const diff = await call("git.diff", { repoRoot: repo, path: "a.txt" });
	expect(diff.diffs[0]?.diff).toContain("+two");
	const log = await call("git.log", { repoRoot: repo });
	expect(log.commits.map((commit) => commit.subject)).toEqual(["first"]);
	const hash = log.commits[0]!.hash;
	expect((await call("git.commitFiles", { repoRoot: repo, hash })).files.map((file) => file.path)).toEqual(["a.txt"]);
	expect((await call("git.commitDiff", { repoRoot: repo, hash })).diffs[0]?.diff).toContain("+one");
	await expect(call("git.status", { repoRoot: join(repo, "missing") })).rejects.toMatchObject({ code: "not_found" });
});

it.skipIf(!gitInstalled())("restricts local Git writes to an attached, trusted session repository", async () => {
	const repo = temp("argonium-session-git-");
	const unrelated = temp("argonium-other-git-");
	for (const root of [repo, unrelated]) {
		execFileSync("git", ["-C", root, "init", "-q", "-b", "main"]);
		writeFileSync(join(root, "a.txt"), "one\n");
	}
	let trusted = false;
	const { workspace, call, events } = setup({
		sessionCwd: async (id) => (id === "s" ? repo : undefined),
		canWriteGit: () => trusted,
	});
	expect(workspace.capabilities).toContain("git.write");
	const { client } = connect();
	const stage = async (repoRoot: string) => {
		const { revision } = await call("git.status", { repoRoot });
		return call(
			"git.write",
			{ sessionId: "s", repoRoot, revision: revision!, action: "stage", paths: ["a.txt"] },
			client,
		);
	};
	await expect(stage(repo)).rejects.toMatchObject({ code: "forbidden" });
	client.attached.add("s");
	await expect(stage(repo)).rejects.toMatchObject({ code: "forbidden" });
	trusted = true;
	await expect(stage(unrelated)).rejects.toMatchObject({ code: "forbidden" });
	await stage(repo);
	expect(events).toContainEqual({ type: "git_changed", repoRoot: repo });
	expect((await call("git.status", { repoRoot: repo })).files[0]?.staged).toBe("added");
});

it("routes terminal subscriptions per connection and keeps PTYs alive after disconnect", async () => {
	let data = (_data: string) => {};
	let exit = (_event: { exitCode: number }) => {};
	const { call, home, events } = setup({
		terminalSpawn: () => ({
			process: "sh",
			write() {},
			resize() {},
			kill() {
				exit({ exitCode: 0 });
			},
			onData(listener) {
				data = listener;
				return { dispose() {} };
			},
			onExit(listener) {
				exit = listener;
				return { dispose() {} };
			},
		}),
	});
	const a = connect();
	const b = connect();
	const info = await call("terminal.create", { cwd: home, cols: 80, rows: 24 }, a.client);
	const params = { terminalId: info.terminalId };
	expect(events).toEqual([{ type: "terminals_changed", cwd: home }]);
	data("before");
	expect(await call("terminal.attach", params, a.client)).toMatchObject({ data: "before", seq: 6 });
	data("after");
	// An attach flushes coalesced output to subscribers.
	expect(await call("terminal.attach", { ...params, sinceSeq: 6 }, b.client)).toMatchObject({
		data: "after",
		seq: 11,
		reset: false,
	});
	expect(a.frames.filter((frame) => frame.kind === "terminal_event")).toHaveLength(1);
	expect(b.frames).toHaveLength(0);
	await call("terminal.detach", params, a.client);
	a.close();
	expect((await call("terminal.list", {})).terminals[0]?.status).toBe("running");
	data("tail");
	exit({ exitCode: 0 });
	expect(a.frames).toHaveLength(1);
	expect(b.frames.map((frame) => frame.kind === "terminal_event" && frame.event.type)).toEqual(["output", "exit"]);
	expect((await call("terminal.rename", { ...params, title: " build " })).title).toBe("build");
	b.close();
	await call("terminal.close", params);
	expect((await call("terminal.list", {})).terminals).toEqual([]);
});

it("runs a command in a real terminal and pushes its output to the attached client", async (context) => {
	if (!loadTerminalSpawn()) return context.skip();
	const { call, home, workspace } = setup();
	expect(workspace.capabilities).toEqual(expect.arrayContaining(["terminal", "terminal.startDir", "terminal.rename"]));
	const { client, frames } = connect();
	const info = await call("terminal.create", { cwd: home, cols: 80, rows: 24 }, client);
	await call("terminal.attach", { terminalId: info.terminalId }, client);
	await call("terminal.write", { terminalId: info.terminalId, data: "echo h''i-from-pty\r" }, client);
	const output = () =>
		frames
			.map((frame) => (frame.kind === "terminal_event" && frame.event.type === "output" ? frame.event.data : ""))
			.join("");
	await expect.poll(output, { timeout: 8000 }).toContain("hi-from-pty");
	await call("terminal.close", { terminalId: info.terminalId }, client);
}, 15_000);
