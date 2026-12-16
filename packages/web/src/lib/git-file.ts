import { AgentClientError } from "@argonium/shared";
import { toast } from "sonner";
import type { FileNavigation } from "@/gui/adapters/file-navigation";
import { t } from "@/i18n";
import { getClient } from "@/stores/app";

/** A historical path might not exist in the working tree. Keep the original binding through the probe. */
export async function openWorkspaceFile(
	files: FileNavigation,
	repoRoot: string,
	repoPath: string,
	verifyExists: boolean,
) {
	if (files.signal.aborted) return;
	try {
		if (verifyExists) await getClient().request("fs.readFile", { target: repoPath, cwd: repoRoot });
		files.open({ target: repoPath, relativeTo: repoRoot });
	} catch (error) {
		if (files.signal.aborted) return;
		if (error instanceof AgentClientError && error.code === "not_found") {
			toast.error(t("git.fileNotInWorkspace"));
		} else {
			toast.error(t("files.error", { error: error instanceof Error ? error.message : String(error) }));
		}
	}
}
