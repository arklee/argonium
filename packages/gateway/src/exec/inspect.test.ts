import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { inspect } from "./inspect.ts";
import { policyFor } from "./policy.ts";

test("file-only discovery works without executing shell syntax or following links outside the workspace", async () => {
	const root = mkdtempSync(join(tmpdir(), "argonium-inspect-"));
	try {
		const cwd = join(root, "project"),
			home = join(cwd, "secret");
		mkdirSync(home, { recursive: true });
		mkdirSync(join(cwd, "src"));
		writeFileSync(join(cwd, "src", "index.ts"), "line one\n$(shell) here");
		writeFileSync(join(home, "token"), "$(shell) private");
		if (process.platform !== "win32") symlinkSync(root, join(cwd, "parent"));
		const policy = policyFor({ mode: "read-only", cwd, home });
		expect(await inspect(policy, "ls")).toBe("src/");
		expect(await inspect(policy, "find", ".", "index")).toBe(join("src", "index.ts"));
		expect(await inspect(policy, "grep", ".", "$(shell)")).toBe(`${join("src", "index.ts")}:2: $(shell) here`);
		await expect(inspect(policy, "ls", "secret")).rejects.toThrow();
		await expect(inspect(policy, "ls", "..")).rejects.toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
