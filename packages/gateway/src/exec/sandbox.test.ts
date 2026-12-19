import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, test } from "vitest";
import { needsApproval } from "../permissions.ts";
import { JobManager } from "./jobs.ts";
import { canRead, policyFor } from "./policy.ts";
import { bwrapArgs, openSandbox, sandboxVerdict, seatbeltProfile } from "./sandbox.ts";

const sandbox = openSandbox();
// Temporary folders are writable under every policy, so "outside" has to be somewhere else: next to this package.
const outside = join(dirname(fileURLToPath(import.meta.url)), "../..", `.sandbox-test-${process.pid}`);
const scratch = realpathSync(mkdtempSync(join(tmpdir(), "argonium-sandbox-")));
const home = join(scratch, "gateway-home");
const userHome = join(scratch, "user");
const project = join(scratch, "project");
for (const dir of [outside, home, join(userHome, ".ssh"), join(project, ".git", "hooks")])
	mkdirSync(dir, { recursive: true });
writeFileSync(join(home, "auth.json"), "gateway-secret");
writeFileSync(join(userHome, ".ssh", "id_ed25519"), "ssh-secret");
const jobs = new JobManager(home, sandbox);
afterAll(() => {
	jobs.dispose();
	rmSync(outside, { recursive: true, force: true });
	rmSync(scratch, { recursive: true, force: true });
});

const policy = (mode: "read-only" | "workspace-write" | "full-access") =>
	policyFor({ mode, cwd: project, home, userHome });
const run = async (command: string, mode: Parameters<typeof policy>[0] = "workspace-write") => {
	const job = jobs.start({ sessionId: "s", command, cwd: project, policy: policy(mode) });
	await jobs.wait(job.id, 10_000);
	const now = jobs.get(job.id)!;
	return { code: now.end?.kind === "exited" ? now.end.exitCode : -1, output: jobs.read(job.id)?.text ?? "", now };
};

test.skipIf(!sandbox.support.readOnlyShell || process.platform === "win32")(
	"read-only Bash cannot open a loopback connection",
	async () => {
		const server = createServer((socket) => socket.end());
		await new Promise<void>((resolve, reject) => server.on("error", reject).listen(0, "127.0.0.1", resolve));
		try {
			const address = server.address();
			if (!address || typeof address === "string") throw new Error("Missing loopback address");
			const connect = `node -e 'require("node:net").connect(${address.port},"127.0.0.1").on("error",()=>process.exit(42))'`;
			expect((await run(connect, "workspace-write")).code).toBe(0);
			expect((await run(connect, "read-only")).code).toBe(42);
		} finally {
			server.close();
		}
	},
);

describe.skipIf(!sandbox.enforces || process.platform === "win32")("commands are held to the policy", () => {
	test("the project, temporary folders and nothing else can be changed", async () => {
		expect(
			(
				await run(
					`echo a > inside.txt && echo b > ${tmpdir()}/argonium-sandbox-probe && rm ${tmpdir()}/argonium-sandbox-probe`,
				)
			).code,
		).toBe(0);
		expect(readFileSync(join(project, "inside.txt"), "utf8")).toBe("a\n");
		const denied = await run(`echo x > ${join(outside, "escaped.txt")}`);
		expect(denied.code).not.toBe(0);
		expect(denied.now.sandboxed).toBe(true);
		expect(existsSync(join(outside, "escaped.txt"))).toBe(false);
		expect(sandboxVerdict(denied.output, denied.code)).toBe("denied");
	});

	test("what a command starts is held to it too, also in the background", async () => {
		const result = await run(
			`(bash -c 'echo x > ${join(outside, "child.txt")}' &) ; sleep 0.3; node -e 'require("fs").writeFileSync(${JSON.stringify(join(outside, "node.txt"))}, "x")'`,
		);
		expect(result.code).not.toBe(0);
		expect(existsSync(join(outside, "child.txt"))).toBe(false);
		expect(existsSync(join(outside, "node.txt"))).toBe(false);
	});

	test("keys and the gateway's own data cannot be read", async () => {
		expect((await run(`cat ${join(home, "auth.json")}`)).output).not.toContain("gateway-secret");
		expect((await run(`cat ${join(userHome, ".ssh", "id_ed25519")}`)).output).not.toContain("ssh-secret");
		expect((await run(`cat ${join(userHome, ".ssh", "id_ed25519")}`, "full-access")).output).toContain("ssh-secret");
	});

	test("git hooks cannot be planted from inside the project", async () => {
		expect((await run("echo evil > .git/hooks/pre-commit")).code).not.toBe(0);
		expect(existsSync(join(project, ".git", "hooks", "pre-commit"))).toBe(false);
		expect((await run("echo ok > .git/description")).code).toBe(0);
	});

	test.skipIf(!sandbox.support.readOnlyShell)("read-only changes nothing; full access is not confined", async () => {
		expect((await run("echo x > readonly.txt", "read-only")).code).not.toBe(0);
		expect(existsSync(join(project, "readonly.txt"))).toBe(false);
		expect((await run("cat inside.txt", "read-only")).output).toBe("a\n");
		const free = await run(`echo x > ${join(outside, "free.txt")}`, "full-access");
		expect(free.code).toBe(0);
		expect(free.now.sandboxed).toBe(false);
	});

	test("PTY input cannot bypass the command sandbox", async () => {
		const job = jobs.start({
			sessionId: "s",
			command: `read line; echo "$line" > allowed; echo "$line" > ${join(outside, "pty-escaped")}`,
			tty: true,
			cwd: project,
			policy: policy("workspace-write"),
		});
		jobs.markBackground(job.id);
		jobs.input(job.id, "sandboxed\n");
		await jobs.wait(job.id, 4000);
		expect(jobs.get(job.id)?.sandboxed).toBe(true);
		expect(readFileSync(join(project, "allowed"), "utf8")).toBe("sandboxed\n");
		expect(existsSync(join(outside, "pty-escaped"))).toBe(false);
	});

	test("a policy holds for the life of the process it was started under", async () => {
		const job = jobs.start({
			sessionId: "s",
			command: `sleep 0.5; echo late > ${join(outside, "late.txt")}`,
			cwd: project,
			policy: policy("workspace-write"),
		});
		// The session turning to full access meanwhile changes nothing for what already runs.
		await jobs.wait(job.id, 10_000);
		expect(existsSync(join(outside, "late.txt"))).toBe(false);
	});
});

