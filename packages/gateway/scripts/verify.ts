/**
 * End-to-end check of the gateway over the real protocol, with the scripted faux model:
 * multi-client sync, idempotent prompts, approvals (first answer wins), replay by `sinceSeq`,
 * and three `kill -9` cases: parked on an approval, mid tool run, mid model stream.
 *
 *   bun run verify
 */
import { type ChildProcess, execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	applySessionEvent,
	type EnvironmentInfo,
	type SessionEventEnvelope,
	type SessionSnapshot,
	type SessionState,
	WebSocketAgentClient,
} from "@argonium/shared";
import WebSocket from "ws";
import { canonical } from "../src/diff.ts";
import { outsideWorkspace, shellPath } from "./sandbox-fixture.ts";

const here = dirname(fileURLToPath(import.meta.url));
const home = mkdtempSync(join(tmpdir(), "argonium-verify-"));
const approvalDir = mkdtempSync(join(tmpdir(), "argonium-verify-approval-"));
let port = Number(process.env.ARGONIUM_VERIFY_PORT ?? 0);
const TOKEN = randomUUID();

let gateway: ChildProcess | undefined;
async function startGateway(extraEnv: Record<string, string> = {}) {
	const bundle = process.env.ARGONIUM_VERIFY_BUNDLE;
	const executable = process.env.ARGONIUM_VERIFY_EXECUTABLE;
	const args = bundle ? [bundle, "serve"] : [join(here, "../src/main.ts")];
	const params = executable ? ["serve"] : ["--no-install", "--no-env-file", ...args];
	const child = spawn(executable ?? process.execPath, params, {
		cwd: join(here, ".."),
		env: {
			// Keep real providers, relay settings and user-level gateway configuration out of the test.
			PATH: process.env.PATH,
			HOME: process.env.HOME,
			TMPDIR: process.env.TMPDIR,
			TEMP: process.env.TEMP,
			TMP: process.env.TMP,
			SystemRoot: process.env.SystemRoot,
			USERPROFILE: process.env.USERPROFILE,
			COMSPEC: process.env.COMSPEC,
			ARGONIUM_HOME: home,
			ARGONIUM_EXECUTION: process.env.ARGONIUM_EXECUTION,
			ARGONIUM_WORKERS: process.env.ARGONIUM_WORKERS,
			ARGONIUM_PORT: String(port),
			ARGONIUM_HOST: "127.0.0.1",
			ARGONIUM_TOKEN: TOKEN,
			ARGONIUM_CWD: home,
			// The checks below are about asking; the sandbox has its own at the end.
			ARGONIUM_SANDBOX: "off",
			ARGONIUM_EXTERNAL_AGENTS: "off",
			...extraEnv,
		},
		stdio: ["ignore", "ignore", "pipe", "ipc"],
	});
	gateway = child;
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error("gateway did not start")), 30_000);
		child.once("error", (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once("exit", (code, signal) => {
			clearTimeout(timer);
			reject(new Error(`Gateway exited before ready (${signal ?? code}). Run with VERBOSE=1 for details.`));
		});
		child.stderr!.on("data", (chunk) => {
			if (process.env.VERBOSE) process.stderr.write(chunk);
		});
		child.on("message", (message: { type?: string; port?: number }) => {
			if (message.type !== "gateway-ready" || !message.port) return;
			clearTimeout(timer);
			// Clients reconnect to the same address across the forced restarts.
			port = message.port;
			resolve();
		});
	});
}
async function killGateway(signal: NodeJS.Signals = "SIGKILL") {
	const child = gateway!;
	if (child.exitCode !== null || child.signalCode !== null) return;
	const exited = new Promise((resolve) => child.once("exit", resolve));
	child.kill(signal);
	await exited;
}

/** A protocol client that mirrors one session the way the web client does: snapshot, then the shared reducer. */
class Mirror {
	client: WebSocketAgentClient;
	state!: SessionState;
	seq = 0;
	resets = 0;
	events = 0;
	private waiters: (() => void)[] = [];
	constructor(
		readonly name: string,
		token: string = TOKEN,
	) {
		this.client = new WebSocketAgentClient({
			url: `ws://127.0.0.1:${port}`,
			token,
			clientName: name,
			requestTimeoutMs: 8000,
			WebSocketImpl: WebSocket as unknown as typeof globalThis.WebSocket,
		});
		this.client.onSessionEvent((envelope) => this.onEvent(envelope));
	}
	private onEvent(envelope: SessionEventEnvelope) {
		if (!this.state || envelope.sessionId !== this.state.sessionId || envelope.seq <= this.seq) return;
		if (envelope.seq !== this.seq + 1) throw new Error(`${this.name}: gap in seq (${this.seq} -> ${envelope.seq})`);
		this.seq = envelope.seq;
		this.events += 1;
		if (envelope.event.type === "reset") this.resets += 1;
		this.state = applySessionEvent(this.state, envelope.event);
		for (const waiter of this.waiters.splice(0)) waiter();
	}
	adopt(snapshot: SessionSnapshot) {
		this.state = snapshot.state;
		this.seq = snapshot.seq;
	}
	async create(cwd: string) {
		this.adopt(await this.client.request("sessions.create", { cwd }));
	}
	async open(sessionPath: string) {
		this.adopt(await this.client.request("sessions.open", { sessionPath }));
	}
	prompt(text: string, clientMessageId: string) {
		return this.client.request("sessions.prompt", { sessionId: this.state.sessionId, clientMessageId, text });
	}
	respond(decision: "allow" | "deny", interaction = this.state.pendingInteractions[0]!) {
		return this.client.request("interactions.respond", {
			sessionId: this.state.sessionId,
			interactionId: interaction.id,
			response: { decision },
		});
	}
	async until(what: string, predicate: () => boolean, timeoutMs = 30_000) {
		const deadline = Date.now() + timeoutMs;
		while (!predicate()) {
			const left = deadline - Date.now();
			if (left <= 0) {
				const last = this.state.items.at(-1);
				throw new Error(
					`${this.name}: timed out waiting for ${what} (${this.state.status}, ${this.state.pendingInteractions.length} pending, ${this.count("assistant")} answers, last ${last?.kind}: ${JSON.stringify(last).slice(0, 300)})`,
				);
			}
			await new Promise<void>((resolve) => {
				const timer = setTimeout(resolve, Math.min(left, 250));
				this.waiters.push(() => {
					clearTimeout(timer);
					resolve();
				});
			});
		}
	}
	idle() {
		return this.state.status === "idle" && this.state.queue.followUp.length === 0;
	}
	count(kind: string) {
		return this.state.items.filter((item) => item.kind === kind).length;
	}
	lastAnswer() {
		const last = this.state.items.at(-1);
		return last?.kind === "assistant"
			? last.blocks.map((block) => (block.type === "text" ? block.text : "")).join("")
			: "";
	}
	tool(index: number) {
		return Object.values(this.state.tools)[index];
	}
}

const results: [string, boolean][] = [];
function check(name: string, ok: boolean, detail = "") {
	results.push([name, ok]);
	console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  — ${detail}` : ""}`);
}
const short = (text: string) => text.slice(0, 60).replace(/\n/g, " ");

/** No account, network or real agent: a local ACP fixture behind the same approval and RPC paths. */
async function verifyExternal() {
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	const program = join(bin, "codex-acp");
	writeFileSync(
		program,
		`#!/usr/bin/env bun
const fs=require("node:fs");
const send=message=>console.log(JSON.stringify({jsonrpc:"2.0",...message}));
const sessionId="child-123";
let loaded=false, pending, repeat=false;
function ask(id){
	send({id,method:"session/request_permission",params:{sessionId,toolCall:{toolCallId:String(id),title:"Write"},
		options:[{kind:"reject_once",name:"Deny",optionId:"deny"},{kind:"allow_once",name:"Allow",optionId:"yes"}]}});
}
function report(id,text){
	send({method:"session/update",params:{sessionId,update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
	send({id,result:{stopReason:"end_turn"}});
}
require("node:readline").createInterface({input:process.stdin}).on("line",line=>{
	const {id,method,params,result}=JSON.parse(line);
	if(method==="initialize")send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
	if(method==="session/new")send({id,result:{sessionId}});
	if(method==="session/load"){loaded=params.sessionId===sessionId;send({id,result:{}});}
	if(method==="session/prompt"){
		const prompt=params.prompt[0].text;
		if(prompt==="wait"){
			fs.writeFileSync("external.pid",String(process.pid));
			setTimeout(()=>process.exit(1),15000);
		}else if(prompt==="ask" || prompt==="ask twice"){
			pending=id;
			repeat=prompt==="ask twice";
			ask(101);
		}else{
			fs.appendFileSync("external.log",prompt+"\\n");
			report(id,(loaded?"continued ":"new ")+prompt);
		}
	}
	if(id===101 && result){
		if(repeat && result.outcome.optionId==="yes")ask(102);
		else report(pending,result.outcome.optionId || "cancelled");
	}
	if(id===102 && result)report(pending,"twice:"+result.outcome.optionId);
});
`,
		{ mode: 0o755 },
	);
	const env = { PATH: bin + delimiter + process.env.PATH, ARGONIUM_EXTERNAL_AGENTS: "on", ARGONIUM_FAUX_TPS: "300" };
	await startGateway(env);
	const client = new Mirror("external");
	await client.create(home);
	const sessionId = client.state.sessionId;
	const mention = (target: string, text: string) =>
		client.client.request("subagents.mention", {
			sessionId,
			target,
			clientMessageId: randomUUID(),
			text: `@${target} ${text}`,
		});
	const last = () => client.state.subagents?.at(-1);
	const log = join(home, "external.log");
	const approve = async () => {
		await client.until("external approval", () => client.state.pendingInteractions.length === 1);
		const item = client.state.pendingInteractions[0]!;
		if (
			item.kind !== "tool_approval" ||
			!item.onceOnly ||
			!item.unsandboxed ||
			(item.args as { program?: string }).program !== program
		)
			throw new Error("Unexpected external program or permissions");
		await client.respond("allow");
	};
	await client.prompt(
		'!!Agent {"prompt":"task only","subagent_type":"codex","run_in_background":false}',
		"external-tool",
	);
	await client.until("external waiting", () => !!last()?.waitingApproval);
	const before = !existsSync(log);
	await approve();
	await client.until("inline report", () => last()?.status === "completed" && client.idle());
	check(
		"外部代理：模型委派先审批，仅传任务，前台直接回报",
		before &&
			last()?.delivery === "inline" &&
			last()?.external?.report === "new task only" &&
			!last()?.sessionPath &&
			!last()?.inheritContext &&
			readFileSync(log, "utf8") === "task only\n",
		JSON.stringify(last()?.external),
	);
	await mention(last()!.handle, "follow up");
	await approve();
	await client.until("continued report", () => last()?.round === 2 && last()?.status === "completed" && client.idle());
	check(
		"外部代理：@实例续聊，复用外部会话",
		last()?.external?.report === "continued follow up" && client.state.subagents?.length === 1,
	);
	await mention("codex", "do not run");
	await client.until("deny", () => !!last()?.waitingApproval);
	await client.respond("deny");
	await client.until("declined", () => last()?.status === "failed" && client.idle());
	check("外部代理：拒绝后不启动进程", !readFileSync(log, "utf8").includes("do not run"));
	await mention("codex", "ask twice");
	await client.until("pending inherited launch", () => !!last()?.waitingApproval);
	await client.client.request("settings.update", { defaultPermissionMode: "full-access" });
	await client.until("automatic launch and ACP approvals", () => last()?.status === "completed" && client.idle());
	check(
		"外部代理：继承完全权限后自动放行待启动任务和连续 ACP 请求",
		last()?.external?.report === "twice:yes" && !client.state.pendingInteractions.length,
	);
	await client.client.request("settings.update", { defaultPermissionMode: "workspace-write" });
	await mention("codex", "pending");
	await client.until("pending launch", () => !!last()?.waitingApproval);
	await client.client.request("sessions.setPermissionMode", { sessionId, mode: "read-only" });
	await client.until("cleared launch", () => last()?.status === "failed" && !client.state.pendingInteractions.length);
	check("外部代理：只读模式拒绝未批准的启动", !readFileSync(log, "utf8").includes("pending"));
	const refused = await mention("codex", "read only").then(
		() => false,
		() => true,
	);
	await client.client.request("sessions.setPermissionMode", { sessionId, mode: "workspace-write" });
	await mention("codex", "ask");
	await approve();
	const waitingForTool = () =>
		client.state.pendingInteractions.some(
			(item) => item.kind === "tool_approval" && !!(item.args as { tool?: unknown }).tool,
		);
	await client.until("ACP tool approval", waitingForTool);
	await client.client.request("sessions.setPermissionMode", { sessionId, mode: "full-access" });
	await client.until("released ACP approval", () => last()?.status === "completed" && client.idle());
	check("外部代理：切到完全权限自动放行待审批的 ACP 请求", last()?.external?.report === "yes");
	await mention(last()!.handle, "ask twice");
	await client.until("automatic resume", () => last()?.round === 2 && last()?.status === "completed" && client.idle());
	check(
		"外部代理：完全权限下续聊和连续 ACP 请求无需审批",
		last()?.external?.report === "twice:yes" && !client.state.pendingInteractions.length,
	);
	await client.client.request("sessions.setPermissionMode", { sessionId, mode: "workspace-write" });
	await mention("codex", "ask");
	await approve();
	await client.until("ACP approval after downgrade", waitingForTool);
	await client.client.request("sessions.setPlanMode", { sessionId, active: true });
	await client.until(
		"ACP tool rejected",
		() => last()?.status === "completed" && !client.state.pendingInteractions.length,
	);
	check("外部代理：规划模式清理在途审批，单次拒绝仍能回报", last()?.external?.report === "deny");
	await client.client.request("sessions.setPermissionMode", { sessionId, mode: "full-access" });
	const blocked = await mention("codex", "plan").then(
		() => false,
		() => true,
	);
	await client.client.request("sessions.setPermissionMode", { sessionId, mode: "workspace-write" });
	await client.client.request("sessions.setPlanMode", { sessionId, active: false });
	check("外部代理：只读和计划模式阻止外部调用", refused && blocked);
	await mention("codex", "stop before approval");
	await client.until("stop waiting", () => !!last()?.waitingApproval);
	await client.client.request("subagents.stop", { sessionId, target: last()!.id });
	await client.until("stopped", () => last()?.status === "stopped" && !client.state.pendingInteractions.length);
	check("外部代理：停止清除审批，不启动进程", !readFileSync(log, "utf8").includes("stop before approval"));
	await mention("codex", "wait");
	await approve();
	const pidFile = join(home, "external.pid");
	await client.until("live ACP", () => existsSync(pidFile) && !client.state.pendingInteractions.length);
	const pid = Number(readFileSync(pidFile, "utf8"));
	if (!Number.isSafeInteger(pid) || pid <= 1) throw new Error("Invalid fixture pid");
	const alive = () => {
		try {
			process.kill(pid, 0);
			return true;
		} catch {
			return false;
		}
	};
	const started = alive();
	await Promise.all([mention("codex", "one"), mention("codex", "two")]);
	await client.until("two pending", () => client.state.pendingInteractions.length === 2);
	check("外部代理：并发任务各有记录", client.state.subagents?.filter((item) => item.waitingApproval).length === 2);
	const path = client.state.sessionPath!;
	client.client.close();
	await killGateway();
	await startGateway(env);
	const recovered = new Mirror("external-after-restart");
	await recovered.open(path);
	await recovered.until(
		"interrupted",
		() => !recovered.state.subagents?.some((item) => item.status === "running"),
		5000,
	);
	await recovered.until("process cleanup", () => !alive(), 3000);
	check("外部代理：重启清理遗留进程", started && !alive());
	check(
		"外部代理：重启标记中断，不重放外部任务",
		recovered.state.subagents?.filter((item) => item.status === "interrupted").length === 3 &&
			!recovered.state.pendingInteractions.length &&
			readFileSync(log, "utf8") === "task only\nfollow up\n",
	);
	await recovered.client.request("subagents.mention", {
		sessionId,
		target: "codex",
		text: "@codex shutdown",
		clientMessageId: "shutdown",
	});
	await recovered.until("pending before shutdown", () => !!recovered.state.subagents?.at(-1)?.waitingApproval);
	recovered.client.close();
	await killGateway("SIGTERM");
	await startGateway(env);
	const afterClose = new Mirror("graceful");
	await afterClose.open(path);
	const interrupted = afterClose.state.subagents?.at(-1);
	const notices = () =>
		afterClose.state.items.filter(
			(item) => item.kind === "notice" && item.title.includes(`[subagent ${interrupted?.handle} `),
		);
	// Previous input can still be queued when a client opens the session.
	await afterClose.until("shutdown notice", () => afterClose.idle() && notices().length > 0);
	check("外部代理：正常关机同样中断，回报只投递一次", interrupted?.status === "interrupted" && notices().length === 1);
	afterClose.client.close();
	await killGateway();
}

