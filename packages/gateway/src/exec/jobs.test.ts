import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
import { JobManager } from "./jobs.ts";
import { policyFor } from "./policy.ts";
import { clip, describeEnd, endNotice } from "./tools.ts";

const managers: JobManager[] = [];
const open = () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-jobs-"));
	const jobs = new JobManager(home);
	managers.push(jobs);
	const start = (command: string, sessionId = "s1") =>
		jobs.start({ sessionId, command, cwd: home, policy: policyFor({ mode: "workspace-write", cwd: home, home }) });
	return { home, jobs, start };
};
afterEach(() => {
	for (const jobs of managers.splice(0)) jobs.dispose();
});
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

test("a command runs to its end and its output is read once", async () => {
	const { jobs, start } = open();
	const job = start("echo one; echo two >&2; exit 3");
	await jobs.wait(job.id, 5000);
	expect(jobs.get(job.id)?.end).toEqual({ kind: "exited", exitCode: 3 });
	expect(jobs.read(job.id)?.text).toMatch(/one/);
	expect(jobs.read(job.id)?.text).toBe("");
	expect(describeEnd(jobs.get(job.id)!.end!)).toBe("[exit code: 3]");
});

test("a wait that runs out ends nothing: the job goes on and can be read later", async () => {
	const { jobs, start } = open();
	const job = start("echo first; sleep 0.6; echo second");
	await jobs.wait(job.id, 150);
	expect(jobs.get(job.id)?.end).toBeUndefined();
	expect(jobs.read(job.id)?.text).toBe("first\n");
	await jobs.wait(job.id, 5000);
	expect(jobs.read(job.id)?.text).toBe("second\n");
	expect(jobs.get(job.id)?.end).toEqual({ kind: "exited", exitCode: 0 });
});

test("an aborted wait returns at once and leaves the job running", async () => {
	const { jobs, start } = open();
	const job = start("sleep 5");
	const controller = new AbortController();
	setTimeout(() => controller.abort(), 50);
	const before = Date.now();
	await jobs.wait(job.id, 5000, controller.signal);
	expect(Date.now() - before).toBeLessThan(2000);
	expect(jobs.get(job.id)?.end).toBeUndefined();
});

test("killing a job stops what it started, and says who stopped it", async () => {
	const { home, jobs, start } = open();
	const job = start(`sleep 30 & echo $! > ${join(home, "child.pid")}; wait`);
	await jobs.wait(job.id, 300);
	const child = Number(readFileSync(join(home, "child.pid"), "utf8"));
	expect(alive(child)).toBe(true);
	expect(jobs.kill(job.id, "model")).toBe(true);
	await jobs.wait(job.id, 5000);
	expect(jobs.get(job.id)?.end).toEqual({ kind: "killed", by: "model" });
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(alive(child)).toBe(false);
	expect(jobs.kill(job.id, "model")).toBe(false);
});

test("a session's jobs go with it; other sessions' stay", async () => {
	const { jobs, start } = open();
	const mine = start("sleep 30", "a");
	const theirs = start("sleep 30", "b");
	jobs.killSession("a");
	await jobs.wait(mine.id, 5000);
	expect(jobs.get(mine.id)?.end).toEqual({ kind: "killed", by: "session" });
	expect(jobs.get(theirs.id)?.end).toBeUndefined();
});

test("only a requested notification consumes short output, and only once", async () => {
	const { jobs, start } = open();
	const ended: string[] = [];
	jobs.onEnd((job) => {
		jobs.notify(job.id, 2048, async (read) => {
			ended.push(endNotice(job, read));
			return true;
		});
	});
	const quick = start("echo quick");
	const yielded = start("echo yielded");
	jobs.markBackground(yielded.id, "collect");
	const slow = start("sleep 0.3; echo built");
	jobs.markBackground(slow.id, "notify");
	await jobs.wait(quick.id, 5000);
	await jobs.wait(yielded.id, 5000);
	await jobs.wait(slow.id, 5000);
	expect(ended).toHaveLength(1);
	expect(ended[0]).toMatch(
		/^\[background job \w+ ended after \d+s\] \[exit code: 0\]\n\$ sleep 0\.3; echo built\nbuilt$/,
	);
	expect((await jobs.collect(slow.id, async () => false))?.text).toBe("");
	expect(jobs.read(yielded.id)?.text).toBe("yielded\n");
});

test("a large result remains collectable even after the notification has been delivered", async () => {
	const { jobs, start } = open();
	const job = start("echo more-than-eight; exit 2");
	jobs.markBackground(job.id, "notify");
	await jobs.wait(job.id, 5000);
	let notice = "";
	jobs.notify(job.id, 8, async (read) => {
		notice = endNotice(jobs.get(job.id)!, read);
		return true;
	});
	expect(notice).toContain("[exit code: 2]");
	expect(notice).toContain("job_output");
	expect(jobs.get(job.id)?.uncollected).toBe(true);
	expect((await jobs.collect(job.id, async () => false))?.text).toBe("more-than-eight\n");
	expect(jobs.get(job.id)?.uncollected).toBe(false);
	expect(jobs.read(job.id)?.text).toBe("");
});

