import { defineTool } from "@earendil-works/pi-durable";
import { obj, str } from "@earendil-works/pi-schema";
import { APPLY_PATCH_LARK } from "./apply-patch-grammar.ts";
import { approvalFileVersion, displayDiff } from "./diffs.ts";
import type { EditUndo } from "./edit-undo.ts";
import { FILE_VERSIONS } from "./file-operations.ts";
import { applyPlan, PATCH, type PatchPlan, patchOperation, planPatch } from "./patch.ts";

export function patchDiffs(plan: PatchPlan) {
	return plan.map(({ hunk, before, after }) => ({
		path: hunk.path,
		diff: displayDiff(before.replace(/\r\n/g, "\n"), after.replace(/\r\n/g, "\n")),
	}));
}

export function createPatchTool(cwdOf: (id: unknown) => string, edits: EditUndo) {
	return defineTool({
		name: PATCH,
		executionMode: "sequential",
		description: [
			"Apply one or more text file changes. Pass the entire patch as input.",
			"Use one header per file: *** Add File: path (prefix each line with +), *** Delete File: path, or *** Update File: path.",
			"For a rename put *** Move to: new_path directly after the Update header. New files and move destinations must not already exist.",
			"Use @@ without line numbers, a leading space for context, - for removals and + for additions. Example:",
			"*** Begin Patch\n*** Update File: example.ts\n@@\n-old\n+new\n*** End Patch",
		].join("\n"),
		parameters: obj({ input: str({ minLength: 1, description: "Complete *** Begin Patch ... *** End Patch text." }) }),
		constrainedSampling: { type: "grammar", variants: { openai_lark: APPLY_PATCH_LARK } },
		async execute(args, api, ctx) {
			const cwd = cwdOf(api.conversationId);
			const versions = await api.memo<string[]>(FILE_VERSIONS, ctx);
			const { paths } = patchOperation(args, cwd);
			const check = () => {
				ctx.abortSignal?.throwIfAborted();
				if (
					!versions ||
					versions.length !== paths.length ||
					paths.some((path, i) => approvalFileVersion(path) !== versions[i])
				)
					throw new Error("A patch target changed. Read it again before retrying.");
			};
			check();
			const plan = planPatch(args, cwd);
			const diffs = patchDiffs(plan);
			const captures = plan.map(({ hunk, path, dest, before, after }) =>
				hunk.type === "update" && !dest ? edits.capture(cwd, path, before, after) : undefined,
			);
			check();
			const changed = applyPlan(plan);
			for (const [i, save] of captures.entries()) save?.(api.conversationId, api.callId, diffs[i]!, i);
			return { output: [{ type: "text" as const, text: `Applied patch:\n${changed.join("\n")}` }], details: { diffs } };
		},
	});
}
