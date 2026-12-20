import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { discoverLocalAgents, type LocalAgent, runExternal } from "./external-agents.ts";

const dirs: string[] = [];
function folder() {
	const dir = mkdtempSync(join(tmpdir(), "argonium-local-"));
	dirs.push(dir);
	return dir;
}
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function fixture(name: string, code: string, transport: "cli" | "acp" = "cli"): LocalAgent {
	return { name, displayName: name, program: process.execPath, args: ["-e", code, "--"], transport };
}
const round = () => ({
	cwd: folder(),
	prompt: "literal $(echo never)\n你好",
	signal: AbortSignal.timeout(5000),
	approve: vi.fn(async () => true),
	activity: vi.fn(),
});

test("only installed binaries in absolute, non-project bin paths are discovered", () => {
	const dir = folder();
	const project = join(dir, "node_modules", ".bin");
	mkdirSync(project, { recursive: true });
	const binary = (dir: string, name: string) =>
		writeFileSync(join(dir, name + (process.platform === "win32" ? ".exe" : "")), "", { mode: 0o755 });
	binary(dir, "codex");
	binary(project, "claude");
	expect(discoverLocalAgents([".", project, dir])).toMatchObject([{ name: "codex", transport: "cli" }]);
	const later = folder();
	binary(later, "codex-acp");
	expect(discoverLocalAgents([dir, later])).toMatchObject([{ name: "codex", transport: "acp" }]);
});

test("Codex gets the task on stdin, returns the last answer, and resumes only the explicit thread", async () => {
	const agent = fixture(
		"codex",
		`
	const send=data=>console.log(JSON.stringify(data));
	console.log("update available");
	console.log("{invalid");
	send({type:"result",is_error:true,result:"foreign event"});
	send({type:"thread.started",thread_id:"child-1"});
	send({type:"item.completed",item:{type:"agent_message",text:"intermediate"}});
	send({type:"item.started",item:{type:"command_execution",command:"hello"}});
	send({type:"item.completed",item:{type:"agent_message",text:JSON.stringify([process.argv.slice(1),require("fs").readFileSync(0,"utf8")])}});
	`,
	);
	const run = round();
	const result = await runExternal(agent, run);
	expect(result).toMatchObject({ sessionId: "child-1", toolUses: 1 });
	expect(JSON.parse(result.report)).toEqual([["-"], run.prompt]);
	expect(run.activity).toHaveBeenCalledWith("hello");
	const next = await runExternal(agent, { ...run, resume: result.sessionId });
	expect(JSON.parse(next.report)[0]).toEqual(["resume", "child-1", "-"]);
});

test("Claude reads the structured final result and reports failed turns", async () => {
	const agent = fixture(
		"claude",
		`
	require("fs").readFileSync(0, "utf8");
	console.log("diagnostic");
	console.log(JSON.stringify({type:"turn.failed"}));
	console.log(JSON.stringify({type:"assistant",message:{content:[{type:"tool_use",name:"Read"}]}}));
	console.log(JSON.stringify({type:"result",subtype:"success",session_id:"cc1",result:process.argv.slice(1).join(" ")}));
	`,
	);
	expect(await runExternal(agent, { ...round(), resume: "cc1" })).toEqual({
		sessionId: "cc1",
		report: "--resume cc1",
		toolUses: 1,
	});
	await expect(
		runExternal(
			fixture(
				"claude",
				`
	require("fs").readFileSync(0, "utf8");
	console.log(JSON.stringify({type:"result",is_error:true,result:"denied"}));
	`,
			),
			round(),
		),
	).rejects.toThrow("denied");
});

const acpAgent = fixture(
	"agy",
	`
const send=data=>console.log(JSON.stringify({jsonrpc:"2.0",...data}));
const update=text=>send({method:"session/update",params:{sessionId:"agy1",update:{sessionUpdate:"agent_message_chunk",content:{type:"text",text}}}});
process.stdin.on("end",()=>setTimeout(()=>require("fs").writeFileSync("flushed","ok"),50));
let task;
require("readline").createInterface({input:process.stdin}).on("line",line=>{
	const {id,method,params,result}=JSON.parse(line);
	if(method==="initialize")send({id,result:{protocolVersion:1,agentCapabilities:{loadSession:true}}});
	if(method==="session/new")send({id,result:{sessionId:"agy1"}});
	if(method==="session/cancel")require("fs").writeFileSync("cancelled",params.sessionId);
	if(method==="session/load"){update("old reply");send({id,result:{}});}
	if(method==="session/prompt"){
		task={id,text:params.prompt[0].text};
		send({id:98,method:"session/request_permission",params:{sessionId:"agy1",toolCall:{toolCallId:"one",title:"Write"},options:[{kind:"reject_once",name:"Deny",optionId:"no"},{kind:"allow_always",name:"Always",optionId:"all"},{kind:"allow_once",name:"Once",optionId:"once"}]}});
	}
	if(id===98 && result){
		update(result.outcome.optionId ?? result.outcome.outcome);
		update(task.text);
		send({id:task.id,result:{stopReason:"end_turn"}});
	}
});
`,
	"acp",
);

test("ACP asks for one-time permission and excludes replayed history when continuing", async () => {
	const run = round();
	const first = await runExternal(acpAgent, run);
	expect(readFileSync(join(run.cwd, "flushed"), "utf8")).toBe("ok");
	expect(first).toMatchObject({ report: `once${run.prompt}`, sessionId: "agy1" });
	expect(run.approve).toHaveBeenCalledTimes(1);
	run.approve.mockResolvedValue(false);
	const second = await runExternal(acpAgent, { ...run, resume: first.sessionId });
	expect(second.report).toBe(`no${run.prompt}`);
});

test("stop sends ACP cancellation before closing stdin", async () => {
	const controller = new AbortController();
	const run = round();
	run.approve.mockImplementation(async () => {
		controller.abort(new Error("stopped"));
		return false;
	});
	await expect(runExternal(acpAgent, { ...run, signal: controller.signal })).rejects.toThrow("stopped");
	expect(readFileSync(join(run.cwd, "cancelled"), "utf8")).toBe("agy1");
});

test("stop terminates an unresponsive process", async () => {
	const controller = new AbortController();
	const pending = runExternal(fixture("codex", "setInterval(()=>{}, 1000)"), { ...round(), signal: controller.signal });
	controller.abort(new Error("stopped"));
	await expect(pending).rejects.toThrow("stopped");
});
