import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const root = resolve(import.meta.dirname, "..");
export const staging = join(root, ".build.noindex");
export const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
export const webDist = join(root, "packages/web/dist");

// Windows cannot spawn npm.cmd directly. Use the same npm CLI as the parent script.
export function buildWeb(skip = false) {
	if (!skip) {
		const npm = process.env.npm_execpath;
		const args = ["run", "build", "-w", "@argonium/web"];
		execFileSync(npm ? process.execPath : "npm", npm ? [npm, ...args] : args, { cwd: root, stdio: "inherit" });
	}
	if (!existsSync(join(webDist, "index.html"))) throw new Error("Missing Web build. Run npm run build first.");
}