test("when delivery fails, simultaneous readers can still collect the reserved output once", async () => {
	const { jobs, start } = open();
	const job = start("echo recovered");
	jobs.markBackground(job.id, "notify");
	await jobs.wait(job.id, 5000);
	jobs.notify(job.id, 2048, async () => false);
	await expect.poll(() => jobs.get(job.id)?.notified).toBeUndefined();
	const collect = () => jobs.collect(job.id, async () => false);
	const results = await Promise.all([collect(), collect()]);
	expect(results.map((read) => read?.text).sort()).toEqual(["", "recovered\n"]);
	expect(jobs.get(job.id)?.uncollected).toBe(false);
});

test("notified is set on delivery, cleared on reclaim, and endNotice trims trailing newlines", async () => {
	const { jobs, start } = open();
	const job = start("echo ok\n");
	jobs.markBackground(job.id, "notify");
	await jobs.wait(job.id, 5000);
	expect(endNotice(jobs.get(job.id)!, undefined)).toContain("\n$ echo ok\n");
	jobs.notify(job.id, 2048, async () => true);
	expect(jobs.get(job.id)?.notified).toBe(true);
	await jobs.collect(job.id, async () => true);
	expect(jobs.get(job.id)?.notified).toBeUndefined();
});

test("uncollected silent exits survive short calls within the same bounded history", async () => {
	const { jobs, start } = open();
	const silent = start("exit 4");
	jobs.markBackground(silent.id, "collect");
	await jobs.wait(silent.id, 5000);
	expect(jobs.observe(silent.id, "s1")?.ended).toBe(true);
	for (let i = 0; i < 33; i++) await jobs.wait(start("exit 0").id, 5000);
	expect(jobs.list("s1")).toHaveLength(32);
	expect(jobs.get(silent.id)).toMatchObject({ uncollected: true, end: { exitCode: 4 } });
	expect(jobs.read(silent.id)?.text).toBe("");
	expect(jobs.get(silent.id)?.uncollected).toBe(false);
	await jobs.wait(start("exit 0").id, 5000);
	expect(jobs.get(silent.id)).toBeUndefined();
});

test("a gateway that died leaves no process behind", async () => {
	const { home, start, jobs } = open();
	const job = start("sleep 30");
	const { pid } = (JSON.parse(readFileSync(join(home, "jobs", "running.json"), "utf8")) as { pid: number }[])[0]!;
	expect(alive(pid)).toBe(true);
	// The next gateway on the same home finds the record and ends the process group.
	const lost = await new JobManager(home).reconcile();
	expect(lost).toMatchObject([{ id: job.id, sessionId: "s1", command: "sleep 30" }]);
	await jobs.wait(job.id, 5000);
	await new Promise((resolve) => setTimeout(resolve, 100));
	expect(alive(pid)).toBe(false);
	expect(existsSync(join(home, "jobs", "running.json"))).toBe(false);
});

test("a command that cannot start is an ended job, not a throw", async () => {
	const { home, jobs } = open();
	const job = jobs.start({
		sessionId: "s1",
		command: "echo hi",
		cwd: join(home, "missing"),
		policy: policyFor({ mode: "workspace-write", cwd: home, home }),
	});
	await jobs.wait(job.id, 5000);
	expect(jobs.get(job.id)?.end?.kind).toBe("failed");
});

test("output past the memory window is in the log, and a result is cut to its end", async () => {
	const { jobs, start } = open();
	const job = start("head -c 400000 /dev/zero | tr '\\0' 'x'; echo; echo END");
	await jobs.wait(job.id, 10000);
	const read = jobs.read(job.id)!;
	expect(read.skippedBytes).toBeGreaterThan(100000);
	expect(readFileSync(jobs.get(job.id)!.logPath).length).toBe(jobs.get(job.id)!.bytes);
	const clipped = clip(read.text, read.skippedBytes, "/log");
	expect(clipped.startsWith("[earlier output left out; all of it is in /log]")).toBe(true);
	expect(clipped.endsWith("END\n")).toBe(true);
	expect(Buffer.byteLength(clipped)).toBeLessThan(40000);
});

test("too many running jobs in one session are refused", () => {
	const { start } = open();
	for (let i = 0; i < 16; i++) start("sleep 30");
	expect(() => start("sleep 30")).toThrow(/already running/);
	expect(() => start("sleep 30", "other")).not.toThrow();
});

test.each(["different-process", undefined])("recovery never kills an unverified PID (%s)", async (identity) => {
	const { home, start, jobs } = open();
	const job = start("sleep 30");
	const file = join(home, "jobs", "running.json");
	const [stored] = JSON.parse(readFileSync(file, "utf8"));
	writeFileSync(file, JSON.stringify([{ ...stored, identity }]));
	await new JobManager(home).reconcile();
	expect(alive(stored.pid)).toBe(true);
	jobs.kill(job.id, "user");
	await jobs.wait(job.id, 5000);
});

