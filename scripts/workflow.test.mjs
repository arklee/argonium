import { afterEach, test } from "bun:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { root, version } from "./build.mjs";
import { devEnv } from "./dev-env.mjs";
import { checksums, expected, removeArchiveStage, targets, validateTag } from "./release.mjs";

const cleanup = [];
afterEach(() => {
	for (const fn of cleanup.splice(0).reverse()) fn();
});
function fixture() {
	const dir = mkdtempSync(join(tmpdir(), "argonium-workflow-"));
	cleanup.push(() => rmSync(dir, { recursive: true, force: true, maxRetries: 3 }));
	return dir;
}

test("archive cleanup retries temporary Windows locks and still reports failures", () => {
	const stage = fixture();
	writeFileSync(join(stage, "bun.exe"), "test");
	const delays = [];
	const locked = Object.assign(new Error("locked"), { code: "EBUSY" });
	const pause = (ms) => delays.push(ms);
	removeArchiveStage(
		stage,
		(path, options) => {
			assert.equal(path, stage);
			if (delays.length < 2) throw locked;
			rmSync(path, options);
		},
		pause,
	);
	assert.deepEqual(delays, [100, 200]);
	assert(!existsSync(stage));

	const fail = (error) => () => {
		throw error;
	};
	delays.length = 0;
	assert.throws(() => removeArchiveStage(stage, fail(locked), pause), locked);
	assert.equal(delays.length, 6);
	const failure = Object.assign(new Error("I/O error"), { code: "EIO" });
	assert.throws(() => removeArchiveStage(stage, fail(failure), pause), failure);
	assert.equal(delays.length, 6);
});

