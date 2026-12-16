import { describe, expect, it } from "vitest";
import { resolveFileIconId } from "./FileIcon";

describe("resolveFileIconId", () => {
	it("matches exact filenames", () => {
		expect(resolveFileIconId("package.json")).toBe("npm");
		expect(resolveFileIconId("pnpm-lock.yaml")).toBe("pnpm");
		expect(resolveFileIconId("Dockerfile")).toBe("docker");
		expect(resolveFileIconId(".gitignore")).toBe("git");
		expect(resolveFileIconId("LICENSE")).toBe("license");
	});

	it("matches compound patterns", () => {
		expect(resolveFileIconId("index.d.ts")).toBe("dts");
		expect(resolveFileIconId("types.d.mts")).toBe("dts");
		expect(resolveFileIconId(".env")).toBe("gear");
		expect(resolveFileIconId(".env.local")).toBe("gear");
		expect(resolveFileIconId("Dockerfile.prod")).toBe("docker");
		expect(resolveFileIconId("tsconfig.app.json")).toBe("tsconfig");
		expect(resolveFileIconId("vite.config.ts")).toBe("vite");
		expect(resolveFileIconId("vitest.config.ts")).toBe("vitest");
		expect(resolveFileIconId("eslint.config.mjs")).toBe("eslint");
	});

	it("matches standard extensions case-insensitively", () => {
		expect(resolveFileIconId("App.tsx")).toBe("reactts");
		expect(resolveFileIconId("main.ts")).toBe("ts");
		expect(resolveFileIconId("script.PY")).toBe("python");
		expect(resolveFileIconId("server.go")).toBe("go");
		expect(resolveFileIconId("lib.rs")).toBe("rust");
		expect(resolveFileIconId("README.MD")).toBe("markdown");
		expect(resolveFileIconId("logo.png")).toBe("image");
		expect(resolveFileIconId("archive.tar.gz")).toBe("zip");
	});

	it("extracts basename from slash and backslash paths", () => {
		expect(resolveFileIconId("packages/web/src/App.tsx")).toBe("reactts");
		expect(resolveFileIconId("src\\utils\\helper.ts")).toBe("ts");
	});

	it("returns null for unknown or extensionless files", () => {
		expect(resolveFileIconId("unknownfile")).toBeNull();
		expect(resolveFileIconId("data.unknownext")).toBeNull();
		expect(resolveFileIconId(".hiddenfile")).toBeNull();
		expect(resolveFileIconId("")).toBeNull();
	});
});