test("a user can detach the same process without releasing other waits or consuming its output", async () => {
	const { jobs, start } = open();
	const { id } = start("printf first; sleep 0.3; printf second");
	const wait = jobs.wait(id, 5000, undefined, "foreground");
	const end = jobs.wait(id, 5000, undefined, "output");
	expect(jobs.requestBackground(id)).toBe(true);
	expect(jobs.requestBackground(id)).toBe(false);
	await wait;
	jobs.markBackground(id, "notify");
	expect(jobs.get(id)?.background).toBe(true);
	expect(jobs.get(id)?.end).toBeUndefined();
	expect(jobs.hasOutputWaiter(id)).toBe(true);
	await end;
	expect(jobs.requestBackground(id)).toBe(false);
	expect(jobs.observe(id, "other")).toBeUndefined();
	const frame = jobs.observe(id, "s1", 0)!;
	expect(Buffer.from(frame.data, "base64").toString()).toBe("firstsecond");
	expect(jobs.observe(id, "s1", frame.next)?.data).toBe("");
	expect(jobs.read(id)?.text).toBe("firstsecond");
	expect(jobs.read(id)?.text).toBe("");
	expect(() => jobs.input(id, "test")).toThrow();
});

test("aborting an output wait preserves completion delivery", async () => {
	const { jobs, start } = open();
	const { id } = start("sleep 30");
	const c = new AbortController();
	const pending = jobs.wait(id, 5000, c.signal, "output");
	c.abort();
	await pending;
	expect(jobs.hasOutputWaiter(id)).toBe(false);
	expect(() => jobs.input(id, "test")).toThrow();
	jobs.kill(id, "user");
	await jobs.wait(id, 2000);
});

test("real PTY accepts input, preserves terminal output for viewers and strips escapes for the model", async () => {
	const { jobs, home } = open();
	const { id } = jobs.start({
		sessionId: "s",
		tty: true,
		cwd: home,
		policy: policyFor({ mode: "workspace-write", home, cwd: home }),
		command: `test -t 0 && test -t 1 || exit 12; read line; printf '\\033[32manswer=%s\\033[0m\\n' "$line"`,
	});
	expect(() => jobs.input(id, "no")).toThrow();
	jobs.markBackground(id, "notify");
	jobs.input(id, "你好\n");
	await jobs.wait(id, 3000);
	expect(jobs.get(id)?.end).toEqual({ kind: "exited", exitCode: 0 });
	const frame = jobs.observe(id, "s")!;
	expect(Buffer.from(frame.data, "base64").toString()).toContain("\x1b[32manswer=你好");
	expect(jobs.read(id)?.text).toContain("answer=你好\n");
	expect(() => jobs.input(id, "no")).toThrow();
});

test("a PTY can be stopped while blocked on input", async () => {
	const { jobs, home } = open();
	const { id } = jobs.start({
		sessionId: "s",
		tty: true,
		cwd: home,
		policy: policyFor({ mode: "workspace-write", home, cwd: home }),
		command: "read line",
	});
	jobs.markBackground(id, "notify");
	expect(jobs.kill(id, "user")).toBe(true);
	await jobs.wait(id, 3000);
	expect(jobs.get(id)?.end).toEqual({ kind: "killed", by: "user" });
});

test.skipIf(process.platform === "win32")("a UTF-8 character survives a foreground to background handoff", async () => {
	const { jobs, start, home } = open();
	const job = start(String.raw`printf 'a\344'; while [ ! -f resume ]; do sleep .02; done; printf '\275\240b'`);
	let output = "";
	const detach = jobs.follow(job.id, (text) => {
		output += text;
	});
	try {
		await expect.poll(() => jobs.get(job.id)?.bytes).toBe(2);
		detach();
		jobs.markBackground(job.id, "collect");
		writeFileSync(join(home, "resume"), "");
		await jobs.wait(job.id, 5000);
		expect(output + jobs.read(job.id)?.text).toBe("a你b");
		expect(jobs.read(job.id)?.text).toBe("");
		expect(readFileSync(job.logPath, "utf8")).toBe("a你b");
	} finally {
		detach();
		jobs.kill(job.id, "user");
	}
});

test("ConPTY titles split across chunks stay in the raw log only", async () => {
	const { jobs, home } = open();
	const { id } = jobs.start({
		sessionId: "s",
		tty: true,
		cwd: home,
		policy: policyFor({ mode: "workspace-write", home, cwd: home }),
		command: "printf '\\033]0;Windows '; sleep 0.1; printf 'PowerShell\\007pty-42\\033]2;another title\\033\\\\\\n'",
	});
	let output = "";
	const stop = jobs.follow(id, (text) => {
		output += text;
	});
	await jobs.wait(id, 3000);
	stop();
	expect(output).toBe("pty-42\n");
	expect(Buffer.from(jobs.observe(id, "s")!.data, "base64").toString()).toContain("Windows PowerShell");
});
