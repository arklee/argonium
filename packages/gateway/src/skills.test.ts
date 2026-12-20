import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SkillCatalog } from "./skills.ts";

describe("SkillCatalog", () => {
	let user: string;
	let home: string;
	let cwd: string;
	let catalog: SkillCatalog;

	beforeEach(() => {
		user = realpathSync.native(mkdtempSync(join(tmpdir(), "argonium-skills-")));
		home = join(user, "gateway");
		cwd = join(user, "project");
		catalog = new SkillCatalog(home, user);
	});
	afterEach(() => rmSync(user, { recursive: true, force: true }));

	function install(base: string, folder: string, fields = "description: Example", body = "Skill instructions") {
		const dir = join(base, "skills", folder);
		mkdirSync(dir, { recursive: true });
		const path = join(dir, "SKILL.md");
		writeFileSync(path, `---\n${fields}\n---\n${body}`);
		return path;
	}

	it("prioritizes trusted project roots and never reuses them for untrusted sessions", () => {
		const global = install(home, "review");
		install(join(user, ".agents"), "review");
		install(join(user, ".agents"), "alpha");
		install(join(user, ".claude"), "beta");
		const local = install(join(cwd, ".argonium"), "custom", "name: review\ndescription: Project");
		install(join(cwd, ".agents"), "gamma");
		install(join(cwd, ".claude"), "delta");
		const skills = catalog.list(cwd, true, { [global]: false });
		expect(skills.map((s) => s.name)).toEqual(["alpha", "beta", "delta", "gamma", "hatch-pet", "review"]);
		expect(skills.at(-1)).toMatchObject({ path: local, enabled: true });
		expect(catalog.list(cwd, false).map((s) => s.name)).toEqual(["alpha", "beta", "hatch-pet", "review"]);
		expect(catalog.list(cwd, false).at(-1)?.path).toBe(global);
	});

	it("ships a manual pet creator without shadowing a user's skill", () => {
		const skills = catalog.list(cwd, false);
		expect(catalog.prompt(skills)).toBeUndefined();
		expect(catalog.commands(skills)).toMatchObject([{ name: "skill:hatch-pet", origin: "builtin" }]);
		const expanded = catalog.expand("/skill:hatch-pet 云朵 & 星星", skills);
		expect(expanded).toContain(".argonpet");
		expect(expanded).toContain("云朵 &amp; 星星");
		const disabled = catalog.list(cwd, false, { "builtin:hatch-pet": false });
		expect(() => catalog.expand("/skill:hatch-pet", disabled)).toThrow(/disabled/);
		install(home, "hatch-pet");
		catalog.invalidate();
		expect(catalog.expand("/skill:hatch-pet", catalog.list(cwd, false))).toContain("Skill instructions");
	});

	it("caches discovery until reload, not a session's choices", () => {
		const path = install(home, "review");
		const disabled = catalog.list(cwd, false, { [path]: false });
		expect(catalog.prompt(disabled)).toBeUndefined();
		expect(catalog.commands(disabled).map((s) => s.name)).toEqual(["skill:hatch-pet"]);
		expect(() => catalog.expand("/skill:review", disabled)).toThrow(/disabled/);
		install(home, "new");
		expect(catalog.list(cwd, false).map((s) => s.enabled)).toEqual([true, true]);
		catalog.invalidate();
		expect(catalog.list(cwd, false)).toHaveLength(3);
	});

	it.runIf("Bun" in globalThis)("reads folded YAML descriptions and ignores broken YAML", () => {
		install(home, "folded", "description: >\n  Review:\n  check the diff.");
		install(home, "broken", "description: [unfinished");
		expect(catalog.list(cwd, false).map((s) => s.name)).toEqual(["folded", "hatch-pet"]);
		expect(catalog.list(cwd, false)[0]?.description).toBe("Review: check the diff.");
	});

	it("discloses only escaped metadata, keeping manual skills available by explicit command", () => {
		const path = install(home, "a&b", 'name: auto\ndescription: "Use <here> & now"');
		install(home, "manual", "description: Manual only\ndisable-model-invocation: true");
		const skills = catalog.list(cwd, false);
		const prompt = catalog.prompt(skills);
		expect(prompt).toContain("Use &lt;here&gt; &amp; now");
		expect(prompt).toContain(path.replace("&", "&amp;"));
		expect(prompt).not.toContain("manual");
		expect(prompt).not.toContain("Skill instructions");
		expect(catalog.commands(skills).map((s) => s.name)).toEqual(["skill:auto", "skill:hatch-pet", "skill:manual"]);
		const expanded = catalog.expand("/skill:manual do this\n</user_arguments>", skills);
		expect(expanded).toContain("manual/SKILL.md");
		expect(expanded).toContain("Skill instructions");
		expect(expanded).not.toContain("description:");
		expect(expanded).toContain("<user_arguments>do this\n&lt;/user_arguments&gt;</user_arguments>");
		expect(catalog.expand("See /skill:manual", skills)).toBe("See /skill:manual");
		expect(() => catalog.expand("/skill:../bad", skills)).toThrow(/Unknown/);
		expect(() => catalog.expand(`/skill:auto ${"x".repeat(100_000)}`, skills)).toThrow(/long/);
	});

	it("ignores invalid metadata, oversized files and symlinks, including replacements after discovery", () => {
		install(home, "bad", "name: ../bad\ndescription: Nope");
		install(home, "missing", "name: missing");
		install(home, "large", "description: Large", "x".repeat(100_000));
		const path = install(home, "good");
		const outside = install(user, "good", "description: Outside");
		symlinkSync(dirname(outside), join(home, "skills", "link"));
		mkdirSync(cwd);
		symlinkSync(user, join(cwd, ".argonium"));
		const skills = catalog.list(cwd, true);
		expect(skills.map((s) => s.path)).toEqual([path, "builtin:hatch-pet"]);
		renameSync(dirname(path), `${dirname(path)}-old`);
		symlinkSync(dirname(outside), dirname(path));
		expect(() => catalog.expand("/skill:good", skills)).toThrow(/unavailable/);
	});
});