test("dev profiles separate linked worktrees and respect explicit settings", () => {
	const dir = fixture();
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

test("busy dev ports fail before a gateway profile is created", async () => {
	const profile = join(fixture(), "profile");
	const web = await listen();
	const gateway = await listen();
	cleanup.push(() => web.close());
	cleanup.push(() => gateway.close());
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

function profileFixture() {
	const dir = fixture();
	const web = join(dir, "packages/web/dist");
	mkdirSync(web, { recursive: true });
	mkdirSync(join(dir, "scripts"));
	for (const name of ["build.mjs", "features.ts", "verify-profile.mjs"])
		copyFileSync(join(root, "scripts", name), join(dir, "scripts", name));
	writeFileSync(join(dir, "package.json"), "{}");
	function index(profile, withWorker) {
		const worker = withWorker === undefined ? "" : `<meta name="argonium-with-worker" content="${withWorker}">`;
		writeFileSync(join(web, "index.html"), `<meta name="argonium-profile" content="${profile}">${worker}`);
	}
	function run(args, execution, experimental) {
		const env = { ...process.env };
		delete env.ARGONIUM_EXPERIMENTAL;
		delete env.ARGONIUM_EXECUTION;
		if (experimental !== undefined) env.ARGONIUM_EXPERIMENTAL = experimental;
		if (execution !== undefined) env.ARGONIUM_EXECUTION = execution;
		return spawnSync(process.execPath, ["--no-env-file", ...args], { cwd: dir, env, encoding: "utf8" });
	}
	return { dir, web, index, run };
}

test("skip-web requires matching experimental and Worker settings, including for legacy assets", () => {
	const { index, run } = profileFixture();
	const check = ["-e", 'import {buildWeb} from "./scripts/build.mjs"; buildWeb(true)'];
	index("stable");
	assert.match(run(check).stderr, /Web build profile mismatch.*argonium-with-worker/);
	for (const profile of ["stable", "experimental"]) {
		const flag = profile === "experimental" ? "1" : undefined;
		for (const worker of [false, true]) {
			index(profile, worker);
			for (const mode of [undefined, "inline", "worker", "chord"]) {
				const result = run(check, mode, flag);
				if ((mode === "worker" || mode === "chord") === worker) assert.equal(result.status, 0, result.stderr);
				else assert.match(result.stderr, /Web build profile mismatch.*argonium-with-worker/);
			}
			assert.match(
				run(check, worker ? "worker" : "inline", flag ? "0" : "1").stderr,
				/profile mismatch.*argonium-profile/,
			);
		}
	}
});

test("profile verification checks lazy Web sync contracts and the private Gateway boundary", () => {
	const { dir, web, index, run } = profileFixture();
	const desktop = join(dir, "packages/desktop-tauri");
	const runtime = join(desktop, "src-tauri/runtime/gateway");
	const lazy = join(web, "assets/lazy");
	for (const path of [lazy, runtime, join(desktop, "dist/web")]) mkdirSync(path, { recursive: true });
	writeFileSync(join(desktop, "dist/web/host.js"), "");
	const gateway = join(runtime, "gateway.mjs");
	const entry = join(web, "assets/index.js");
	const chunk = join(lazy, "sync.js");
	const verify = (mode) => run(["scripts/verify-profile.mjs"], mode);
	const internal = "argonium.execution argonium.delivery";
	const development = "argonium.sync.development";
	const shared = "argonium.sync.shared";
	const contracts = `${internal} ${development} ${shared} workers.status workers.retry Usage: argonium workers`;
	index("stable", true);
	writeFileSync(entry, development);
	writeFileSync(chunk, shared);
	writeFileSync(gateway, contracts);
	const worker = verify("worker");
	assert.equal(worker.status, 0, worker.stderr);
	writeFileSync(gateway, `${internal} ${development}`);
	assert.match(verify("chord").stderr, /Gateway .*argonium\.sync\.shared/);
	writeFileSync(gateway, `${development} ${shared}`);
	assert.match(verify("worker").stderr, /Gateway .*argonium\.execution/);
	writeFileSync(gateway, contracts);
	writeFileSync(chunk, "");
	assert.match(verify("worker").stderr, /Web .*argonium\.sync\.shared/);
	writeFileSync(chunk, `${shared} ${internal}`);
	assert.match(verify("worker").stderr, /Web .*argonium\.execution/);

	index("stable", false);
	writeFileSync(gateway, "");
	writeFileSync(entry, "");
	writeFileSync(chunk, shared);
	assert.match(verify().stderr, /Web .*argonium\.sync\.shared/);
	writeFileSync(chunk, "");
	const stable = verify();
	assert.equal(stable.status, 0, stable.stderr);
	writeFileSync(gateway, "workers.retry");
	assert.match(verify().stderr, /Gateway .*workers\.retry/);
});

test("cleanup is scoped, can be previewed, and refuses linked output folders", () => {
	const dir = fixture();
	mkdirSync(join(dir, "scripts"));
	for (const name of ["clean.mjs", "build.mjs", "features.ts"])
		copyFileSync(join(root, "scripts", name), join(dir, "scripts", name));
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

test("release tags must identify the version being built", () => {
	validateTag(`v${version}`);
	for (const tag of [version, "v999.999.999", "vlatest", `v${version}-other`]) assert.throws(() => validateTag(tag));
});

test("release inventory covers every variant and hashes only the exact expected set", async () => {
	const names = targets.flatMap(expected);
	assert.equal(new Set(names).size, 24);
	const dir = fixture();
	for (const name of names) writeFileSync(join(dir, name), "abc");
	const first = join(dir, names[0]);
	rmSync(first);
	await assert.rejects(checksums(dir, names));
	writeFileSync(first, "");
	await assert.rejects(checksums(dir, names));
	writeFileSync(first, "abc");
	const extra = join(dir, "unexpected");
	writeFileSync(extra, "abc");
	await assert.rejects(checksums(dir, names));
	rmSync(extra);
	await checksums(dir, names);
	const expectedLines = names
		.sort()
		.map((name) => `ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad  ${name}`);
	assert.equal(readFileSync(join(dir, "SHA256SUMS"), "utf8"), `${expectedLines.join("\n")}\n`);
});
