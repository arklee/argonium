import { createHash } from "node:crypto";
import { statSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");

function port(value, name) {
	if (!/^\d+$/.test(value) || Number(value) < 1 || Number(value) > 65535) {
		throw new Error(`${name} must be a port between 1 and 65535`);
	}
	return String(Number(value));
}

// Keep repeated launches of the same linked worktree on the same profile and ports.
export function devEnv(env = process.env, base = root) {
	const linked = statSync(join(base, ".git"), { throwIfNoEntry: false })?.isFile();
	const id = linked ? createHash("sha256").update(base).digest("hex").slice(0, 10) : "";
	const offset = linked ? (Number.parseInt(id, 16) % 10000) * 2 : 0;
	const gateway = port(env.ARGONIUM_PORT ?? (linked ? 20000 + offset : 7980), "ARGONIUM_PORT");
	const web = port(env.ARGONIUM_WEB_PORT ?? (linked ? 20001 + offset : 5173), "ARGONIUM_WEB_PORT");
	if (gateway === web) throw new Error("ARGONIUM_PORT and ARGONIUM_WEB_PORT must differ");
	return {
		ARGONIUM_HOME: resolve(base, env.ARGONIUM_HOME ?? join(homedir(), id ? `.argonium-dev-${id}` : ".argonium-dev")),
		ARGONIUM_PORT: gateway,
		ARGONIUM_WEB_PORT: web,
		ARGONIUM_ALLOWED_ORIGINS: env.ARGONIUM_ALLOWED_ORIGINS ?? `http://localhost:${web},http://127.0.0.1:${web}`,
	};
}
