import { expect, it } from "vitest";
import { actionTitle } from "./tool-title";

const t = (key: string, args?: Record<string, string>) => [key, args?.path].filter(Boolean).join(" ");
const command = { kind: "shell" as const, title: "bash", command: "git log --oneline -- index.css" };
it("ignores invalid purposes and never substitutes one for an approval", () => {
	for (const description of [undefined, "", "  ", "line\nbreak", 123, {}, "a".repeat(101), "\u202eabc"]) {
		expect(actionTitle(command, { description }, "bash", t)).toBe("tools.historyOf index.css");
	}
	const args = { description: "追溯文字颜色的变更" };
	expect(actionTitle(command, args, "bash", t)).toBe(args.description);
	expect(actionTitle(command, args, "bash", t, true)).toBe(command.command);
	expect(actionTitle({ ...command, command: "git status && echo x" }, {}, "bash", t)).toBe("git status && echo x");
	expect(actionTitle({ ...command, command: "  " }, {}, "bash", t)).toBe("bash");
	expect(actionTitle({ kind: "file_read", title: "read", path: "a.ts" }, args, "read", t)).toBeUndefined();
	expect(actionTitle({ kind: "script", title: "codemode", source: "run()", language: "js" }, args, "codemode", t)).toBe(
		args.description,
	);
});
