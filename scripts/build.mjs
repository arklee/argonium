import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { profile } from "./features.ts";

export const root = resolve(import.meta.dirname, "..");
export const staging = join(root, ".build.noindex");
export const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const webDist = join(root, "packages/web/dist");

export function buildWeb(skip = false) {
	if (!skip) execFileSync(process.execPath, ["--no-env-file", "run", "build:web"], { cwd: root, stdio: "inherit" });
	if (!existsSync(join(webDist, "index.html"))) throw new Error("Missing Web build. Run bun run build first.");
	// --skip-web reuses the Vite output for every installer and standalone gateway.
	if (!readFileSync(join(webDist, "index.html"), "utf8").includes(`name="argonium-profile" content="${profile}"`))
		throw new Error(`Web build profile mismatch. Rebuild Web for ${profile} before packaging.`);
}