async function verifyJobs() {
	await startGateway();
	const a = new Mirror("jobs");
	const b = new Mirror("observer");
	await a.create(home);
	await b.open(a.state.sessionPath!);
	const sessionId = a.state.sessionId;
	const call = (name: string, args: object) => `!!${name} ${JSON.stringify(args)}`;
	const mode = (mode: "full-access" | "workspace-write" | "read-only") =>
		a.client.request("sessions.setPermissionMode", { sessionId, mode });
	await mode("full-access");
	await a.prompt(call("bash", { command: "echo ready; read answer; echo accepted-$answer; exit 7", tty: true }), "tty");
	await b.until("foreground", () => !!b.state.jobs?.some((j) => !j.background && j.tty), 8000);
	const jobId = b.state.jobs![0]!.id;
	const moved = await b.client.request("sessions.backgroundJob", { sessionId, jobId });
	await a.until("detached", () => !!a.state.jobs?.find((j) => j.id === jobId && j.background) && a.idle(), 8000);
	const log = () => b.client.request("sessions.jobLog", { sessionId, jobId, offset: 0 });
	let frame = await log();
	for (let i = 0; i < 50 && !frame.bytes; i++) {
		await new Promise((resolve) => setTimeout(resolve, 50));
		frame = await log();
	}
	check(
		"任务：另一客户端让前台 PTY 原地转后台，并独立读取日志",
		moved.moved && !frame.ended && Buffer.from(frame.data, "base64").toString().includes("ready"),
	);
	const other = new Mirror("other");
	await other.create(home);
	const inaccessible = await other.client.request("sessions.jobLog", { sessionId: other.state.sessionId, jobId }).then(
		() => false,
		() => true,
	);
	other.client.close();
	check("任务：跨会话不可读取任务日志", inaccessible);
	const input = (chars: string) => call("job_input", { job_id: jobId, chars: `${chars}\n` });
	await mode("read-only");
	check(
		"任务：收紧权限后仍标明进程启动时的权限",
		a.state.jobs?.find((j) => j.id === jobId)?.permissionMode === "full-access",
	);
	await a.prompt(input("forbidden"), "deny-input");
	await a.until(
		"input denied",
		() =>
			a.idle() &&
			Object.values(a.state.tools).some((t) => t.name === "job_input" && t.output?.includes("writable session")),
		8000,
	);
	await mode("workspace-write");
	await a.prompt(input("yes"), "input");
	await a.until("input approval", () => a.state.pendingInteractions.length > 0, 8000);
	await a.respond("allow");
	await b.until("exit", () => b.state.jobs?.[0]?.status === "failed" && b.idle(), 8000);
	const text = Buffer.from((await log()).data, "base64").toString();
	check(
		"任务：只读拒绝输入，切回工作区后逐次审批，非零退出可回看",
		!text.includes("forbidden") && text.includes("accepted-yes") && b.state.jobs?.[0]?.exitCode === 7,
	);
	await a.until(
		"notice",
		() => a.idle() && a.state.items.some((i) => i.kind === "notice" && i.title.includes(jobId)),
		8000,
	);
	await mode("full-access");
	await a.prompt(call("bash", { command: "sleep 3; echo claimed", run_in_background: true }), "wait");
	await a.until(
		"waiting job",
		() => a.idle() && !!a.state.jobs?.some((j) => j.status === "running" && j.background),
		8000,
	);
	const waiting = a.state.jobs!.find((j) => j.status === "running")!.id;
	await a.prompt(call("job_output", { job_id: waiting, wait_seconds: 10 }), "claim");
	await a.until(
		"wait result",
		() =>
			a.idle() && Object.values(a.state.tools).some((t) => t.name === "job_output" && t.output?.includes("claimed")),
		10000,
	);
	check(
		"任务：显式等待拿到结果，不重复通知",
		!a.state.items.some((i) => i.kind === "notice" && i.title.includes(waiting)),
	);
	a.client.close();
	b.client.close();
	await killGateway();
}

