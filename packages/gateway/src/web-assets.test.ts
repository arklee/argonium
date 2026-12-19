import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, gzipSync } from "node:zlib";
import { afterAll, beforeAll, expect, test } from "vitest";
import { serveWeb } from "../../server/web-assets.ts";

const root = mkdtempSync(join(tmpdir(), "argonium-web-"));
const script = Buffer.from("console.log('你好');\n".repeat(400));
const br = brotliCompressSync(script);
const gzip = gzipSync(script);
const server = createServer((req, res) => void serveWeb(root, req.url!, req, res));
beforeAll(async () => {
	mkdirSync(join(root, "assets"));
	writeFileSync(join(root, "index.html"), "app shell");
	writeFileSync(join(root, "assets/main.js"), script);
	writeFileSync(join(root, "assets/main.js.br"), br);
	writeFileSync(join(root, "assets/main.js.gz"), gzip);
	writeFileSync(join(root, "assets/plain.css"), "body{}");
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
});
afterAll(() => {
	server.close();
	rmSync(root, { recursive: true, force: true });
});

// node:http returns the raw bytes, without fetch's automatic decompression.
function get(encoding: string, path = "/assets/main.js", method = "GET") {
	const address = server.address();
	if (!address || typeof address === "string") throw new Error("No test server");
	return new Promise<{ status: number; headers: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
		const req = request(
			{ host: "127.0.0.1", port: address.port, path, method, headers: { "Accept-Encoding": encoding } },
			(res) => {
				const chunks: Buffer[] = [];
				res.on("data", (part) => chunks.push(part));
				res.on("error", reject);
				res.on("end", () => resolve({ status: res.statusCode!, headers: res.headers, body: Buffer.concat(chunks) }));
			},
		);
		req.on("error", reject);
		req.end();
	});
}

test("gateway and relay negotiate only acceptable representations with the original MIME and cache policy", async () => {
	for (const [accept, encoding, body] of [
		["gzip, br", "br", br],
		["br;q=0.2, GZIP;q=0.8", "gzip", gzip],
		["br;q=0, *", "gzip", gzip],
		["br;q=0, gzip;q=0", undefined, script],
		["identity, br;q=0.5", undefined, script],
		["", undefined, script],
	] as const) {
		const res = await get(accept);
		expect(res.status).toBe(200);
		expect(res.headers["content-encoding"]).toBe(encoding);
		expect(res.headers.vary).toBe("Accept-Encoding");
		expect(res.headers["content-type"]).toMatch(/^text\/javascript/);
		expect(res.headers["cache-control"]).toContain("immutable");
		expect(res.body.equals(body)).toBe(true);
	}
});

test("HEAD has no body and missing variants fall back to identity or 406", async () => {
	const head = await get("br", "/assets/main.js", "HEAD");
	expect(head.headers["content-encoding"]).toBe("br");
	expect(head.headers["content-length"]).toBe(String(br.length));
	expect(head.body.length).toBe(0);
	expect((await get("gzip, br", "/assets/plain.css")).body.toString()).toBe("body{}");
	expect((await get("*;q=0", "/assets/plain.css")).status).toBe(406);
	const shell = await get("br", "/some/route");
	expect(shell.headers["cache-control"]).toBe("no-store");
	expect(shell.body.toString()).toBe("app shell");
});
