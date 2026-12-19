import type { ToolDisplay } from "@argonium/shared";

type Translate = (key: string, args?: Record<string, string>) => string;
const unsafe = /[\p{Cc}\p{Cf}]/u;

export function actionPurpose(args: unknown): string | undefined {
	const purpose = (args as { description?: unknown } | null)?.description;
	if (typeof purpose === "string" && purpose.trim() && purpose.length <= 100 && !unsafe.test(purpose))
		return purpose.trim();
}

/** Only the model's short purpose can be used as a title. Command and evidence remain separate. */
export function actionTitle(
	display: ToolDisplay,
	args: unknown,
	name: string,
	t: Translate,
	approval = false,
): string | undefined {
	if (display.kind !== "shell" && display.kind !== "script") return;
	const purpose = !approval && actionPurpose(args);
	if (purpose) return purpose;
	const raw = (display.kind === "shell" ? display.command : display.source).trim();
	if (!raw) return name;
	if (!approval && display.kind === "shell") {
		// Match one complete command only. Never describe a pipeline with just its first command.
		const log = /^git log(?: --(?:oneline|follow|stat)| -\d+)*(?: --)? ([\w./-]+)$/u.exec(raw);
		if (log?.[1]) return t("tools.historyOf", { path: log[1] });
		const size = /^wc -l (?:-- )?([\w./-]+)$/u.exec(raw);
		if (size?.[1]) return t("tools.lineCountOf", { path: size[1] });
		if (/^git status(?: --short| -s)?$/.test(raw)) return t("tools.gitStatus");
	}
	const first = raw.split(/\r?\n/, 1)[0] || name;
	return first.length > 80 || raw !== first ? `${Array.from(first).slice(0, 80).join("")}…` : first;
}
