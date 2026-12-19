// Vite cleans dist before every build. Keep originals for WebViews and identity requests.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { webDist } from "./build.mjs";

const assets = join(webDist, "assets");
for (const name of readdirSync(assets)) {
	if (!/\.(js|css|svg|json|wasm)$/.test(name)) continue;
	const file = join(assets, name);
	const source = readFileSync(file);
	if (source.length < 4096) continue;
	const br = brotliCompressSync(source, { params: { [constants.BROTLI_PARAM_QUALITY]: 6 } });
	const gzip = gzipSync(source);
	if (br.length < source.length) writeFileSync(`${file}.br`, br);
	if (gzip.length < source.length) writeFileSync(`${file}.gz`, gzip);
}
