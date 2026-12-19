import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");
export const staging = join(root, ".build.noindex");
export const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const webDist = join(root, "packages/web/dist");

export function buildWeb(skip = false) {
	if (!skip) execFileSync(process.execPath, ["--no-env-file", "run", "build:web"], { cwd: root, stdio: "inherit" });
	if (!existsSync(join(webDist, "index.html"))) throw new Error("Missing Web build. Run bun run build first.");
}
