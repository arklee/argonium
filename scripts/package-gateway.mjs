// Light archives use an existing runtime. Offline archives carry Bun and both search tools.
// The registry tarball is private and intended for local installation tests only.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildWeb, root, version } from "./build.mjs";
import { bundleGateway } from "./bundle-gateway.mjs";
import { installBun, installSearchTools } from "./desktop-bun.mjs";
import assets from "./runtime-assets.json" with { type: "json" };

const args = process.argv.slice(2);
if (args.some((a) => !["--skip-web", "--offline", "--registry", "--aot"].includes(a) && !a.startsWith("--target=")))
	throw new Error("Unknown Gateway packaging option");
const aot = args.includes("--aot");
const offline = args.includes("--offline") || aot;
const registry = args.includes("--registry");
const host = `${process.platform}-${process.arch}`;
const target = args.find((a) => a.startsWith("--target="))?.slice(9) ?? host;
if (aot && target !== host) throw new Error("AOT requires a build on the target platform.");
if ((offline && registry) || !Object.hasOwn(assets, target))
	throw new Error("Use a supported target and at most one of --registry and --offline.");
const [platform, arch] = target.split("-");
const dist = join(root, "dist");
const name = `argonium-gateway-${version}-${aot ? "aot-" : offline ? "offline-" : registry ? "registry-" : ""}${target}`;
const out = join(dist, name);
buildWeb(args.includes("--skip-web"));
rmSync(out, { recursive: true, force: true });
bundleGateway(root, out, { platform, arch, registry, aot });
mkdirSync(join(out, "bin"), { recursive: true });
cpSync(join(root, "packages/web/dist"), join(out, "web/dist"), { recursive: true });

if (registry) {
	const installedVersion = (pkg) =>
		JSON.parse(readFileSync(join(root, "node_modules", pkg, "package.json"), "utf8")).version;
	const manifest = {
		name: "@argonium/gateway",
		version,
		private: true,
		type: "module",
		engines: { bun: ">=1.5.0" },
		os: [platform],
		cpu: [arch],
		bin: { argonium: "bin/argonium.mjs" },
		dependencies: {
			"quickjs-wasi": installedVersion("quickjs-wasi"),
		},
	};
	writeFileSync(join(out, "package.json"), JSON.stringify(manifest, null, 2));
	writeFileSync(join(out, "bin/argonium.mjs"), '#!/usr/bin/env bun\nimport "../gateway/gateway.mjs";\n', {
		mode: 0o755,
	});
	const dest = join(dist, `${name}.tgz`);
	execFileSync(process.execPath, ["pm", "pack", "--filename", dest, "--ignore-scripts"], { cwd: out });
	console.log("Local registry package", dest);
} else {
	if (offline) {
		if (!aot) installBun(out, target);
		installSearchTools(out, target);
	}
	if (!aot) {
		const shell = [
			"#!/bin/sh",
			'entry=$(readlink -f "$0" 2>/dev/null || printf "%s" "$0")',
			// biome-ignore lint/suspicious/noTemplateCurlyInString: POSIX shell parameter expansion.
			'base=$(CDPATH= cd -P "${entry%/*}/.." && pwd) || exit 1',
			...(offline
				? [
						'export ARGONIUM_BUNDLED_TOOLS="$base/tools"',
						'exec "$base/bin/bun" --no-env-file --no-install "--config=$base/bunfig.toml" "$base/gateway/gateway.mjs" "$@"',
					]
				: ['exec bun --no-env-file --no-install "$base/gateway/gateway.mjs" "$@"']),
			"",
		];
		writeFileSync(join(out, "bin/argonium"), shell.join("\n"));
		chmodSync(join(out, "bin/argonium"), 0o755);
		const cmd = [
			"@echo off",
			"setlocal",
			...(offline
				? [
						'set "ARGONIUM_BUNDLED_TOOLS=%~dp0..\\tools"',
						'"%~dp0..\\bun.exe" --no-env-file --no-install "--config=%~dp0..\\bunfig.toml" "%~dp0..\\gateway\\gateway.mjs" %*',
					]
				: ['bun --no-env-file --no-install "%~dp0..\\gateway\\gateway.mjs" %*']),
			"",
		];
		writeFileSync(join(out, "bin/argonium.cmd"), cmd.join("\r\n"));
	}
	writeFileSync(
		join(out, "README.txt"),
		[
			`Argonium gateway ${version} (${target})`,
			offline
				? "Includes Bun, rg and fd. Keep the directory together."
				: "Needs Bun 1.5.0 or newer. Supply ripgrep and fd separately.",
			aot ? "Experimental native build. Use bin/argonium.exe on Windows." : "Use bin/argonium.cmd on Windows.",
			"  bin/argonium            start the gateway (127.0.0.1:7979)",
			"  bin/argonium pair       print a one-time code for a client",
			"  bin/argonium devices    list paired devices; revoke <id> removes one",
			"Data defaults to ~/.argonium (ARGONIUM_HOME). Configure ARGONIUM_HOST and ARGONIUM_PORT as needed.",
			"",
		].join("\n"),
	);
	const tarFlags = process.platform === "darwin" ? ["--no-xattrs", "--no-mac-metadata"] : [];
	execFileSync("tar", [...tarFlags, "-czf", `${name}.tar.gz`, name], {
		cwd: dist,
		stdio: "inherit",
		env: { ...process.env, COPYFILE_DISABLE: "1" },
	});
	console.log(`Built dist/${name}.tar.gz`);
}
