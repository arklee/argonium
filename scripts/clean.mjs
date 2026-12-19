// Only known build products. Never follow a package or output symlink into another checkout.
import { existsSync, globSync, lstatSync, realpathSync, rmSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { root } from "./build.mjs";

const tauri = "packages/desktop-tauri/src-tauri";
const groups = {
	build: [
		".build.noindex",
		"packages/web/dist",
		"packages/desktop-tauri/dist/web",
		`${tauri}/runtime`,
		`${tauri}/gen`,
		"packages/desktop-windows/bin",
		"packages/desktop-windows/obj",
		`${tauri}/target/{debug,release}/runtime`,
		`${tauri}/target/{debug,release}/{argonium,argonium-client,argonium.exe,argonium-client.exe,argonium.d,argonium.pdb}`,
	],
	dist: [
		"dist/argonium-gateway-*",
		"packages/desktop/dist/Argonium-*.dmg",
		"packages/desktop/dist/Argonium-{linux,win32}-*",
		"packages/desktop-mac/dist/Argonium Native.dmg",
		"packages/desktop-windows/dist/Argonium-win-*.zip",
		"packages/desktop-windows/dist/win-{arm64,x64}",
		`${tauri}/target/{debug,release}/bundle`,
	],
	cache: [
		"packages/desktop-tauri/dist/node-v*.{zip,tar.gz}",
		"packages/desktop-windows/dist/pty-win-*",
		"packages/gateway/dist/mxc-sdk-*.tgz",
		`${tauri}/target/{debug,release}/{build,deps,.fingerprint,incremental,examples}`,
	],
};

const [group = "build", ...args] = process.argv.slice(2);
if ((group !== "all" && !Object.hasOwn(groups, group)) || args.some((arg) => arg !== "--dry-run")) {
	throw new Error("Expected build, dist, cache or all, optionally followed by --dry-run");
}
const patterns = group === "all" ? Object.values(groups).flat() : groups[group];
const paths = globSync(patterns, { cwd: root });
// A profile may not have been created yet. Resolve aliases in its existing ancestors.
function canonical(path) {
	let parent = path;
	while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent);
	return resolve(realpathSync(parent), relative(parent, path));
}
const profile = process.env.ARGONIUM_HOME && canonical(resolve(root, process.env.ARGONIUM_HOME));
for (const path of paths) {
	if (profile) {
		const fromTarget = relative(join(root, path), profile);
		if (fromTarget === "" || (fromTarget !== ".." && !fromTarget.startsWith(`..${sep}`) && !isAbsolute(fromTarget))) {
			throw new Error(`Refusing to clean ARGONIUM_HOME inside ${path}`);
		}
	}
	let current = root;
	for (const part of path.split(sep)) {
		current = join(current, part);
		if (lstatSync(current).isSymbolicLink()) throw new Error(`Refusing to clean a linked path: ${path}`);
	}
}
for (const path of paths) {
	const target = join(root, path);
	if (!existsSync(target)) continue;
	console.log(relative(root, target));
	if (!args.includes("--dry-run")) rmSync(target, { recursive: true, maxRetries: 3 });
}