test("a worktree can commit to the repository it shares, but not plant hooks there", () => {
	const repo = join(scratch, "repo");
	const tree = join(scratch, "tree");
	mkdirSync(join(repo, ".git", "worktrees", "tree"), { recursive: true });
	mkdirSync(tree);
	writeFileSync(join(tree, ".git"), `gitdir: ${join(repo, ".git", "worktrees", "tree")}\n`);
	writeFileSync(join(repo, ".git", "worktrees", "tree", "commondir"), "../..\n");
	const worktree = policyFor({ mode: "workspace-write", cwd: tree, home, userHome });
	expect(worktree.writableRoots).toContain(join(repo, ".git"));
	expect(worktree.writeDeny).toEqual([join(repo, ".git", "hooks")]);
	// No repository yet: `git init` must be able to make one.
	expect(policyFor({ mode: "workspace-write", cwd: tree.replace("tree", "user"), home, userHome }).writeDeny).toEqual(
		[],
	);
});

test("the file tools are held to the same read policy", () => {
	expect(canRead(policy("workspace-write"), join(home, "auth.json"))).toBe(false);
	expect(canRead(policy("read-only"), join(userHome, ".ssh", "id_ed25519"))).toBe(false);
	expect(canRead(policy("workspace-write"), "src/index.ts")).toBe(true);
	expect(canRead(policy("full-access"), join(home, "auth.json"))).toBe(true);
	// A project inside a protected folder is still its session's to read.
	const nested = policyFor({ mode: "workspace-write", cwd: join(home, "plans"), home, userHome });
	expect(canRead(nested, join(home, "plans", "a.md"))).toBe(true);
});

test("profiles are built from the policy alone", () => {
	const profile = seatbeltProfile(policy("workspace-write"));
	expect(profile).toContain(`(allow file-write* (subpath "${project}"))`);
	expect(profile.indexOf(`(deny file-write* (subpath "${join(project, ".git", "hooks")}"))`)).toBeGreaterThan(
		profile.indexOf(`(allow file-write* (subpath "${project}"))`),
	);
	expect(seatbeltProfile(policy("read-only"))).not.toContain("(allow file-write* (subpath");
	const args = bwrapArgs(policy("workspace-write")).join(" ");
	expect(args).toContain(`--bind ${project} ${project}`);
	expect(args).toContain(`--ro-bind ${join(project, ".git", "hooks")}`);
	expect(args).toContain(`--tmpfs ${home} --remount-ro ${home}`);
});

test("a sandboxed command runs without asking; leaving the sandbox asks unless a rule covers it", () => {
	const bash = (args: object) => ({ name: "bash", arguments: args });
	expect(needsApproval(bash({ command: "npm test" }), "workspace-write", project, [])).toBe(true);
	expect(needsApproval(bash({ command: "npm test" }), "workspace-write", project, [], true)).toBe(false);
	expect(needsApproval(bash({ command: "rm -rf build" }), "read-only", project, [], true)).toBe(false);
	expect(needsApproval(bash({ command: "git push", unsandboxed: true }), "workspace-write", project, [], true)).toBe(
		true,
	);
	// Outside the sandbox a reading command reaches what the sandbox hides.
	expect(
		needsApproval(bash({ command: "cat ~/.ssh/id_rsa", unsandboxed: true }), "workspace-write", project, [], true),
	).toBe(true);
	const rules = [{ tool: "bash", command: "git push" }];
	expect(
		needsApproval(
			bash({ command: "git push origin main", unsandboxed: true }),
			"workspace-write",
			project,
			rules,
			true,
		),
	).toBe(false);
	expect(needsApproval(bash({ command: "git push", unsandboxed: true }), "full-access", project, [], true)).toBe(false);
});

test("a failure is put down to the sandbox only when its output says so", () => {
	expect(sandboxVerdict("touch: /x: Operation not permitted", 1)).toBe("denied");
	expect(sandboxVerdict("sandbox-exec: sandbox_apply: Operation not permitted", 71)).toBe("runner");
	expect(sandboxVerdict("2 tests failed", 1)).toBeUndefined();
	expect(sandboxVerdict("Operation not permitted", 0)).toBeUndefined();
});
