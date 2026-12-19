import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { root } from "./build.mjs";
import { devEnv } from "./dev-env.mjs";

function fixture(t) {
	const dir = mkdtempSync(join(tmpdir(), "argonium-workflow-"));
	t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	return dir;
}

test("dev profiles separate linked worktrees and respect explicit settings", (t) => {
	const dir = fixture(t);
	const normal = devEnv({}, dir);
	assert.equal(normal.ARGONIUM_HOME, join(homedir(), ".argonium-dev"));
	assert.equal(normal.ARGONIUM_PORT, "7980");
	writeFileSync(join(dir, ".git"), "gitdir: ../worktree");
	const linked = devEnv({}, dir);
	assert.notEqual(linked.ARGONIUM_HOME, normal.ARGONIUM_HOME);
	assert.notEqual(linked.ARGONIUM_PORT, normal.ARGONIUM_PORT);
	assert.deepEqual(linked, devEnv({}, dir));
	const custom = devEnv({ ARGONIUM_HOME: dir, ARGONIUM_PORT: "8989", ARGONIUM_WEB_PORT: "5555" }, dir);
	assert.equal(custom.ARGONIUM_HOME, dir);
	assert.equal(custom.ARGONIUM_PORT, "8989");
	assert.match(custom.ARGONIUM_ALLOWED_ORIGINS, /127\.0\.0\.1:5555/);
	assert.throws(() => devEnv({ ARGONIUM_PORT: "0" }, dir));
	assert.throws(() => devEnv({ ARGONIUM_PORT: "5000", ARGONIUM_WEB_PORT: "5000" }, dir));
});

async function listen() {
	const server = createServer().listen(0, "127.0.0.1");
	await once(server, "listening");
	return server;
}

test("busy dev ports fail before a gateway profile is created", async (t) => {
	const profile = join(fixture(t), "profile");
	const web = await listen();
	const gateway = await listen();
	t.after(() => web.close());
	t.after(() => gateway.close());
	const env = {
		...process.env,
		ARGONIUM_HOME: profile,
		ARGONIUM_HOST: "127.0.0.1",
		ARGONIUM_PORT: String(gateway.address().port),
		ARGONIUM_WEB_PORT: String(web.address().port),
	};
	for (const expected of [/EADDRINUSE/, /already in use/]) {
		const child = spawn(process.execPath, ["scripts/dev.mjs"], { cwd: root, env, timeout: 15000 });
		let stderr = "";
		child.stderr.on("data", (chunk) => {
			stderr += chunk;
		});
		const [code] = await once(child, "exit");
		assert.equal(code, 1, stderr);
		assert.match(stderr, expected);
		assert.equal(existsSync(profile), false);
		if (gateway.listening) await new Promise((resolve) => gateway.close(resolve));
	}
});

test("cleanup is scoped, can be previewed, and refuses linked output folders", (t) => {
	const dir = fixture(t);
	mkdirSync(join(dir, "scripts"));
	for (const name of ["clean.mjs", "build.mjs"]) copyFileSync(join(root, "scripts", name), join(dir, "scripts", name));
	writeFileSync(join(dir, "package.json"), "{}");
	const app = join(dir, ".build.noindex", "tauri", "Argonium.app");
	const target = join(dir, "packages/desktop-tauri/src-tauri/target/release");
	const binary = join(target, "argonium-client");
	const unrelated = join(target, "argonium-notes.txt");
	const archive = join(dir, "dist", "argonium-gateway-0.1.0-darwin-arm64.tar.gz");
	const other = join(dir, "dist", "notes.txt");
	mkdirSync(app, { recursive: true });
	mkdirSync(join(dir, "dist"));
	mkdirSync(target, { recursive: true });
	for (const file of [archive, other, binary, unrelated]) writeFileSync(file, "keep");
	const run = (...args) => spawnSync(process.execPath, ["scripts/clean.mjs", ...args], { cwd: dir, encoding: "utf8" });
	assert.match(run("build", "--dry-run").stdout, /\.build.noindex/);
	assert.ok(existsSync(app));
	const alias = join(dir, "alias");
	symlinkSync(app, alias, "junction");
	const protectedRun = spawnSync(process.execPath, ["scripts/clean.mjs", "all"], {
		cwd: dir,
		env: { ...process.env, ARGONIUM_HOME: join(alias, "data") },
	});
	assert.notEqual(protectedRun.status, 0);
	assert.ok(existsSync(app) && existsSync(archive));
	assert.equal(run().status, 0);
	assert.ok(!existsSync(app) && existsSync(archive));
	assert.ok(!existsSync(binary) && existsSync(unrelated));
	assert.equal(run("dist").status, 0);
	assert.ok(!existsSync(archive) && existsSync(other));
	symlinkSync(join(dir, "dist"), join(dir, ".build.noindex"), "junction");
	assert.notEqual(run().status, 0);
	assert.ok(existsSync(other));
});