async function main() {
	await startGateway();
	let a = new Mirror("A");
	const b = new Mirror("B");
	await a.create(home);
	const sessionPath = a.state.sessionPath!;
	await b.open(sessionPath);

	// 1. one answer, two clients
	await a.prompt("你好", "m1");
	await a.until("answer", () => a.count("assistant") === 1 && a.idle());
	await b.until("answer", () => b.count("assistant") === 1 && b.idle());
	check(
		"两个客户端状态一致",
		canonical(a.state) === canonical(b.state) && a.lastAnswer().includes("你好"),
		short(a.lastAnswer()),
	);
	check("流式输出走增量事件，没有整份重发", a.resets === 0 && a.events > 5, `${a.events} 个事件，${a.resets} 次 reset`);

	// 2. idempotent prompt
	await a.prompt("你好", "m1");
	await new Promise((resolve) => setTimeout(resolve, 500));
	check("相同 clientMessageId 重发不重复执行", a.count("user") === 1);

	// 3. session list
	const { sessions } = await a.client.request("sessions.list", {});
	check(
		"会话列表包含该会话",
		sessions.some((s) => s.sessionPath === sessionPath && s.firstMessage === "你好" && s.messageCount === 1),
		JSON.stringify(sessions.map((s) => s.firstMessage)),
	);

	const chatRoot = join(approvalDir, "chats");
	await a.client.request("settings.update", { argon: { folderlessRoot: chatRoot } });
	const chat = (await a.client.request("sessions.create", { folderless: true })).state;
	const blank = (await b.client.request("sessions.create", { folderless: true })).state;
	check(
		"无文件夹会话各自使用新目录，且不进入项目列表",
		a.client.hasCapability("sessions.folderless") &&
			!!chat.folderless &&
			!!blank.folderless &&
			chat.cwd !== blank.cwd &&
			dirname(chat.cwd) === realpathSync(chatRoot) &&
			!(await a.client.request("projects.list", {})).projects.some((p) => [chat.cwd, blank.cwd].includes(p.cwd)),
	);
	await b.client.request("sessions.delete", { sessionPath: blank.sessionPath! });
	check("删除空会话清理空目录", !existsSync(blank.cwd));
	const file = join(chat.cwd, "note.txt");
	writeFileSync(file, "keep");
	const clone = await b.client.request("sessions.clone", { sessionId: chat.sessionId });
	const originalChat = { sessionPath: chat.sessionPath! };
	const info = await b.client.request("sessions.folderlessInfo", originalChat);
	await a.client.request("sessions.delete", { ...originalChat, deleteFolder: true });
	check("复制的会话仍在使用时不删除文件夹", info.sharedWith === 1 && existsSync(file));
	await a.client.request("settings.update", { argon: { folderlessRoot: "" } });

	// 4. approval: both see it, first answer wins
	await a.prompt("!echo approved-run", "m2");
	await a.until("approval", () => a.state.pendingInteractions.length === 1);
	await b.until("approval", () => b.state.pendingInteractions.length === 1);
	const interaction = a.state.pendingInteractions[0]!;
	check(
		"两端都收到审批请求",
		interaction.kind === "tool_approval" && canonical(interaction) === canonical(b.state.pendingInteractions[0]),
		JSON.stringify((interaction as { args?: unknown }).args),
	);
	const first = await b.respond("allow");
	// Reuse the original ID even if the second client has already received the removal event.
	const second = await a.respond("deny", interaction).catch(() => ({ accepted: false }));
	await a.until("tool answer", () => a.tool(0)?.status === "done" && a.idle());
	check("只接受第一次审批回答", first.accepted && !second.accepted);
	check(
		"批准后工具执行并得到回答",
		a.lastAnswer().includes("approved-run") && a.state.pendingInteractions.length === 0,
		short(a.lastAnswer()),
	);

	// 5. replay by sinceSeq: B misses a run, then catches up with events only
	await b.client.request("sessions.detach", { sessionId: b.state.sessionId });
	const missedFrom = b.seq;
	await a.prompt("B 错过的一轮", "m3");
	await a.until("answer", () => a.count("user") === 3 && a.idle());
	const caught = await b.client.request("sessions.attach", { sessionId: b.state.sessionId, sinceSeq: missedFrom });
	const replayed = "events" in caught;
	if ("events" in caught)
		for (const envelope of caught.events)
			(b as unknown as { onEvent(e: SessionEventEnvelope): void }).onEvent(envelope);
	check(
		"断开后按 sinceSeq 补发事件并追平",
		replayed && canonical(a.state) === canonical(b.state),
		replayed ? `补发 ${(caught as { events: unknown[] }).events.length} 个事件` : "收到的是快照",
	);

	// 6. kill -9 while parked on an approval
	await a.prompt("!echo after-restart", "m4");
	await a.until("approval", () => a.state.pendingInteractions.length === 1);
	await killGateway();
	a.client.close();
	b.client.close();
	await startGateway();
	a = new Mirror("A");
	await a.open(sessionPath);
	await a.until("approval after restart", () => a.state.pendingInteractions.length === 1);
	check(
		"等审批时杀进程，重启后审批仍在",
		a.state.status === "running" && a.state.pendingInteractions[0]!.kind === "tool_approval",
	);
	await a.respond("allow");
	await a.until("answer", () => a.idle() && a.lastAnswer().includes("after-restart"));
	check("重启后批准，任务继续完成", true, short(a.lastAnswer()));

	const restored = (await a.client.request("sessions.open", clone)).state;
	const chatPreview = await a.client.request("sessions.folderlessInfo", clone);
	check(
		"切换存放位置、重启后仍可打开原会话及预览文件",
		!!restored.folderless && restored.cwd === chat.cwd && chatPreview.files === 1 && chatPreview.bytes === 4,
	);
	await a.client.request("sessions.delete", { ...clone, deleteFolder: true });
	check("明确确认后清理最后一个会话的目录", !existsSync(chat.cwd) && existsSync(chatRoot));

	// 7. kill -9 while a tool is running (bash is not replay-safe)
	await a.prompt("!echo started; sleep 30; echo finished", "m5");
	await a.until("approval", () => a.state.pendingInteractions.length === 1);
	await a.respond("allow");
	await a.until("tool running", () =>
		Object.values(a.state.tools).some((tool) => tool.status === "running" && tool.output?.includes("started")),
	);
	await killGateway();
	a.client.close();
	await startGateway();
	a = new Mirror("A");
	await a.open(sessionPath);
	await a.until("run settles", () => a.idle(), 40_000);
	const interrupted = Object.values(a.state.tools).at(-1)!;
	check(
		"工具运行中杀进程，重启后不重跑、告知模型被中断",
		interrupted.status === "error" &&
			/interrupt/i.test(interrupted.output ?? "") &&
			!interrupted.output?.includes("finished"),
		short(interrupted.output ?? ""),
	);
	check("中断后这一轮仍然收尾", a.state.items.at(-1)?.kind === "assistant" && a.lastAnswer().length > 0);

	// 8. kill -9 while the model is streaming
	await killGateway();
	a.client.close();
	await startGateway({ ARGONIUM_FAUX_TPS: "8" });
	a = new Mirror("A");
	await a.open(sessionPath);
	await a.prompt("流式中断测试", "m6");
	await a.until(
		"partial stream",
		() => a.state.items.at(-1)?.kind === "assistant" && a.lastAnswer().length > 10 && a.state.status === "running",
	);
	const partial = a.lastAnswer().length;
	await killGateway();
	a.client.close();
	await startGateway({ ARGONIUM_FAUX_TPS: "200" });
	a = new Mirror("A");
	await a.open(sessionPath);
	await a.until(
		"answer after restart",
		() => a.idle() && a.lastAnswer().includes("流式中断测试") && a.lastAnswer().length > partial,
		40_000,
	);
	check("模型输出到一半杀进程，重启后自动重发并答完", a.count("user") === 6, `中断时已输出 ${partial} 字`);

	// ---- 设备配对 ----
	const http = `http://127.0.0.1:${port}`;
	const pair = (code: string) =>
		fetch(`${http}/pair`, { method: "POST", body: JSON.stringify({ code, name: "verify-phone" }) });
	const { code } = await a.client.request("devices.createPairing", {});
	const paired = (await (await pair(code)).json()) as { token: string; deviceId: string };
	check("配对码换到设备令牌，且只能用一次", paired.token.startsWith("dev_") && (await pair(code)).status === 403);
	const phone = new Mirror("phone", paired.token);
	await phone.open(sessionPath);
	const listed = (await a.client.request("devices.list", {})).devices;
	check(
		"设备用自己的令牌连上并看到同一会话",
		canonical(phone.state) === canonical(a.state) && listed[0]?.connected === "direct",
		listed[0]?.name,
	);
	let dropped = false;
	phone.client.onConnectionChange((c) => {
		if (c.status === "failed") dropped = true;
	});
	await a.client.request("devices.revoke", { deviceId: paired.deviceId });
	for (let i = 0; i < 50 && !dropped; i++) await new Promise((r) => setTimeout(r, 100));
	const again = new Mirror("phone2", paired.token);
	const refused = await again.open(sessionPath).then(
		() => false,
		() => true,
	);
	check("吊销后设备立刻断开，旧令牌失效", dropped && refused);
	again.client.close();
	phone.client.close();

	// A parked tool gives the two clients a deterministic delivery boundary.
	const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
	const input = new Mirror("steering");
	await input.create(home);
	const inputId = input.state.sessionId;
	const submit = (text: string, clientMessageId: string, image = false) =>
		input.client.request("sessions.prompt", {
			sessionId: inputId,
			clientMessageId,
			text,
			streamingBehavior: "steer",
			...(image ? { images: [{ mimeType: "image/png", data: png }] } : {}),
		});
	const pending = async (text: string, id: string, image = false) => {
		await submit(text, id, image);
		await input.until("pending input", () => input.state.queue.steering.includes(text));
		const queue = input.state.queue.pending!;
		return { sessionId: inputId, submissionId: queue.ids.at(-1)!, runId: queue.runId };
	};
	await input.prompt("!echo first", "park");
	await input.until("parked", () => input.state.pendingInteractions.length === 1);
	const natural = await pending("自然送达", "steer");
	await input.respond("allow");
	await input.until("post-tools delivery", () => input.idle() && input.count("user") === 2);
	check("工具后插话只送达一次，移出待发列表", !input.state.queue.pending && input.lastAnswer().includes("自然送达"));
	await input.prompt("!echo second", "park2");
	await input.until("parked again", () => input.state.pendingInteractions.length === 1);
	const stale = await input.client.request("sessions.sendPending", natural);
	check("迟到的停止并发送不打断下一轮", stale.status === "stale" && !input.idle());
	const queued = await pending("现在就发", "selected", true);
	const pendingImage = !!input.state.queue.pending?.hasImages;
	const clicks = await Promise.all([
		input.client.request("sessions.sendPending", queued),
		a.client.request("sessions.sendPending", queued),
	]);
	await input.until("interrupt and deliver", () => input.idle() && input.count("user") === 4);
	await submit("现在就发", "selected", true);
	const sentItem = input.state.items.filter((item) => item.kind === "user").at(-1)!;
	const sentImages = await input.client.request("sessions.getImages", { sessionId: inputId, itemId: sentItem.id });
	check(
		"停止并发送保留原附件及作者",
		pendingImage &&
			sentItem.kind === "user" &&
			!!sentItem.author &&
			sentItem.imageCount === 1 &&
			sentImages.images[0]?.data === png,
	);

	check(
		"双端同时停止并发送沿用原消息，重试不重复执行",
		clicks.filter((r) => r.status === "sent").length === 1 &&
			input.lastAnswer().includes("现在就发") &&
			!input.state.queue.pending &&
			input.count("user") === 4 &&
			input.state.pendingInteractions.length === 0,
		JSON.stringify(clicks),
	);
	await input.prompt("!echo stopped", "park3");
	await input.until("park before ordinary stop", () => input.state.pendingInteractions.length === 1);
	const original = await pending("普通停止后保留", "keep");
	const selected = await pending("选中另一条", "keep2");
	await input.client.request("sessions.abort", { sessionId: inputId });
	await input.until(
		"ordinary stop keeps both",
		() => input.state.status === "idle" && input.state.queue.pending?.runId === null,
	);
	const lostRace = await input.client.request("sessions.sendPending", original);
	const idleSend = await input.client.request("sessions.sendPending", { ...selected, runId: null });
	await input.until("pending siblings delivered", () => input.idle() && input.count("user") === 7);
	check(
		"普通停止保留插话，按身份发送其中一条不丢失或重复其他消息",
		lostRace.status === "stale" &&
			idleSend.status === "sent" &&
			!input.state.queue.pending &&
			["普通停止后保留", "选中另一条"].every(
				(text) => input.state.items.filter((item) => item.kind === "user" && item.text === text).length === 1,
			),
	);
	input.client.close();

	// ---- settings, permission modes, session controls, sign-in, workspace ------------------------------------------
	const f = new Mirror("F");
	const g = new Mirror("G");
	await f.create(home);
	await g.open(f.state.sessionPath!);
	const sid = f.state.sessionId;
	const req = f.client.request.bind(f.client);
	const settled = async (mirror: Mirror, answers: number) =>
		mirror.until(
			`${answers} answers`,
			() =>
				mirror.idle() &&
				mirror.state.items.filter((item) => item.kind === "assistant" && !item.streaming).length >= answers,
		);

	await req("sessions.setPermissionMode", { sessionId: sid, mode: "full-access" });
	await f.prompt("!echo no-ask", "f-1");
	await settled(f, 2);
	check(
		"full-access 模式下命令不询问直接执行",
		f.state.permissionMode === "full-access" && f.lastAnswer().includes("no-ask"),
		f.lastAnswer().slice(0, 30),
	);

	await req("sessions.setPermissionMode", { sessionId: sid, mode: "workspace-write" });
	await f.prompt("!echo granted once", "f-2");
	await f.until("approval", () => f.state.pendingInteractions.length === 1);
	const asked = f.state.pendingInteractions[0]!;
	const suggested = asked.kind === "tool_approval" ? asked.suggestedRule : undefined;
	const wider = await req("interactions.respond", {
		sessionId: sid,
		interactionId: asked.id,
		response: { decision: "allow_session", rule: { tool: "bash" } },
	}).then(
		() => false,
		() => true,
	);
	check("审批不能把命令前缀扩大到整个工具", wider && f.state.pendingInteractions.length === 1);
	await req("interactions.respond", {
		sessionId: sid,
		interactionId: asked.id,
		response: { decision: "allow_session" },
	});
	await settled(f, 4);
	await f.prompt("!echo granted twice", "f-3");
	await settled(f, 6);
	check(
		"“本会话允许”之后同类命令不再询问",
		suggested?.command === "echo granted" && f.lastAnswer().includes("granted twice"),
		JSON.stringify(suggested),
	);

	await f.prompt("!echo waiting; true", "f-4");
	await f.until("approval", () => f.state.pendingInteractions.length === 1);
	await req("sessions.setPermissionMode", { sessionId: sid, mode: "full-access" });
	await settled(f, 8);
	check("带连接符的命令不被规则放行，切到 full-access 后等待中的调用自动放行", f.lastAnswer().includes("waiting"));

	await req("settings.update", {
		argon: { permissions: { defaultMode: "workspace-write", rules: [{ tool: "bash", command: "echo example" }] } },
		defaultPermissionMode: "read-only",
		pi: { followUpMode: "all" },
	});
	const other = new Mirror("H");
	await other.create(home);
	const stored = await req("settings.get", {});
	check("同时提交默认权限和规则时保留新规则", stored.argon.permissions.rules[0]?.command === "echo example");
	check(
		"设置持久化，新会话跟随默认权限模式",
		other.state.permissionMode === "read-only" &&
			stored.pi.followUpMode === "all" &&
			f.state.permissionMode === "full-access",
		other.state.permissionMode,
	);
	await other.prompt('!!write {"path":"refused.txt","content":"x"}', "strict-write");
	await settled(other, 2);
	await other.prompt("!echo forbidden > refused.txt", "strict-shell");
	await settled(other, 4);
	await other.prompt("??prompt", "strict-tools");
	await settled(other, 5);
	const offeredReadOnly =
		other
			.lastAnswer()
			.match(/tools:(\S*)/)?.[1]
			?.split(",") ?? [];
	check(
		"无沙箱只读：隐藏命令和写入工具，直接调用也拒绝，不允许提权",
		offeredReadOnly.includes("read") &&
			!offeredReadOnly.some((name) => ["bash", "write", "edit", "job_input"].includes(name)) &&
			!existsSync(join(home, "refused.txt")) &&
			other.state.pendingInteractions.length === 0,
		other.lastAnswer(),
	);
	await other.client.request("sessions.setPermissionMode", {
		sessionId: other.state.sessionId,
		mode: "workspace-write",
	});
	const changingFile = join(approvalDir, "changing.txt");
	const writeRequest = `!!write ${JSON.stringify({ path: changingFile, content: "approved" })}`;
	await other.prompt(writeRequest, "write-stale");
	await other.until("new file approval", () => other.state.pendingInteractions.length === 1);
	writeFileSync(changingFile, "user change");
	const staleWrite = await other.respond("allow").then(
		() => false,
		() => true,
	);
	if (staleWrite) await other.respond("deny");
	await settled(other, 7);
	check(
		"文件审批期间同路径出现新文件，旧请求不能覆盖它",
		staleWrite && readFileSync(changingFile, "utf8") === "user change",
	);
	await other.prompt(writeRequest, "write-reviewed");
	await other.until("updated file approval", () => other.state.pendingInteractions.length === 1);
	await other.respond("allow");
	await settled(other, 9);
	check("重新审阅同路径写入后可以单次批准", readFileSync(changingFile, "utf8") === "approved");
	other.client.close();
	await req("settings.update", { argon: { permissions: { defaultMode: "workspace-write", rules: [] } } });

	await req("sessions.prompt", {
		sessionId: sid,
		clientMessageId: "f-5",
		text: "看图",
		images: [{ mimeType: "image/png", data: png }],
	});
	await settled(f, 9);
	const withImage = f.state.items.filter((item) => item.kind === "user").at(-1)!;
	const { images } = await req("sessions.getImages", { sessionId: sid, itemId: withImage.id });
	check(
		"带图片的消息可发送并取回图片",
		withImage.kind === "user" && withImage.imageCount === 1 && images[0]?.data === png,
	);

	const projectA = new Mirror("scope-a"),
		projectB = new Mirror("scope-b"),
		outside = new Mirror("scope-other");
	const folder = mkdtempSync(join(home, "scope-"));
	await projectA.create(folder);
	await projectB.create(folder);
	await outside.create(home);
	const scopeId = projectA.state.sessionId;
	const approvePrefix = async (m: Mirror, decision: "allow_project" | "allow_always", count: number) => {
		await m.until("scope approval", () => m.state.pendingInteractions.length === 1);
		await req("interactions.respond", {
			sessionId: m.state.sessionId,
			interactionId: m.state.pendingInteractions[0]!.id,
			response: { decision },
		});
		await settled(m, count);
	};
	await projectA.prompt("!echo shared once", "scope-1");
	await approvePrefix(projectA, "allow_project", 2);
	await projectB.prompt("!echo shared twice", "scope-2");
	await settled(projectB, 2);
	const permissions = await req("sessions.permissionRules", { sessionId: projectB.state.sessionId });
	check(
		"同项目新会话可复用项目规则",
		permissions.project[0]?.command === "echo shared" && projectB.lastAnswer().includes("shared twice"),
	);
	await outside.prompt("!echo shared elsewhere", "scope-3");
	await approvePrefix(outside, "allow_always", 2);
	const afterRevoke = await req("sessions.revokePermission", {
		sessionId: scopeId,
		scope: "project",
		rule: permissions.project[0]!,
	});
	check(
		"跨目录需要重新审批，同名规则按范围独立撤销",
		afterRevoke.project.length === 0 && afterRevoke.gateway[0]?.command === "echo shared",
	);
	await req("settings.update", { defaultPermissionMode: "workspace-write" });
	await projectA.prompt("!echo shared global", "scope-4");
	await settled(projectA, 4);
	await req("sessions.revokePermission", { scope: "gateway", rule: afterRevoke.gateway[0]! });
	await projectA.prompt("!echo shared revoked", "scope-5");
	await projectA.until("revoked", () => projectA.state.pendingInteractions.length === 1);
	check("全网关撤销后恢复询问", projectA.state.pendingInteractions.length === 1);
	await req("interactions.respond", {
		sessionId: scopeId,
		interactionId: projectA.state.pendingInteractions[0]!.id,
		response: { decision: "deny" },
	});
	await settled(projectA, 6);
	for (const mirror of [projectA, projectB, outside]) mirror.client.close();

	const users = () => f.state.items.filter((item) => item.kind === "user");
	const secondUser = users()[1]!;
	const forked = await req("sessions.fork", { sessionId: sid, itemId: secondUser.id });
	const forkView = new Mirror("fork");
	await forkView.open(forked.sessionPath);
	const cloned = await req("sessions.clone", { sessionId: sid });
	const cloneView = new Mirror("clone");
	await cloneView.open(cloned.sessionPath);
	check(
		"fork 截到指定消息之前，clone 复制完整对话",
		forked.text === "!echo granted once" &&
			forkView.state.items.filter((item) => item.kind === "user").length === 1 &&
			cloneView.state.items.length === f.state.items.length,
		`fork ${forkView.state.items.length} 项，clone ${cloneView.state.items.length} 项`,
	);
	const clonedRules = await req("sessions.permissionRules", { sessionId: cloneView.state.sessionId });
	const sessionRules = await req("sessions.permissionRules", { sessionId: sid });
	const revoked = await req("sessions.revokePermission", {
		sessionId: sid,
		scope: "session",
		rule: sessionRules.session[0]!,
	});
	check(
		"会话授权不会复制到新会话，可单独撤销",
		clonedRules.session.length === 0 && sessionRules.session.length === 1 && revoked.session.length === 0,
	);
	await forkView.prompt("fork 后继续", "fork-1");
	await settled(forkView, 3);
	check(
		"fork 出的会话可继续对话，原会话不受影响",
		forkView.lastAnswer().includes("fork 后继续") && users().length === 5,
	);
	forkView.client.close();
	cloneView.client.close();

	const before = f.state.items.length;
	const originalUsage = (await req("sessions.getContextBreakdown", { sessionId: sid })).sessionUsage;
	const last = users().at(-1)!;
	await req("sessions.editMessage", { sessionId: sid, itemId: last.id, text: "改过的问题", clientMessageId: "f-6" });
	await f.until("edited answer", () => f.idle() && f.lastAnswer().includes("改过的问题"));
	await g.until("edited answer", () => g.idle() && g.lastAnswer().includes("改过的问题"));
	check(
		"编辑消息后从该处重新回答，两端一致",
		f.state.items.length === before &&
			users().at(-1)?.kind === "user" &&
			(users().at(-1) as { text: string }).text === "改过的问题" &&
			canonical(f.state) === canonical(g.state),
	);
	const breakdown = await req("sessions.getContextBreakdown", { sessionId: sid });
	check(
		"上下文按当前分支分类，会话用量保留原分支且不重复计算共享历史",
		!!originalUsage &&
			!!f.state.lastUsage &&
			originalUsage.totalTokens > 0 &&
			breakdown.sessionUsage?.totalTokens === originalUsage.totalTokens + f.state.lastUsage.totalTokens &&
			breakdown.categories.some((category) => category.key === "toolCalls") &&
			breakdown.categories.reduce((n, category) => n + category.tokens, 0) === breakdown.totalTokens,
		JSON.stringify([originalUsage?.totalTokens, f.state.lastUsage?.totalTokens, breakdown.sessionUsage?.totalTokens]),
	);
	const editedId = users().at(-1)!.id;
	const points = f.state.userBranches ?? [];
	await req("sessions.switchBranch", { sessionId: sid, itemId: editedId, direction: -1 });
	await f.until("old version", () => (users().at(-1) as { text: string }).text !== "改过的问题");
	const oldPoints = f.state.userBranches ?? [];
	await g.until("old version", () => canonical(f.state) === canonical(g.state));
	await req("sessions.switchBranch", { sessionId: sid, itemId: users().at(-1)!.id, direction: 1 });
	await f.until("new version", () => (users().at(-1) as { text: string }).text === "改过的问题" && f.idle());
	check(
		"编辑过的消息可在新旧版本间切换，原来的后续仍在",
		canonical(points.at(-1)) === canonical({ index: 1, count: 2 }) &&
			canonical(oldPoints.at(-1)) === canonical({ index: 0, count: 2 }) &&
			points.slice(0, -1).every((point) => point === null) &&
			f.lastAnswer().includes("改过的问题"),
		JSON.stringify([points.at(-1), oldPoints.at(-1)]),
	);
	await f.prompt("!echo after-edit", "f-7");
	await settled(f, 11);
	check("编辑后的会话工具调用与权限仍然正常", f.lastAnswer().includes("after-edit"));

	// ---- session tree ----
	const tree = await req("sessions.getTree", { sessionId: sid });
	const byId = new Map(tree.nodes.map((node) => [node.id, node]));
	const leaf = byId.get(tree.activeLeafId ?? "")!;
	const split = tree.nodes.find((node) => node.childIds.length === 2);
	const usersNow = users().length;
	const otherLeaf = tree.nodes.find((node) => node.childIds.length === 0 && !node.isOnActivePath)!;
	await req("sessions.setEntryLabel", { sessionId: sid, entryId: leaf.headEntryId, label: "checkpoint" });
	// To the end of the other branch, then back to an earlier point of this one: that starts a third branch there.
	const there = await req("sessions.navigateTree", { sessionId: sid, targetId: otherLeaf.id });
	await f.until("other branch", () => (users().at(-1) as { text: string }).text !== "!echo after-edit");
	const back = await req("sessions.navigateTree", { sessionId: sid, targetId: leaf.parentId! });
	await f.until("earlier point", () => users().length === usersNow - 1 && f.idle());
	const after = await req("sessions.getTree", { sessionId: sid });
	await f.prompt("从这里另起一支", "f-8");
	await f.until("new branch answered", () => f.idle() && f.lastAnswer().includes("从这里另起一支"));
	const grown = await req("sessions.getTree", { sessionId: sid });
	check(
		"会话树：分支合成一棵树，可跳到另一支、从中间另起一支、加书签",
		split !== undefined &&
			tree.branchCount === 2 &&
			leaf.userPreview === "!echo after-edit" &&
			there.activeLeafId === otherLeaf.id &&
			back.activeLeafId === leaf.parentId &&
			after.nodes.find((node) => node.id === leaf.id)?.label === "checkpoint" &&
			grown.branchCount === 3 &&
			grown.nodes.find((node) => node.id === leaf.parentId)?.childIds.length === 2,
		`${tree.nodes.length} nodes, ${tree.branchCount} → ${grown.branchCount} leaves`,
	);

	const flows: string[] = [];
	let prompt: { flowId: string; promptId: string } | undefined;
	f.client.onGlobalEvent((event) => {
		if (event.type !== "auth_flow") return;
		flows.push(event.flow.status);
		if (event.flow.prompt) prompt = { flowId: event.flow.flowId, promptId: event.flow.prompt.id };
	});
	// A provider is added, of a type; a second of the same type is another provider altogether.
	const noneYet = (await req("providers.list", {})).providers.length;
	const kinds = (await req("providers.types", {})).types;
	const { id: one } = await req("providers.add", { type: "anthropic", provider: {} });
	const { id: two } = await req("providers.add", { type: "anthropic", provider: { name: "Work" } });
	const find = async (id: string) => (await req("providers.list", {})).providers.find((provider) => provider.id === id);
	const beforeLogin = await find(one);
	await req("auth.login", { providerId: one, type: "api_key" });
	for (let i = 0; i < 50 && !prompt; i++) await new Promise((r) => setTimeout(r, 100));
	if (prompt) await req("auth.respond", { ...prompt, value: "sk-ant-verify-not-a-real-key" });
	for (let i = 0; i < 50 && !flows.includes("succeeded"); i++) await new Promise((r) => setTimeout(r, 100));
	const afterLogin = await find(one);
	const workOne = await find(two);
	const modelsOf = async (id: string) => (await req("models.list", {})).models.filter((model) => model.provider === id);
	const offered = await modelsOf(one);
	check(
		"添加提供方：同一类型可以加多个，各自登录，互不相干",
		noneYet === 0 &&
			kinds.some((kind) => kind.id === "anthropic") &&
			kinds.some((kind) => kind.id === "openai-compatible" && kind.generic) &&
			one !== two &&
			beforeLogin?.auth.configured === false &&
			afterLogin?.auth.configured === true &&
			afterLogin.stored === "api_key" &&
			afterLogin.type === "anthropic" &&
			offered.length > 0 &&
			workOne?.name === "Work" &&
			workOne.auth.configured === false &&
			(await modelsOf(two)).length === 0,
		`${offered.length} 个模型，流程状态 ${flows.join(",")}，${one} / ${two}`,
	);
	const leaked = JSON.stringify(await req("providers.list", {})).includes("sk-ant-verify");
	await req("auth.logout", { providerId: one });
	const afterLogout = await modelsOf(one);
	check("登出后模型撤下，密钥从不回传给客户端", afterLogout.length === 0 && !leaked);

	// Removing one clears the settings that named it, and says which.
	await req("providers.update", { id: two, provider: { apiKey: "sk-ant-verify-second" } });
	const pick = (await modelsOf(two))[0]!;
	await req("settings.update", { pi: { defaultModel: { provider: two, id: pick.id } } });
	const naming = (await req("providers.references", { id: two })).settings;
	await req("providers.setEnabled", { id: two, enabled: false });
	const whileOff = (await modelsOf(two)).length;
	await req("providers.setEnabled", { id: two, enabled: true });
	const { cleared } = await req("providers.remove", { id: two });
	await req("providers.remove", { id: one });
	const left = (await req("providers.list", {})).providers;
	check(
		"提供方可以停用、删除；删除时清掉指向它的设置并告知",
		naming.join() === "Default model" &&
			whileOff === 0 &&
			(cleared ?? []).join() === "Default model" &&
			(await req("settings.get", {})).pi.defaultModel === undefined &&
			left.length === 0 &&
			(await modelsOf(two)).length === 0,
		JSON.stringify({ naming, cleared, left: left.length }),
	);

	if (f.client.hasCapability("plugins")) {
		// A local OpenCode plugin in this test gateway only. No registry access or vendor accounts.
		const dir = join(home, "magpie");
		mkdirSync(dir, { recursive: true });
		const target = join(here, "../src/magpie/fixture.mjs");
		writeFileSync(join(dir, "config.json"), JSON.stringify({ plugins: [{ spec: "fixture", target }] }));
		const providerId = "magpie-fixture";
		const off = !(await req("plugins.list", {})).status.enabled;
		await req("plugins.enable", { confirmed: true });
		const listed = await req("plugins.list", {});
		if (listed.errors.length) throw new Error(listed.errors.join("\n"));
		const observer = new Mirror("plugin");
		const unsubscribe = f.client.onGlobalEvent((event) => {
			if (event.type !== "auth_flow" || event.flow.providerId !== providerId || !event.flow.prompt) return;
			const { flowId, prompt } = event.flow;
			void req("auth.respond", { flowId, promptId: prompt.id, value: prompt.type === "select" ? "0" : "test-key" });
		});
		try {
			await req("auth.login", { providerId, type: "api_key" });
			for (let i = 0; i < 50 && !(await modelsOf(providerId)).length; i++) await new Promise((r) => setTimeout(r, 100));
			const { usage } = await req("providers.accountUsage", { providerId });
			await observer.create(home);
			await observer.prompt("hi", "plugin-1");
			await observer.until("Magpie reply", () => observer.count("assistant") === 1 && observer.idle(), 5000);
			await req("auth.logout", { providerId });
			const withdrawn = (await modelsOf(providerId)).length === 0;
			await req("plugins.disable", {});
			check(
				"Magpie：经网关登录，在会话直接调用插件模型，登出、停用后撤下",
				off && usage.plan === "first" && observer.lastAnswer() === "first" && withdrawn && !(await find(providerId)),
			);
		} finally {
			unsubscribe();
			observer.client.close();
		}
	}

	const { path: created } = await req("fs.createFile", { path: join(home, "notes.txt") });
	await req("fs.writeFile", { path: created, text: "hello workspace" });
	const read = (await req("fs.readFile", { target: created })) as { text?: string };
	const listing = await req("fs.listDir", { path: home, dirsOnly: false });
	check(
		"文件接口：新建、写入、读取、列目录",
		read.text === "hello workspace" && listing.entries.some((entry) => entry.name === "notes.txt"),
		JSON.stringify(read).slice(-160),
	);

	if (f.client.hasCapability("terminal")) {
		let output = "";
		f.client.onTerminalEvent((event) => {
			if (event.type === "output") output += event.data;
		});
		const terminal = await req("terminal.create", { cwd: home, cols: 80, rows: 24 });
		await req("terminal.attach", { terminalId: terminal.terminalId });
		await req("terminal.write", { terminalId: terminal.terminalId, data: "echo term-$((40+2))\r" });
		for (let i = 0; i < 50 && !output.includes("term-42"); i++) await new Promise((r) => setTimeout(r, 100));
		check("终端：创建、写入并收到输出", output.includes("term-42"));
		await req("terminal.close", { terminalId: terminal.terminalId });
	} else check("终端：创建、写入并收到输出", false, "网关没有声明 terminal 能力");

	// ---- what a coding turn looks like: diffs, notices, notifications ----
	const h = new Mirror("h");
	const notices: string[] = [];
	h.client.onGlobalEvent((event) => {
		if (event.type !== "system_notification") return;
		const notice = event.notice;
		if (!("sessionId" in notice) || notice.sessionId !== h.state?.sessionId) return;
		notices.push(notice.kind === "work_ended" ? `ended:${notice.result}` : notice.kind);
	});
	await h.create(home);
	const hid = h.state.sessionId;
	const call = (tool: string, input: unknown) => `!!${tool} ${JSON.stringify(input)}`;
	const lastTool = () => Object.values(h.state.tools).at(-1);

	// The bundled workflow plugins use only the session extension port, with no downloaded client.
	const workflow = new Mirror("workflow");
	await workflow.create(home);
	const workId = workflow.state.sessionId;
	const work = (ns: string) =>
		workflow.state.extensionStates?.[`builtin:${ns}`] as
			| { actionRevision: string; status?: string; items?: { id: string; step: string }[] }
			| undefined;
	const clearWork = (ns: string) =>
		workflow.client.request("extensions.call", {
			sessionId: workId,
			namespace: `builtin:${ns}`,
			method: "clear",
			params: { expectedRevision: work(ns)?.actionRevision },
		});
	const commands = await workflow.client.request("sessions.commands", { sessionId: workId });
	await workflow.prompt(call("update_plan", { plan: [{ step: "Verify", status: "completed" }] }), "todo");
	await settled(workflow, 2);
	check(
		"Todo：普通会话实时显示清单，可用当前版本清除",
		workflow.client.hasCapability("ui.extensions") && work("todo")?.items?.length === 1,
	);
	await workflow.client.request("extensions.call", {
		sessionId: workId,
		namespace: "builtin:todo",
		method: "edit",
		params: {
			expectedRevision: work("todo")?.actionRevision,
			changes: [{ id: work("todo")?.items?.[0]?.id, step: "Verified" }],
		},
	});
	await workflow.until("task edited", () => work("todo")?.items?.[0]?.step === "Verified");
	check(
		"Todo：修改同步到原对话，不新建轮次",
		workflow.count("user") === 1 &&
			Object.values(workflow.state.tools).some((tool) => tool.todo?.items[0]?.step === "Verified"),
	);
	await clearWork("todo");
	await workflow.prompt(`/goal ${call("update_goal", { status: "complete" })}`, "goal");
	await settled(workflow, 4);
	check(
		"Goal：命令可发现，模型完成目标，清单已清除",
		commands.commands.some((c) => c.name === "goal") &&
			work("goal")?.status === "complete" &&
			!work("todo") &&
			workflow.count("user") === 2,
	);
	await clearWork("goal");
	await workflow.until("goal cleared", () => !work("goal"));
	workflow.client.close();

	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "full-access" });
	await h.prompt(call("edit", { path: "notes.txt", edits: [{ oldText: "workspace", newText: "gateway" }] }), "h-1");
	await settled(h, 2);
	const edited = lastTool();
	check(
		"edit 工具结果带逐行 diff 和耗时",
		edited?.status === "done" &&
			edited.diffs?.[0]?.diff === "-1 hello workspace\n+1 hello gateway" &&
			edited.durationMs !== undefined,
		JSON.stringify(edited?.diffs),
	);
	const undoId = edited?.diffs?.[0]?.undoId;
	if (undoId) {
		const undo = await h.client.request("sessions.undoEdits", { sessionId: hid, editIds: [undoId] });
		await h.until("edit marked undone", () => lastTool()?.diffs?.[0]?.undone === true);
		const restored = await h.client.request("fs.readFile", { target: created });
		check(
			"仅撤销 edit 并同步状态，保留历史差异",
			undo.restored.length === 1 &&
				"text" in restored &&
				restored.text === "hello workspace" &&
				lastTool()?.diffs?.[0]?.diff === edited?.diffs?.[0]?.diff &&
				!lastTool()?.diffs?.[0]?.undoId,
		);
	} else check("edit 可撤销", false);

	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "workspace-write" });
	await h.prompt(call("write", { path: join(approvalDir, "fresh.txt"), content: "alpha\nbeta\n" }), "h-2");
	await h.until("approval", () => h.state.pendingInteractions.length === 1);
	const preview = h.state.pendingInteractions[0]!;
	const previewDiff = preview.kind === "tool_approval" ? preview.diffs?.[0]?.diff : undefined;
	await h.respond("allow");
	await settled(h, 4);
	check(
		"写文件前的审批卡带改动预览，执行后工具结果保留 diff",
		previewDiff === "+1 alpha\n+2 beta" &&
			lastTool()?.diffs?.[0]?.diff === previewDiff &&
			!lastTool()?.diffs?.[0]?.undoId,
		JSON.stringify(previewDiff),
	);

	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "full-access" });
	await h.prompt("!sleep 20", "h-3");
	await h.until("running tool", () => lastTool()?.status === "running");
	await h.client.request("sessions.abort", { sessionId: hid });
	await h.until("stopped", () => h.idle());
	await new Promise((resolve) => setTimeout(resolve, 300));
	check(
		"系统通知：开始、等待审批、完成、被停止；停止不算出错",
		notices.join(",") ===
			"work_started,ended:completed,work_started,input_requested,input_resolved,ended:completed,work_started,ended:stopped" &&
			h.state.diagnostics.length === 0 &&
			h.state.lastRunOutcome !== "error",
		notices.join(","),
	);

	// ---- questions and Plan Mode ----
	const answersBefore = () => h.state.items.filter((item) => item.kind === "assistant" && !item.streaming).length;
	let done = answersBefore();
	const nextAnswer = async () => {
		done += 2;
		await settled(h, done);
	};
	await h.prompt(
		call("ask", { prompts: [{ title: "Which database?", choices: [{ label: "SQLite" }, { label: "Postgres" }] }] }),
		"h-4",
	);
	await h.until("question", () => h.state.pendingInteractions.length === 1);
	const question = h.state.pendingInteractions[0]!;
	const bad = await h.client
		.request("interactions.respond", { sessionId: hid, interactionId: question.id, response: { answers: [] } })
		.then(
			() => false,
			() => true,
		);
	await h.client.request("interactions.respond", {
		sessionId: hid,
		interactionId: question.id,
		response: { answers: [{ id: "q1", selections: ["c2"], notes: "v16" }] },
	});
	await nextAnswer();
	check(
		"ask 工具：问题送达客户端，非法回答被拒，答案回到模型",
		question.kind === "ask" &&
			bad &&
			/Selected options: Postgres[\s\S]*Additional notes: v16/.test(lastTool()?.output ?? ""),
		short(lastTool()?.output ?? ""),
	);

	const askHistory = lastTool()?.interactionResult;
	check(
		"问答记录保留选项和备注",
		askHistory?.kind === "ask" &&
			askHistory.questions[0]?.answer === "Postgres" &&
			askHistory.questions[0]?.notes === "v16",
	);
	await h.client.request("sessions.setPlanMode", { sessionId: hid, active: true });
	await h.until("plan mode", () => h.state.planMode?.active === true);
	const planPath = h.state.planMode!.planPath;
	await h.prompt(call("write", { path: "blocked.txt", content: "x" }), "h-5");
	await nextAnswer();
	const blockedWrite = lastTool();
	await h.prompt("!touch blocked2.txt", "h-6");
	await nextAnswer();
	const blockedBash = lastTool();
	await h.prompt("!ls", "h-7");
	await nextAnswer();
	const allowedRead = lastTool();
	await h.prompt(call("exit_plan_mode", {}), "h-8");
	await nextAnswer();
	const noPlan = lastTool();
	await h.prompt(call("write", { path: planPath, content: "# Plan\n\n1. Do it.\n" }), "h-9");
	await nextAnswer();
	const wrotePlan = lastTool();
	check(
		"无沙箱规划：禁止命令与项目写入，允许保存计划",
		blockedWrite?.status === "error" &&
			blockedBash?.status === "error" &&
			allowedRead?.status === "error" &&
			noPlan?.status === "error" &&
			wrotePlan?.status === "done" &&
			!existsSync(join(home, "blocked.txt")) &&
			!existsSync(join(home, "blocked2.txt")),
		[blockedWrite, blockedBash, allowedRead, noPlan, wrotePlan].map((tool) => tool?.status).join(","),
	);

	await h.prompt(call("exit_plan_mode", { title: "The plan" }), "h-10");
	await h.until("plan approval", () => h.state.pendingInteractions.length === 1);
	const approval = h.state.pendingInteractions[0]!;
	const cannotToggle = await h.client.request("sessions.setPlanMode", { sessionId: hid, active: false }).then(
		() => false,
		() => true,
	);
	writeFileSync(planPath, "# Updated plan");
	const refusedStale = await h.client
		.request("interactions.respond", { sessionId: hid, interactionId: approval.id, response: { plan: "implement" } })
		.then(
			() => false,
			() => true,
		);
	check("待审计划不可直接退出或批准已变更的版本", cannotToggle && refusedStale && !!h.state.planMode?.active);

	await h.client.request("interactions.respond", {
		sessionId: hid,
		interactionId: approval.id,
		response: { plan: "revise", feedback: "more detail" },
	});
	await nextAnswer();
	const revised = lastTool()?.output ?? "";
	const decision = lastTool()?.interactionResult;
	check(
		"计划修订记录与当前模式一致",
		decision?.kind === "plan" &&
			decision.decision === "revise" &&
			decision.feedback === "more detail" &&
			!!h.state.planMode?.active,
	);
	await h.prompt(call("exit_plan_mode", {}), "h-11");
	await h.until("plan approval", () => h.state.pendingInteractions.length === 1);
	await h.client.request("interactions.respond", {
		sessionId: hid,
		interactionId: h.state.pendingInteractions[0]!.id,
		response: { plan: "implement" },
	});
	await nextAnswer();
	await h.prompt(call("write", { path: "after-plan.txt", content: "ok" }), "h-12");
	await nextAnswer();
	check(
		"计划审批：可带意见退回，批准后退出计划模式并能改文件",
		approval.kind === "plan_approval" &&
			approval.plan.includes("Do it.") &&
			revised.includes("more detail") &&
			h.state.planMode?.active === false &&
			existsSync(join(home, "after-plan.txt")),
		short(revised),
	);

	let requestedPath = "";
	const offRequest = h.client.onGlobalEvent((event) => {
		if (event.type === "session_requested" && event.fromSessionId === hid) requestedPath = event.sessionPath;
	});
	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "read-only" });
	await h.client.request("sessions.setPlanMode", { sessionId: hid, active: true });
	await h.prompt(call("exit_plan_mode", { title: "Start fresh" }), "h-fresh");
	await h.until("fresh plan", () => h.state.pendingInteractions.length === 1);
	await h.client.request("interactions.respond", {
		sessionId: hid,
		interactionId: h.state.pendingInteractions[0]!.id,
		response: { plan: "implement_fresh" },
	});
	await nextAnswer();
	offRequest();
	const freshSession = requestedPath && (await h.client.request("sessions.open", { sessionPath: requestedPath })).state;
	check(
		"新会话实施沿用原工作目录和只读权限，收到审阅过的计划",
		!!freshSession &&
			freshSession.sessionId !== hid &&
			freshSession.cwd === h.state.cwd &&
			freshSession.permissionMode === "read-only" &&
			!freshSession.planMode?.active &&
			!h.state.planMode?.active &&
			freshSession.items.some((item) => item.kind === "user" && item.text.includes("# Updated plan")),
	);
	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "full-access" });

	// ---- subagents ----
	const agent = (prompt: string, more: object = {}) => call("Agent", { prompt, run_in_background: false, ...more });
	await h.prompt(agent("!echo sub-ok"), "h-13");
	await nextAnswer();
	const general = lastTool();
	await h.prompt(agent(call("write", { path: "sub.txt", content: "x" }), { subagent_type: "explore" }), "h-14");
	await nextAnswer();
	const explore = lastTool();
	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "workspace-write" });
	await h.prompt(agent("!touch sub2.txt"), "h-15");
	await h.until("subagent approval", () => h.state.pendingInteractions.length === 1);
	const subApproval = h.state.pendingInteractions[0]!;
	await h.until("waiting shown", () => h.state.subagents?.at(-1)?.waitingApproval === true);
	const waitingShown = true;
	await h.client.request("interactions.respond", {
		sessionId: hid,
		interactionId: subApproval.id,
		response: { decision: "allow" },
	});
	await nextAnswer();
	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "full-access" });
	check(
		"子代理（前台）：独立完成任务并回报，只读子代理不能改文件，它的审批出现在父会话",
		general?.status === "done" &&
			(general.output ?? "").includes("sub-ok") &&
			(explore?.output ?? "").includes("only reads") &&
			!existsSync(join(home, "sub.txt")) &&
			subApproval.kind === "tool_approval" &&
			waitingShown &&
			existsSync(join(home, "sub2.txt")) &&
			h.state.pendingInteractions.length === 0 &&
			h.state.subagents?.length === 3 &&
			h.state.subagents[1]?.handle === "explore-1" &&
			h.state.subagents.every((record) => record.mode === "foreground" && record.delivery === "inline"),
		short(`${general?.output} | ${explore?.output}`),
	);

	await h.prompt("??prompt", "h-15a");
	done += 1;
	await settled(h, done);
	const lastAnswer = h.state.items.findLast((item) => item.kind === "assistant");
	const own =
		lastAnswer?.kind === "assistant"
			? lastAnswer.blocks.map((block) => ("text" in block ? block.text : "")).join("")
			: "";
	await h.prompt(agent("??prompt", { subagent_type: "explore" }), "h-15b");
	await nextAnswer();
	const childs = lastTool()?.output ?? "";
	const toolsOf = (text: string) => (/tools:(\S*)/.exec(text)?.[1] ?? "").split(",");
	check(
		"子代理：规则写在它自己的系统提示里，它看不到提问、计划和子代理工具；主代理不受影响",
		own.includes("subagent-rules:false") &&
			toolsOf(own).includes("Agent") &&
			childs.includes("subagent-rules:true read-only:true") &&
			toolsOf(childs).includes("read") &&
			!toolsOf(childs).includes("bash") &&
			!toolsOf(childs).some((name) =>
				[
					"Agent",
					"get_subagent_result",
					"stop_subagent",
					"ask",
					"exit_plan_mode",
					"get_goal",
					"update_goal",
					"update_plan",
					"edit_tasks",
				].includes(name),
			),
		short(`${own} | ${childs.split("\n").at(-1)}`),
	);

	// A type of the project's own: its prompt, its tools and reading only apply; the model is told it exists.
	mkdirSync(join(home, ".argonium", "agents"), { recursive: true });
	writeFileSync(
		join(home, ".argonium", "agents", "reviewer.md"),
		"---\ndescription: Reviews a change.\ntools: read, bash\npermissionMode: read-only\n---\nMARKER-REVIEWER\n",
	);
	// Files are read only once custom types are turned on; turning them on writes the built-in ones out to edit.
	const typesOff = await h.client.request("subagents.list", { cwd: home });
	const typesOn = await h.client.request("subagents.setCustomize", { enabled: true, cwd: home });
	await h.prompt("??prompt", "h-15c");
	done += 1;
	await settled(h, done);
	const withType = h.state.items.findLast((item) => item.kind === "assistant");
	const ownNow =
		withType?.kind === "assistant" ? withType.blocks.map((block) => ("text" in block ? block.text : "")).join("") : "";
	await h.prompt(agent("??prompt", { subagent_type: "reviewer" }), "h-15d");
	await nextAnswer();
	const reviewer = lastTool()?.output ?? "";
	await h.prompt(agent("!touch reviewed.txt", { subagent_type: "reviewer" }), "h-15e");
	await nextAnswer();
	const reviewerWrite = lastTool()?.output ?? "";
	await h.prompt(agent("x", { subagent_type: "nope" }), "h-15f");
	await nextAnswer();
	const unknownType = lastTool();
	const saved = await h.client.request("subagents.save", {
		preset: { name: "tester", description: "Runs tests.", systemPrompt: "Run them.", tools: ["bash"] },
		cwd: home,
	});
	const listedTypes = await h.client.request("subagents.list", { cwd: home });
	const afterDelete = await h.client.request("subagents.delete", { name: "tester", cwd: home });
	check(
		"子代理类型：项目里的 Markdown 定义生效（提示词、工具、只读），模型能看到类型列表；可保存和删除自己的类型",
		/types:general-purpose,explore,reviewer\b/.test(ownNow) &&
			ownNow.includes("marker:none") &&
			reviewer.includes("subagent-rules:true read-only:true tools:read ") &&
			reviewer.includes("marker:MARKER-REVIEWER") &&
			reviewerWrite.includes("only reads") &&
			!existsSync(join(home, "reviewed.txt")) &&
			unknownType?.status === "error" &&
			(unknownType.output ?? "").includes("general-purpose, explore, reviewer") &&
			typesOff.customize === false &&
			typesOff.agents.length === 2 &&
			typesOn.customize === true &&
			existsSync(join(typesOn.agentsDir, "explore.md")) &&
			typesOn.agents.find((agent) => agent.name === "explore")?.modified !== true &&
			saved.agent.source === "user" &&
			listedTypes.agents.map((agent) => agent.name).join() === "general-purpose,explore,tester,reviewer" &&
			listedTypes.agents.find((agent) => agent.name === "reviewer")?.source === "project" &&
			afterDelete.agents.length === 3,
		short(`${ownNow} | ${reviewer.split("\n").at(-1)}`),
	);

	// One that inherits the conversation: it has the history, and the session's instructions and tools unchanged.
	await h.prompt(agent("??prompt", { inherit_context: true, name: "heir" }), "h-15g");
	await nextAnswer();
	const heir = lastTool()?.output ?? "";
	await h.prompt(agent("??prompt", { name: "fresh" }), "h-15h");
	await nextAnswer();
	const fresh = lastTool()?.output ?? "";
	const usersOf = (text: string) => Number(/users:(\d+)/.exec(text)?.[1]);
	check(
		"子代理：inherit_context 从父会话的历史分叉，系统提示和工具与父会话一致（保住缓存），规则随任务下发",
		h.state.subagents?.find((record) => record.handle === "heir")?.inheritContext === true &&
			heir.includes("subagent-rules:false") &&
			toolsOf(heir).includes("Agent") &&
			/types:general-purpose,explore,reviewer\b/.test(heir) &&
			usersOf(heir) > 10 &&
			usersOf(fresh) === 1 &&
			fresh.includes("subagent-rules:true") &&
			h.state.subagents?.find((record) => record.handle === "fresh")?.inheritContext === false,
		short(`${heir.split("\n").at(-1)}`),
	);

	// In the background: the call returns at once, the session is told when it ends, and the model goes on.
	const subagentNotices = () =>
		h.state.items.flatMap((item) => (item.kind === "notice" && /^\[subagent /.test(item.title) ? [item] : []));
	await h.prompt(
		call("Agent", { prompt: "!sleep 1; echo bg-report", description: "background check", name: "checker" }),
		"h-16",
	);
	await h.until("started", () => /Started checker/.test(lastTool()?.output ?? "") && h.idle());
	const whileRunning = h.state.subagents?.find((record) => record.handle === "checker");
	await h.until("subagent notice", () => subagentNotices().length === 1 && h.idle(), 30_000);
	const told = subagentNotices()[0]!;
	const afterTold = h.state.items.slice(h.state.items.indexOf(told) + 1);
	const finished = h.state.subagents?.find((record) => record.handle === "checker");
	check(
		"子代理（后台）：立即返回，结束时把报告通知父会话并让模型继续",
		whileRunning?.status === "running" &&
			whileRunning.mode === "background" &&
			whileRunning.description === "background check" &&
			finished?.status === "completed" &&
			finished.delivery === "delivered" &&
			/checker .*completed/.test(told.title) &&
			(told.text ?? "").includes("bg-report") &&
			afterTold.some((item) => item.kind === "assistant"),
		short(`${told.title} | ${told.text}`),
	);

	// Stopped by the user from a client: noted, and the model is not set off.
	await h.prompt(call("Agent", { prompt: "!sleep 60", name: "sleeper" }), "h-17");
	await h.until("sleeper started", () => /Started sleeper/.test(lastTool()?.output ?? "") && h.idle());
	const answersBeforeStop = answersBefore();
	const { stopped: stoppedCount } = await h.client.request("subagents.stop", { sessionId: hid, target: "sleeper" });
	await h.until(
		"stopped",
		() => h.state.subagents?.find((record) => record.handle === "sleeper")?.status === "stopped",
	);
	await h.until("stop note", () => subagentNotices().length === 2);
	await new Promise((resolve) => setTimeout(resolve, 800));
	// The model reads a result with a tool instead of waiting for the notice: no notice on top.
	await h.prompt(call("Agent", { prompt: "!sleep 1; echo read-directly", name: "reader" }), "h-18");
	await h.until("reader started", () => /Started reader/.test(lastTool()?.output ?? "") && h.idle());
	const quietBefore = answersBefore();
	await h.prompt(call("get_subagent_result", { agent_id: "reader", wait: true }), "h-19");
	await h.until("result read", () => (lastTool()?.output ?? "").includes("read-directly") && h.idle(), 30_000);
	await new Promise((resolve) => setTimeout(resolve, 500));
	check(
		"子代理：用户可以停止（只记提示、不唤醒模型）；模型用工具等结果时不再重复通知",
		stoppedCount === 1 &&
			quietBefore === answersBeforeStop + 2 &&
			subagentNotices().length === 2 &&
			h.state.subagents?.find((record) => record.handle === "reader")?.delivery === "read",
		short(`${subagentNotices().at(-1)?.title}`),
	);
	// Said to while it works, and given more to do once it has finished: the same conversation both times.
	const recordOf = (handle: string) => h.state.subagents?.find((record) => record.handle === handle);
	const noticesOf = (handle: string) => subagentNotices().filter((item) => item.title.includes(`[subagent ${handle} `));
	await h.prompt(call("Agent", { prompt: "!sleep 3; echo first-part", name: "worker" }), "h-20");
	await h.until("worker started", () => /Started worker/.test(lastTool()?.output ?? "") && h.idle());
	const steered = await h.client.request("subagents.steer", {
		sessionId: hid,
		target: "worker",
		text: "!echo steered-part",
		clientMessageId: "steer-1",
	});
	await h.until("worker's first notice", () => noticesOf("worker").length === 1 && h.idle(), 30_000);
	const firstRound = noticesOf("worker")[0]!;
	await h.prompt(call("steer_subagent", { agent_id: "worker", message: "!echo second-round" }), "h-21");
	await h.until("worker's second notice", () => noticesOf("worker").length === 2 && h.idle(), 30_000);
	check(
		"子代理：运行中可以插话，结束后可以在同一个对话里续跑",
		steered.disposition === "steered" &&
			(firstRound.text ?? "").includes("steered-part") &&
			(noticesOf("worker")[1]!.text ?? "").includes("second-round") &&
			recordOf("worker")?.round === 2 &&
			recordOf("worker")?.status === "completed",
		short(`${firstRound.text} | ${noticesOf("worker")[1]?.text}`),
	);

	// A foreground one the user does not want to wait for goes on in the background.
	await h.prompt(call("Agent", { prompt: "!sleep 3; echo moved-on", name: "mover", run_in_background: false }), "h-22");
	await h.until("mover running", () => recordOf("mover")?.status === "running");
	const { moved } = await h.client.request("subagents.background", { sessionId: hid, target: "mover" });
	await h.until("call returned", () => /Started mover/.test(lastTool()?.output ?? "") && h.idle());
	await h.until("mover's notice", () => noticesOf("mover").length === 1 && h.idle(), 30_000);
	// Reports that arrive after the user stopped the reply wait; the user can hand them over.
	await h.prompt(call("Agent", { prompt: "!sleep 2; echo held-back", name: "late" }), "h-23");
	await h.until("late started", () => /Started late/.test(lastTool()?.output ?? "") && h.idle());
	await h.client.request("sessions.abort", { sessionId: hid });
	await h.until("late's note", () => noticesOf("late").length === 1, 30_000);
	await new Promise((resolve) => setTimeout(resolve, 600));
	const heldRecord = recordOf("late")?.delivery;
	const quietAnswers = answersBefore();
	const { delivered } = await h.client.request("subagents.deliver", { sessionId: hid });
	await h.until("answer after deliver", () => answersBefore() === quietAnswers + 1 && h.idle());
	check(
		"子代理：前台的可以转到后台；用户停止后到达的报告先留着，可以手动交给模型",
		moved === 1 &&
			(noticesOf("mover")[0]!.text ?? "").includes("moved-on") &&
			heldRecord === "held" &&
			delivered === 1 &&
			recordOf("late")?.delivery === "delivered",
		short(`${noticesOf("mover")[0]?.text} | ${heldRecord}`),
	);
	// The user starts one from the composer with @type, and reaches it again with @name.
	const startNotices = () =>
		h.state.items.filter((item) => item.kind === "notice" && item.subagent?.event === "started").length;
	const mentioned = await h.client.request("subagents.mention", {
		sessionId: hid,
		clientMessageId: "m-1",
		target: "general-purpose",
		text: "@general-purpose !echo mentioned-task",
	});
	const mentionedAgain = await h.client.request("subagents.mention", {
		sessionId: hid,
		clientMessageId: "m-1",
		target: "general-purpose",
		text: "@general-purpose !echo mentioned-task",
	});
	const byUser = () => h.state.subagents?.find((record) => record.id === mentioned.subagentId);
	await h.until("mention's notice", () => noticesOf(byUser()?.handle ?? "?").length === 1 && h.idle(), 30_000);
	const followUp = await h.client.request("subagents.mention", {
		sessionId: hid,
		clientMessageId: "m-2",
		target: byUser()!.handle,
		text: "!echo mentioned-again",
	});
	await h.until("second notice", () => noticesOf(byUser()!.handle).length === 2 && h.idle(), 30_000);
	check(
		"子代理：用户用 @类型 直接启动（同一条消息只启动一个），用 @名称 接着说",
		mentioned.disposition === "started" &&
			mentionedAgain.subagentId === mentioned.subagentId &&
			byUser()?.origin === "mention" &&
			startNotices() === 1 &&
			(noticesOf(byUser()!.handle)[0]!.text ?? "").includes("mentioned-task") &&
			followUp.disposition === "resumed" &&
			(noticesOf(byUser()!.handle)[1]!.text ?? "").includes("mentioned-again"),
		short(`${byUser()?.handle} ${mentioned.disposition} ${followUp.disposition}`),
	);

	// A round has a number of turns: at the limit it is told to stop and report.
	await h.prompt(call("Agent", { prompt: "!sleep 3; echo slow-work", name: "capped", max_turns: 1 }), "h-24");
	await h.until("capped's notice", () => noticesOf("capped").length === 1 && h.idle(), 30_000);
	check(
		"子代理：到轮数上限时被要求收尾并回报",
		recordOf("capped")?.maxTurns === 1 &&
			(recordOf("capped")?.notes ?? []).some((note) => note.includes("turn limit")) &&
			recordOf("worker")?.maxTurns === 60 &&
			(recordOf("worker")?.notes ?? []).length === 0,
		short(JSON.stringify([recordOf("capped")?.notes, recordOf("capped")?.turns])),
	);
	// One that goes on past the limit regardless is stopped, and the session is told.
	await h.prompt(call("Agent", { prompt: "??loop", name: "runaway", max_turns: 2 }), "h-25");
	await h.until("runaway's notice", () => noticesOf("runaway").length === 1 && h.idle(), 60_000);
	check(
		"子代理：超过轮数上限仍不停的会被强制停止，并通知父会话",
		recordOf("runaway")?.status === "stopped" &&
			(recordOf("runaway")?.notes ?? []).some((note) => note.startsWith("Stopped at the turn limit")) &&
			(recordOf("runaway")?.turns ?? 0) >= 5 &&
			(recordOf("runaway")?.turns ?? 99) <= 8 &&
			/runaway .*stopped/.test(noticesOf("runaway")[0]!.title),
		short(JSON.stringify([recordOf("runaway")?.status, recordOf("runaway")?.turns, recordOf("runaway")?.notes])),
	);
	// Asked for where there is no repository: it works in the project's folder, and the model is told so.
	await h.prompt(call("Agent", { prompt: "!echo plain", name: "plain", isolation: "worktree" }), "h-26");
	await h.until("plain's notice", () => noticesOf("plain").length === 1 && h.idle(), 30_000);
	const plainStart = Object.values(h.state.tools).findLast((tool) => /Started plain/.test(tool.output ?? ""));
	check(
		"子代理：不是 git 仓库时 isolation worktree 退回项目目录，并告诉模型",
		(plainStart?.output ?? "").includes("No worktree of its own (this folder is not in a git repository") &&
			(recordOf("plain")?.notes ?? []).some((note) => note.startsWith("No worktree of its own")) &&
			recordOf("plain")?.status === "completed",
		short(plainStart?.output ?? ""),
	);

	// A worktree of its own: what it changes is on a branch, not in the project's folder; one left unchanged is removed.
	const repo = realpathSync(mkdtempSync(join(tmpdir(), "argonium-verify-repo-")));
	const inRepo = (...args: string[]) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
	inRepo("init", "--quiet");
	inRepo("config", "user.email", "verify@example.com");
	inRepo("config", "user.name", "verify");
	writeFileSync(join(repo, "base.txt"), "base\n");
	inRepo("add", ".");
	inRepo("commit", "--quiet", "-m", "base");
	const w = new Mirror("w");
	await w.create(repo);
	await w.client.request("sessions.setPermissionMode", { sessionId: w.state.sessionId, mode: "full-access" });
	const lastOf = () => Object.values(w.state.tools).at(-1);
	await w.prompt(
		call("Agent", {
			prompt: "!echo isolated > made.txt; pwd",
			name: "maker",
			isolation: "worktree",
			run_in_background: false,
		}),
		"w-1",
	);
	await w.until("maker done", () => /maker .*completed/.test(lastOf()?.output ?? "") && w.idle(), 30_000);
	const makerOut = lastOf()?.output ?? "";
	const maker = w.state.subagents?.find((record) => record.handle === "maker");
	const makerTree = join(repo, ".argonium", "worktrees", `maker-${maker?.id}`);
	await w.prompt(
		call("Agent", { prompt: "!cat base.txt", name: "looker", isolation: "worktree", run_in_background: false }),
		"w-2",
	);
	await w.until("looker done", () => /looker .*completed/.test(lastOf()?.output ?? "") && w.idle(), 30_000);
	const lookerOut = lastOf()?.output ?? "";
	const looker = w.state.subagents?.find((record) => record.handle === "looker");
	check(
		"子代理：isolation worktree 在自己的工作树里改文件，改动留在分支上；没有改动的工作树会被清掉",
		makerOut.includes(`Its changes are in the worktree ${makerTree}, on branch argonium/maker-${maker?.id}`) &&
			makerOut.includes("1 file changed and not committed") &&
			(maker?.notes ?? []).some((note) => note.startsWith("Works in its own worktree")) &&
			existsSync(join(makerTree, "made.txt")) &&
			!existsSync(join(repo, "made.txt")) &&
			inRepo("status", "--porcelain") === "" &&
			lookerOut.includes("It changed nothing in its worktree, which was removed.") &&
			lookerOut.includes("base") &&
			!existsSync(join(repo, ".argonium", "worktrees", `looker-${looker?.id}`)) &&
			inRepo("branch", "--list", "argonium/*").split("\n").length === 1,
		short(makerOut.replace(/\n/g, " | ")),
	);
	w.client.close();
	done = answersBefore();

	// ---- background jobs ----
	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "full-access" });
	const toolOutputs = () => Object.values(h.state.tools).map((tool) => tool.output ?? "");
	const jobIdIn = (pattern: RegExp) =>
		toolOutputs()
			.map((output) => pattern.exec(output)?.[1])
			.findLast(Boolean);
	const jobNotices = () =>
		h.state.items.flatMap((item) => (item.kind === "notice" && /background job/.test(item.title) ? [item] : []));

	await h.prompt(
		call("bash", { command: "echo up; sleep 2; echo built", run_in_background: true, wake_on_completion: true }),
		"h-job-1",
	);
	await h.until("background start", () => jobIdIn(/running in the background as job (\w+)/) !== undefined);
	const firstJob = jobIdIn(/running in the background as job (\w+)/)!;
	const listedWhileRunning = (h.state.processes ?? []).map((process) => process.command).join("|");
	await h.until("end notice", () => jobNotices().some((notice) => notice.title.includes(firstJob)) && h.idle(), 20_000);
	const listedAfterEnd = h.state.processes?.length ?? 0;
	const ended = jobNotices().find((notice) => notice.title.includes(firstJob))!;
	const afterNotice = h.state.items.slice(h.state.items.indexOf(ended) + 1);
	check(
		"后台命令：明确要求唤醒时，结束后通知会话并让模型继续",
		/exit code: 0/.test(ended.title) &&
			(ended.text ?? "").includes("built") &&
			afterNotice.some((item) => item.kind === "assistant") &&
			listedWhileRunning === "echo up; sleep 2; echo built" &&
			listedAfterEnd === 0,
		short(`${ended.title} | ${ended.text}`),
	);

	await h.prompt(call("bash", { command: "echo slow; sleep 3; echo late; exit 7", timeout: 1 }), "h-job-2");
	const yielded = /still running after \d+s; job (\w+)/;
	await h.until("yield", () => !!jobIdIn(yielded) && h.idle());
	const promoted = jobIdIn(yielded)!;
	const promotedOutput = toolOutputs().at(-1)!;
	const answersAtYield = answersBefore();
	await h.until(
		"yielded command's exit",
		() => !!h.state.jobs?.some((job) => job.id === promoted && job.exitCode === 7) && h.idle(),
		20_000,
	);
	const didNotWake = answersBefore() === answersAtYield;
	await h.prompt(call("job_output", { job_id: promoted }), "h-job-3");
	await h.until("job output", () => !!toolOutputs().at(-1)?.includes("late") && h.idle(), 20_000);
	const collected = toolOutputs().at(-1)!;
	await h.prompt(call("job_output", { job_id: promoted }), "h-job-3-again");
	await h.until("already collected", () => toolOutputs().at(-1) === "[exit code: 7]" && h.idle(), 20_000);
	check(
		"前台等待到期：进程继续，失败也不唤醒；job_output 只领取一次剩余输出，退出码可复查",
		didNotWake &&
			!jobNotices().some((notice) => notice.title.includes(promoted)) &&
			promotedOutput.includes("slow") &&
			!promotedOutput.includes("late") &&
			!collected.includes("slow") &&
			collected.includes("[exit code: 7]"),
		short(`${promotedOutput} | ${collected}`),
	);

	await h.until("idle", () => h.idle(), 20_000);
	await h.prompt(call("bash", { command: "sleep 60", run_in_background: true }), "h-job-4");
	await h.until("second background start", () => {
		const id = jobIdIn(/running in the background as job (\w+)/);
		return id !== undefined && id !== firstJob;
	});
	const doomed = jobIdIn(/running in the background as job (\w+)/)!;
	await h.until("idle", () => h.idle());
	await h.prompt(call("job_kill", { job_id: doomed }), "h-job-5");
	await h.until("killed", () => toolOutputs().some((output) => output.includes(`[job ${doomed} stopped]`)));
	await h.until("idle", () => h.idle());
	await new Promise((resolve) => setTimeout(resolve, 500));
	check(
		"job_kill 停止后台任务，模型自己停掉的任务不再另行通知",
		!jobNotices().some((notice) => notice.title.includes(doomed)),
		`${jobNotices().length} notices`,
	);

	// Stopped from a client: the model is told, not set off.
	await h.until("idle", () => h.idle());
	await h.prompt(call("bash", { command: "sleep 60", run_in_background: true }), "h-job-6");
	await h.until("listed", () => h.state.processes?.length === 1 && h.idle());
	const answersAtStop = answersBefore();
	const stopped = h.state.processes![0]!;
	await h.client.request("sessions.stopProcess", { sessionId: hid, processId: stopped.id });
	await h.until("stop notice", () => jobNotices().some((notice) => /stopped by the user/.test(notice.title)));
	await new Promise((resolve) => setTimeout(resolve, 800));
	check(
		"进程条：运行中的后台任务列在会话里，用户可以停止；停止后只记一条提示，不唤醒模型",
		stopped.command === "sleep 60" &&
			(h.state.processes?.length ?? 0) === 0 &&
			h.idle() &&
			answersBefore() === answersAtStop,
		short(jobNotices().at(-1)!.title),
	);

	// The user stops a reply: what ends in the background afterwards is noted, and waits for the user's next message.
	await h.prompt(call("bash", { command: "sleep 2; echo after-the-stop", run_in_background: true }), "h-job-7");
	await h.until("started", () => h.state.processes?.length === 1 && h.idle());
	await h.prompt(call("bash", { command: "sleep 30" }), "h-job-8");
	await h.until("waiting on a command", () => Object.values(h.state.tools).at(-1)?.status === "running");
	await h.client.request("sessions.abort", { sessionId: hid });
	await h.until("quiet notice", () => (jobNotices().at(-1)?.text ?? "").includes("after-the-stop"), 20_000);
	await h.until("idle", () => h.idle());
	const quietNotice = jobNotices().at(-1)!;
	await new Promise((resolve) => setTimeout(resolve, 800));
	const silent = h.idle() && h.state.items.at(-1) === quietNotice;
	await h.prompt("carry on", "h-job-9");
	await h.until("answer", () => h.idle() && h.state.items.at(-1)?.kind === "assistant");
	check(
		"中止规则：用户停止回复后，后台任务继续，结束时只记提示不自动续跑；用户再发消息后恢复",
		silent && (h.state.processes?.length ?? 0) === 0,
		short(`${quietNotice.title} | last ${h.state.items.at(-1)?.kind}`),
	);

	// ---- scripts (code mode) ----
	const scriptOutput = (marker: string) => toolOutputs().findLast((output) => output.includes(marker));
	const nestedUnder = (parent: string) =>
		Object.values(h.state.tools).filter((tool) => tool.parentToolCallId === parent);
	const scriptCall = (marker: string) =>
		Object.values(h.state.tools).findLast((tool) => tool.name === "codemode" && (tool.output ?? "").includes(marker));
	await h.until("idle", () => h.idle());
	await h.prompt(call("codemode", { code: 'return "off-" + "marker";' }), "h-cm-0");
	await h.until("scriptRefused", () => h.idle() && Object.values(h.state.tools).at(-1)?.name === "codemode");
	const scriptRefused = Object.values(h.state.tools).at(-1)!;
	await h.client.request("settings.update", { argon: { codemode: true } });
	await h.prompt(
		call("codemode", {
			code: [
				'const a = await tools.bash({ command: "echo one" });',
				'const b = await tools.bash({ command: "exit 3" });',
				'await tools.write({ path: "from-script.txt", content: "written by a script" });',
				'await tools.edit({ path: "from-script.txt", edits: [{ oldText: "written", newText: "edited" }] });',
				'return "cm1:" + a.output.split("\\n")[0] + "|" + b.exitCode;',
			].join("\n"),
		}),
		"h-cm-1",
	);
	await h.until("script result", () => scriptOutput("cm1:") !== undefined && h.idle(), 30_000);
	const ran = scriptCall("cm1:")!;
	check(
		"脚本：默认关闭；开启后脚本调用工具，命令失败时拿到退出码，嵌套调用可见",
		scriptRefused.status === "error" &&
			!(scriptRefused.output ?? "").includes("off-marker") &&
			(ran.output ?? "").includes("cm1:one|3") &&
			existsSync(join(home, "from-script.txt")) &&
			nestedUnder(ran.toolCallId)
				.map((tool) => tool.name)
				.join(",") === "bash,bash,write,edit",
		short(`${scriptRefused.output} | ${ran.output} | ${nestedUnder(ran.toolCallId).length} nested`),
	);

	const [, , nestedWrite, nestedEdit] = nestedUnder(ran.toolCallId);
	check(
		"脚本内的 write 和 edit 都有差异，只有 edit 可撤销",
		!!nestedWrite?.diffs?.[0]?.diff && !nestedWrite.diffs[0].undoId && !!nestedEdit?.diffs?.[0]?.undoId,
	);

	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "workspace-write" });
	await h.prompt(
		call("codemode", {
			code: [
				'const listed = await tools.bash({ command: "ls from-script.txt" });',
				'const made = await tools.bash({ command: "touch asked-first.txt" });',
				'return "cm2:" + listed.output.split("\\n")[0] + "|" + made.exitCode;',
			].join("\n"),
		}),
		"h-cm-2",
	);
	await h.until("nested approval", () => h.state.pendingInteractions.length === 1);
	const nestedAsk = h.state.pendingInteractions[0]!;
	const beforeAnswer = existsSync(join(home, "asked-first.txt"));
	await h.respond("allow");
	await h.until("script after approval", () => scriptOutput("cm2:") !== undefined && h.idle(), 30_000);
	check(
		"脚本没有自己的权限：它的每次调用照常过审批，批准后脚本继续",
		nestedAsk.kind === "tool_approval" &&
			nestedAsk.toolName === "bash" &&
			!beforeAnswer &&
			existsSync(join(home, "asked-first.txt")) &&
			(scriptOutput("cm2:") ?? "").includes("cm2:from-script.txt|0"),
		short(scriptOutput("cm2:") ?? ""),
	);

	await h.client.request("sessions.setPermissionMode", { sessionId: hid, mode: "full-access" });
	const noticesBefore = jobNotices().length;
	await h.prompt(
		call("codemode", {
			code: [
				'const job = await tools.bash({ command: "sleep 2; echo from-script-job", run_in_background: true });',
				'return "cm3:" + job.background + ":" + job.jobId + ":" + job.completion;',
			].join("\n"),
		}),
		"h-cm-3",
	);
	await h.until("script returned", () => scriptOutput("cm3:true:") !== undefined);
	const scriptJob = /cm3:true:(\w+)/.exec(scriptOutput("cm3:true:")!)![1]!;
	await h.until(
		"script job's end",
		() => jobNotices().some((notice) => notice.title.includes(scriptJob)) && h.idle(),
		20_000,
	);
	check(
		"脚本启动的后台任务归会话所有：脚本结束后任务继续，结果记入历史但不另起回复",
		jobNotices().length === noticesBefore + 1 &&
			!!scriptOutput(`cm3:true:${scriptJob}:steer`) &&
			!h.state.items.slice(h.state.items.indexOf(jobNotices().at(-1)!) + 1).some((item) => item.kind === "assistant") &&
			(jobNotices().at(-1)!.text ?? "").includes("from-script-job"),
		short(`${jobNotices().at(-1)!.title}`),
	);
	await h.client.request("settings.update", { argon: { codemode: false } });

	const tools = await h.client.request("tools.status", {});
	check(
		"搜索工具状态可查询",
		tools.status.tools.length === 2,
		tools.status.tools.map((tool) => `${tool.tool}:${tool.state}`).join(" "),
	);

	const proposal = new Mirror("proposal");
	await proposal.create(home);
	const proposalId = proposal.state.sessionId;
	await proposal.client.request("sessions.setPlanMode", { sessionId: proposalId, active: true });
	await proposal.until("plan path", () => !!proposal.state.planMode?.active);
	const proposalPath = proposal.state.planMode!.planPath;
	writeFileSync(proposalPath, "Version A");
	await proposal.prompt(call("exit_plan_mode", {}), "proposal-1");
	await proposal.until("waiting on version A", () => !!proposal.state.pendingInteractions.length);
	proposal.client.close();
	h.client.close();
	f.client.close();
	g.client.close();
	a.client.close();
	await killGateway();
	writeFileSync(proposalPath, "Version B");

	// ---- a subagent outlives the gateway ----
	await startGateway();
	const recovered = new Mirror("recovered-proposal");
	await recovered.open(proposal.state.sessionPath!);
	await recovered.until("restored plan", () => !!recovered.state.pendingInteractions.length);
	const restoredPlan = recovered.state.pendingInteractions[0]!;
	const approvedOld = await recovered.client
		.request("interactions.respond", {
			sessionId: proposalId,
			interactionId: restoredPlan.id,
			response: { plan: "implement_fresh" },
		})
		.then(
			() => true,
			() => false,
		);
	check(
		"重启后还原提交的计划，拒绝以新版本代替原版本",
		restoredPlan.kind === "plan_approval" && restoredPlan.plan === "Version A" && !approvedOld,
	);
	if (!approvedOld) {
		await recovered.client.request("interactions.respond", {
			sessionId: proposalId,
			interactionId: restoredPlan.id,
			response: { plan: "revise" },
		});
		await settled(recovered, 2);
	}
	recovered.client.close();
	const history = new Mirror("history");
	await history.open(h.state.sessionPath!);
	const replay = history.state.tools[nestedEdit!.toolCallId]?.diffs?.[0];
	check(
		"重启后脚本内的 edit 仍可审阅，撤销记录已释放",
		!!replay && replay.diff === nestedEdit?.diffs?.[0]?.diff && !replay.undoId,
	);
	history.client.close();
	let r = new Mirror("r");
	await r.create(home);
	const rPath = r.state.sessionPath;
	await r.client.request("sessions.setPermissionMode", { sessionId: r.state.sessionId, mode: "full-access" });
	await r.prompt(call("Agent", { prompt: "!sleep 2; echo survived", name: "survivor" }), "r-1");
	await r.until("survivor running", () => r.state.subagents?.[0]?.status === "running" && r.idle());
	await new Promise((resolve) => setTimeout(resolve, 600));
	await killGateway();
	r.client.close();
	await startGateway();
	r = new Mirror("r");
	await r.open(rPath!);
	await r.until("survivor ended", () => r.state.subagents?.[0]?.status !== "running", 40_000);
	await r.until(
		"survivor's notice",
		() => r.state.items.some((item) => item.kind === "notice" && /^\[subagent survivor/.test(item.title)) && r.idle(),
		40_000,
	);
	check(
		"子代理：网关被杀后重启，后台子代理接着跑完并照常回报",
		r.state.subagents?.[0]?.status === "completed" &&
			r.state.items.filter((item) => item.kind === "notice" && /^\[subagent survivor/.test(item.title)).length === 1,
		short(JSON.stringify(r.state.subagents?.[0]).slice(0, 200)),
	);
	r.client.close();
	await killGateway();

	if (process.platform !== "win32") {
		await verifyExternal();
		await verifyJobs();
	}

	// ---- sandbox (where this machine has one) ----
	await startGateway({ ARGONIUM_SANDBOX: "auto" });
	const s = new Mirror("s");
	const environment = await new Promise<EnvironmentInfo>((resolve) => {
		s.client.onConnectionChange((state) => {
			if (state.status === "connected") resolve(state.environment);
		});
		void s.client.request("sessions.list", {}).catch(() => {});
	});
	if (!environment.sandbox.supported) {
		console.log(`SKIP  沙箱检查：${environment.sandbox.reason}`);
	} else {
		const project = mkdtempSync(join(tmpdir(), "argonium-verify-project-"));
		const outside = outsideWorkspace(project, home);
		try {
			const scopeClient = new Mirror("shared-scope-escape");
			await scopeClient.create(project);
			const escapeId = scopeClient.state.sessionId;
			const saved = (await scopeClient.client.request("settings.get", {})).argon.permissions;
			await scopeClient.client.request("settings.update", {
				argon: { permissions: { ...saved, rules: [...saved.rules, { tool: "bash", command: "echo shared" }] } },
			});
			await scopeClient.prompt(call("bash", { command: "echo shared host", unsandboxed: true }), "shared-host");
			await scopeClient.until(
				"shared rules do not bypass sandbox",
				() => scopeClient.state.pendingInteractions.length === 1,
			);
			const rejected = await scopeClient.client
				.request("interactions.respond", {
					sessionId: escapeId,
					interactionId: scopeClient.state.pendingInteractions[0]!.id,
					response: { decision: "allow_project" },
				})
				.then(
					() => false,
					() => true,
				);
			check(
				"网关规则不能授权出沙箱，出沙箱请求不能保存为项目规则",
				rejected && scopeClient.state.pendingInteractions.length === 1,
			);
			await scopeClient.respond("deny");
			await settled(scopeClient, 2);
			await scopeClient.client.request("settings.update", { argon: { permissions: saved } });
			scopeClient.client.close();
			await s.create(project);
			const outputs = () => Object.values(s.state.tools).map((tool) => tool.output ?? "");
			await s.prompt(call("bash", { command: "echo in > in.txt && cat in.txt" }), "s-1");
			await settled(s, 2);
			await s.prompt(call("bash", { command: `echo out > ${shellPath(join(outside, "escaped.txt"))}` }), "s-2");
			await settled(s, 4);
			check(
				"沙箱：项目内的命令不询问直接执行，写项目外被系统拦下并提示模型",
				existsSync(join(project, "in.txt")) &&
					!existsSync(join(outside, "escaped.txt")) &&
					/\[sandbox: /.test(outputs().at(-1) ?? "") &&
					s.state.pendingInteractions.length === 0,
				short(outputs().at(-1) ?? ""),
			);

			await s.prompt(
				call("bash", {
					command: `echo out > ${shellPath(join(outside, "allowed.txt"))}`,
					unsandboxed: true,
					justification: "The file belongs outside the project.",
				}),
				"s-3",
			);
			await s.until("escalation", () => s.state.pendingInteractions.length === 1);
			const asked = s.state.pendingInteractions[0]!;
			await s.respond("allow");
			await settled(s, 6);
			check(
				"沙箱：模型申请出沙箱时询问用户并带上理由，批准后才在沙箱外执行",
				asked.kind === "tool_approval" &&
					asked.unsandboxed === true &&
					asked.justification === "The file belongs outside the project." &&
					existsSync(join(outside, "allowed.txt")),
				short(JSON.stringify(asked).slice(0, 200)),
			);

			await s.prompt(call("read", { path: join(home, "settings.json") }), "s-4");
			await settled(s, 8);
			await s.prompt(call("bash", { command: `ls ${home}` }), "s-5");
			await settled(s, 10);
			check(
				"沙箱：网关自己的数据目录，文件工具和命令都读不到",
				// Seatbelt refuses the listing; Bubblewrap shows an empty folder in its place.
				/protected/.test(outputs().at(-2) ?? "") &&
					/\[exit code: \d+\]/.test(outputs().at(-1) ?? "") &&
					!/argonium\.sqlite/.test(outputs().at(-1) ?? ""),
				short(`${outputs().at(-2)} | ${outputs().at(-1)}`),
			);
			const sessionId = s.state.sessionId;
			await s.client.request("sessions.setPermissionMode", { sessionId, mode: "full-access" });
			await s.client.request("sessions.setPlanMode", { sessionId, active: true });
			await s.until("planning in sandbox", () => !!s.state.planMode?.active);
			const path = s.state.planMode!.planPath;
			await s.prompt(call("write", { path, content: "# Test plan" }), "plan-write");
			await settled(s, 12);
			await s.prompt(call("read", { path }), "plan-read");
			await settled(s, 14);
			await s.prompt(call("bash", { command: "ls", unsandboxed: true }), "plan-escalate");
			await settled(s, 16);
			await s.prompt(call("bash", { command: `ls ${home}` }), "plan-protected");
			await settled(s, 18);
			check(
				"规划中的完全访问会话能读写自身计划，拒绝出沙箱，保护网关目录",
				/Test plan/.test(outputs().at(-3) ?? "") &&
					/does not permit/.test(outputs().at(-2) ?? "") &&
					/\[exit code: \d+\]/.test(outputs().at(-1) ?? "") &&
					!/argonium\.sqlite/.test(outputs().at(-1) ?? ""),
				short(outputs().slice(-3).join(" | ")),
			);
			if (environment.sandbox.readOnlyShell) {
				await s.client.request("sessions.setPlanMode", { sessionId: s.state.sessionId, active: false });
				await s.client.request("sessions.setPermissionMode", { sessionId: s.state.sessionId, mode: "read-only" });
				await s.prompt("!cat in.txt", "ro-read");
				await settled(s, 20);
				await s.prompt("!echo blocked > blocked.txt", "ro-write");
				await settled(s, 22);
				await s.prompt(call("bash", { command: "echo no > blocked.txt", unsandboxed: true }), "ro-out");
				await settled(s, 24);
				check(
					"只读保留 Bash，工作区写入与出沙箱申请均被拒绝",
					outputs().at(-3)?.includes("[exit code: 0]") === true &&
						!existsSync(join(project, "blocked.txt")) &&
						outputs().at(-1)?.includes("cannot run outside") === true &&
						!s.state.pendingInteractions.length,
					short(outputs().slice(-3).join(" | ")),
				);
			}
		} finally {
			rmSync(outside, { recursive: true, force: true });
			rmSync(project, { recursive: true, force: true });
		}
	}
	s.client.close();
	await killGateway();
}

try {
	await main();
} catch (error) {
	check("脚本未跑完", false, error instanceof Error ? error.message : String(error));
	gateway?.kill("SIGKILL");
} finally {
	rmSync(home, { recursive: true, force: true });
	rmSync(approvalDir, { recursive: true, force: true });
}
const failed = results.filter(([, ok]) => !ok).length;
console.log(`\n${results.length - failed}/${results.length} 通过`);
process.exit(failed ? 1 : 0);
