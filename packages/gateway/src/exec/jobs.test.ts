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

test("only a background job's end is told, with its output", async () => {
	const { jobs, start } = open();
	const ended: string[] = [];
	jobs.onEnd((job) => {
		if (job.background) ended.push(endNotice(job, jobs.read(job.id)));
	});
	const quick = start("echo quick");
	const slow = start("sleep 0.3; echo built");
	jobs.markBackground(slow.id);
	await jobs.wait(quick.id, 5000);
	await jobs.wait(slow.id, 5000);
	expect(ended).toHaveLength(1);
	expect(ended[0]).toMatch(
		/^\[background job \w+ ended after \d+s\] \[exit code: 0\]\n\$ sleep 0\.3; echo built\nbuilt$/,
	);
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
