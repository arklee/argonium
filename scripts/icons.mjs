// Run with bun scripts/icons.mjs after editing packages/web/public/favicon.svg.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packages = resolve(import.meta.dirname, "../packages");
const desktop = join(packages, "desktop-tauri");
const web = join(packages, "web/public");
const icons = join(desktop, "src-tauri/icons");
const mobile = join(packages, "mobile/assets");
const cli = createRequire(join(desktop, "package.json")).resolve("@tauri-apps/cli/tauri.js");
const source = readFileSync(join(web, "favicon.svg"), "utf8");
const tmp = mkdtempSync(join(tmpdir(), "argonium-icons-"));

function render(name, svg, ...options) {
	const input = join(tmp, `${name}.svg`);
	const out = join(tmp, name);
	writeFileSync(input, svg);
	execFileSync(process.execPath, [cli, "icon", input, "-o", out, ...options]);
	return out;
}

// Share the favicon's paths, but give small status symbols more space than the app mark.
const paths = source.match(/<g id="mark"[^>]*>([\s\S]+?)<\/g>/)?.[1];
if (!paths) throw new Error("Missing #mark in favicon.svg");
function artwork(kind, background, ink) {
	const dock = kind === "dock";
	const tray = !background;
	const scale = { dock: 0.74, desktop: 0.78, mobile: 0.74, template: 1, tray: 1.25 }[kind];
	let tile = "";
	if (kind === "mobile") {
		// Phone launchers apply their own corner mask.
		tile = `<rect width="100" height="100" fill="${background}"/>`;
	} else if (!tray) {
		if (dock) {
			tile = `<defs><filter id="shadow"><feGaussianBlur stdDeviation="2.1"/></filter></defs>
				<rect width="100" height="100" y="1.6" opacity=".2" rx="23" filter="url(#shadow)"/>`;
		}
		tile += `<rect x=".6" y=".6" width="98.8" height="98.8" rx="${dock ? 23 : 25}"
			fill="${background}" stroke="${ink}" stroke-opacity=".1" stroke-width="1.2"/>`;
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="${dock ? "-12 -12 124 124" : "0 0 100 100"}">
		${tile}
		<g fill="${ink}" transform="translate(50 50) scale(${scale}) translate(-50 -49)">
			${tray ? paths.replace('opacity=".65"', "") : paths}
		</g>
	</svg>`;
}

function png(name, svg, size, destination) {
	const out = render(name, svg, "-p", String(size));
	copyFileSync(join(out, `${size}x${size}.png`), destination);
}

try {
	mkdirSync(mobile, { recursive: true });
	const light = ["#ffffff", "#1c1c1a"];
	const dark = ["#1d1d1f", "#f2f2f0"];
	const base = render("desktop", artwork("desktop", ...light));
	for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.ico"]) {
		copyFileSync(join(base, name), join(icons, name));
	}
	const dock = render("dock", artwork("dock", ...light));
	copyFileSync(join(dock, "icon.icns"), join(icons, "icon.icns"));
	for (const [suffix, palette] of [
		["", light],
		["-dark", dark],
	]) {
		png(`mobile${suffix}`, artwork("mobile", ...palette), 1024, join(mobile, `icon${suffix}.png`));
	}
	if (process.platform === "darwin") {
		const iconPkg = join(tmp, "AppIcon.icon");
		const assetsDir = join(iconPkg, "Assets");
		const actoolOut = join(tmp, "actool-out");
		mkdirSync(assetsDir, { recursive: true });
		mkdirSync(actoolOut, { recursive: true });
		const markSvg = (ink) =>
			`<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 100 100"><g fill="${ink}" transform="translate(50 50) scale(0.74) translate(-50 -49)">${paths}</g></svg>`;
		writeFileSync(join(assetsDir, "mark-light.svg"), markSvg(light[1]));
		writeFileSync(join(assetsDir, "mark-dark.svg"), markSvg(dark[1]));
		writeFileSync(
			join(iconPkg, "icon.json"),
			JSON.stringify(
				{
					"fill-specializations": [
						{ value: { solid: "srgb:1.00000,1.00000,1.00000,1.00000" } },
						{ appearance: "dark", value: { solid: "srgb:0.11373,0.11373,0.12157,1.00000" } },
					],
					groups: [
						{
							layers: [
								{
									name: "mark-light",
									"image-name": "mark-light.svg",
									"hidden-specializations": [
										{ appearance: "dark", value: true },
										{ appearance: "tinted", value: true },
									],
								},
								{
									name: "mark-dark",
									"image-name": "mark-dark.svg",
									hidden: true,
									"hidden-specializations": [
										{ appearance: "dark", value: false },
										{ appearance: "tinted", value: false },
									],
								},
							],
							specular: true,
							shadow: { kind: "neutral", opacity: 0.5 },
						},
					],
					"supported-platforms": { squares: ["macOS"] },
				},
				null,
				2,
			),
		);
		execFileSync(
			"xcrun",
			[
				"actool",
				iconPkg,
				"--compile",
				actoolOut,
				"--output-format",
				"human-readable-text",
				"--notices",
				"--warnings",
				"--errors",
				"--output-partial-info-plist",
				join(tmp, "partial.plist"),
				"--app-icon",
				"AppIcon",
				"--include-all-app-icons",
				"--enable-on-demand-resources",
				"NO",
				"--target-device",
				"mac",
				"--minimum-deployment-target",
				"13.0",
				"--platform",
				"macosx",
			],
			{ stdio: "inherit" },
		);
		copyFileSync(join(actoolOut, "Assets.car"), join(icons, "Assets.car"));
	}
	png("touch", artwork("mobile", ...light), 180, join(web, "apple-touch-icon.png"));
	png("template", artwork("template", null, "#000"), 44, join(icons, "tray-template.png"));
	for (const color of ["black", "white"]) {
		png(`tray-${color}`, artwork("tray", null, color), 32, join(icons, `tray-${color}.png`));
	}
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
