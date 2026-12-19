// Run with node scripts/icons.mjs after editing packages/web/public/favicon.svg.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const packages = resolve(import.meta.dirname, "../packages");
const desktop = join(packages, "desktop-tauri");
const web = join(packages, "web/public");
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

try {
	// Leave room around the tile in the Dock. Other desktops use the full canvas.
	const mac = source.replace('viewBox="0 0 100 100"', 'viewBox="-12 -12 124 124"').replace(
		"</defs>",
		`<filter id="shadow" x="-20%" y="-20%" width="140%" height="140%"><feGaussianBlur stdDeviation="2.1"/></filter>
	</defs>
	<rect width="100" height="100" y="1.6" opacity=".23" rx="22" filter="url(#shadow)"/>`,
	);
	// iOS masks the corners itself.
	const touch = source.replace('rx="22"', 'rx="0"').replace(/<rect [^>]*stroke="url\(#rim\)"[^>]*\/>/, "");
	const base = render("desktop", source);
	const dock = render("dock", mac);
	const ios = render("touch", touch, "-p", "180");
	const icons = join(desktop, "src-tauri/icons");
	for (const name of ["32x32.png", "128x128.png", "128x128@2x.png", "icon.png", "icon.ico"]) {
		copyFileSync(join(base, name), join(icons, name));
	}
	copyFileSync(join(dock, "icon.icns"), join(icons, "icon.icns"));
	copyFileSync(join(ios, "180x180.png"), join(web, "apple-touch-icon.png"));
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
