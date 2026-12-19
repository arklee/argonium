import { lstatSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import type { InteractionResponse } from "@argonium/shared";
import { type FileOperation, fileOperation } from "./file-operations.ts";
import type { PlanAnswer } from "./interactive-tools.ts";
import { readOnlyCommand, type ToolCallCheck, wantsOut } from "./permissions.ts";
import { RequestError } from "./server.ts";

/** The exception to the gateway home restriction is one ordinary file in its own plans directory. */
function regularPlan(path: string): boolean {
	try {
		const dir = lstatSync(dirname(path), { throwIfNoEntry: false });
		const file = lstatSync(path, { throwIfNoEntry: false });
		return !!dir?.isDirectory() && (!file || (file.isFile() && file.nlink === 1));
	} catch {
		return false;
	}
}

export function readPlan(path: string): string | undefined {
	if (!regularPlan(path)) return;
	try {
		return readFileSync(path, "utf8");
	} catch {
		return;
	}
}

/** No file exception for read-only workers. Recheck this even when a parked approval resumes. */
export function planModeVerdict(call: ToolCallCheck, cwd: string, planPath: string): string | undefined {
	if (call.name === "job_input") return "Plan Mode does not allow terminal input.";
	const input = (call.arguments ?? {}) as { command?: unknown };
	let operation: FileOperation | undefined;
	try {
		operation = fileOperation(call, cwd);
	} catch (error) {
		return String(error);
	}
	if (operation) {
		if (planPath && operation.planEligible && operation.paths.length === 1 && operation.paths[0] === planPath) {
			return regularPlan(planPath) ? "plan-file" : "The plan must be a regular file, without links.";
		}
		if (operation.kind === "change")
			return `Plan Mode is on: only the plan file (${planPath}) can be changed. Finish the plan and call exit_plan_mode.`;
	}
	if (call.name === "bash" || call.name === "powershell") {
		if (wantsOut(call)) return "Plan Mode does not permit leaving the sandbox.";
		if (typeof input.command === "string" && readOnlyCommand(input.command)) return;
		return "Plan Mode is on: only simple commands that read (ls, cat, grep, rg, find, git status/diff/log) can run.";
	}
}

/** Treat an outdated proposal as reviewable but never approve different bytes from the ones displayed. */
export function validatePlanResponse(
	item: { plan: string; planPath: string },
	response: InteractionResponse,
): PlanAnswer {
	if ("cancelled" in response && response.cancelled === true) return { plan: "revise" };
	if (!("plan" in response) || !["implement", "implement_fresh", "revise"].includes(response.plan))
		throw new RequestError("bad_request", "Choose a plan action.");
	if (response.plan === "revise") {
		const { feedback } = response;
		if (feedback !== undefined && (typeof feedback !== "string" || feedback.length > 20000))
			throw new RequestError("bad_request", "Invalid plan feedback.");
		return { plan: "revise", ...(feedback?.trim() ? { feedback: feedback.trim() } : {}) };
	}
	if (readPlan(item.planPath) !== item.plan)
		throw new RequestError("conflict", "The plan changed. Request a revision to review the latest version.");
	return { plan: response.plan };
}
