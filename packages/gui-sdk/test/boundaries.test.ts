import { readdirSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, relative, resolve, sep } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";

const packages = resolve(import.meta.dirname, "../..");
function allowed(from: string, spec: string) {
	const [workspace, , plugin] = from.split("/");
	if (isBuiltin(spec) || /^(electron|@earendil-works|@argon\/backend)(\/|$)/.test(spec)) return false;
	if (spec.startsWith("@/")) spec = resolve(packages, "web/src", spec.slice(2));
	const local = spec.startsWith(".") || spec.startsWith("/");
	const dest = local
		? relative(packages, resolve(packages, dirname(from), spec))
				.split(sep)
				.join("/")
		: spec;
	if (workspace === "web") {
		if (dest.startsWith("backend/")) return false;
		if (dest.startsWith("gui-plugins/") || spec.startsWith("@argonium/gui-plugins"))
			return from === "web/src/gui/definitions.ts" && spec === "@argonium/gui-plugins";
		return true;
	}
	if (!local) {
		if (spec === "react") return true;
		return (
			workspace === "gui-plugins" &&
			["@argonium/gui-sdk", "@argonium/gui-sdk/builtin", "lucide-react", "cn"].includes(spec)
		);
	}
	if (!dest.startsWith(`${workspace}/src/`)) return false;
	if (workspace === "gui-sdk") return !dest.startsWith("gui-sdk/src/builtin") || from === "gui-sdk/src/builtin.ts";
	return (
		plugin === "catalog.ts" ||
		dest.startsWith("gui-plugins/src/common/") ||
		dest.startsWith(`gui-plugins/src/${plugin}/`)
	);
}

it("keeps the SDK host-free and GUI plugins independent of web and each other", () => {
	const violations: string[] = [];
	for (const area of ["web/src", "gui-sdk/src", "gui-plugins/src"]) {
		for (const path of readdirSync(resolve(packages, area), { recursive: true, encoding: "utf8" })) {
			if (!/\.tsx?$/.test(path) || path.includes(".test.")) continue;
			const from = `${area}/${path.split(sep).join("/")}`;
			const source = readFileSync(resolve(packages, from), "utf8");
			for (const { fileName } of ts.preProcessFile(source, true, true).importedFiles) {
				if (!allowed(from, fileName)) violations.push(`${from} -> ${fileName}`);
			}
		}
	}
	expect(violations).toEqual([]);
});

it("allows shared helpers without letting them import plugins, the catalog or web", () => {
	const helper = "gui-plugins/src/common/report-error.ts";
	expect(allowed("gui-plugins/src/goal/index.tsx", "../common/report-error.ts")).toBe(true);
	expect(allowed(helper, "@argonium/gui-sdk")).toBe(true);
	for (const spec of [
		"../goal/index.tsx",
		"../catalog.ts",
		"@argonium/gui-plugins",
		"@/stores/app",
		"../../../web/src/lib",
	])
		expect(allowed(helper, spec)).toBe(false);
});

it("rejects aliases, deep paths, node modules and private re-exports", () => {
	for (const spec of [
		"@/stores/app",
		"@argonium/web",
		"@argonium/gui-plugins",
		"../../other",
		"../../../web/src/lib",
		"../files/index",
		"node:fs",
		"electron",
		"@earendil-works/pi-ai",
	])
		expect(allowed("gui-plugins/src/todo/index.ts", spec)).toBe(false);
	expect(allowed("gui-sdk/src/index.ts", "./builtin.ts")).toBe(false);
	expect(allowed("web/src/components/A.tsx", "@/../../gui-plugins/src/catalog.ts")).toBe(false);
	expect(allowed("web/src/gui/foo.ts", "@argonium/gui-plugins")).toBe(false);
	expect(allowed("web/src/gui/foo.ts", "../../../backend/src/server.ts")).toBe(false);
});
