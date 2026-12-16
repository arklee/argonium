import { expect, it, vi } from "vitest";
import { reportError } from "./report-error.ts";

function setup() {
	const host = { notify: vi.fn() };
	const scope = new AbortController();
	const t = (key: string) => `translated:${key}`;
	const reject = (error: unknown, offline?: "notifications.connectToSend") =>
		Promise.reject(error).catch((reason) => reportError(host, t, scope, reason, offline));
	return { host, scope, reject };
}

it.each([
	["offline", "error", "gui.errors.offline"],
	["syncing", "error", "gui.errors.syncing"],
	["forbidden", "error", "gui.errors.forbidden"],
	["unavailable", "error", "gui.errors.unavailable"],
	["unknown_outcome", "warning", "extensionFrame.resultUnknown"],
	["failed", "error", "chat.requestFailed"],
	["invalid", "error", "chat.requestFailed"],
	["unexpected", "error", "chat.requestFailed"],
])("translates %s instead of showing the raw code", async (code, level, key) => {
	const { host, reject } = setup();
	await reject(Object.assign(new Error(code), { code }));
	expect(host.notify.mock.calls).toEqual([[level, `translated:${key}`]]);
});

it("uses the send-specific offline hint for Goal", async () => {
	const { host, reject } = setup();
	await reject({ code: "offline" }, "notifications.connectToSend");
	expect(host.notify.mock.calls).toEqual([["error", "translated:notifications.connectToSend"]]);
});

it("preserves a backend failure message but not empty or unrelated errors", async () => {
	const { host, reject } = setup();
	await reject(Object.assign(new Error("Backend detail"), { code: "failed" }));
	await reject({ code: "failed", message: "Extension detail" });
	await reject(Object.assign(new Error(""), { code: "failed" }));
	await reject(new Error("Unexpected detail"));
	await reject(null);
	expect(host.notify.mock.calls).toEqual([
		["error", "Backend detail"],
		["error", "Extension detail"],
		["error", "translated:chat.requestFailed"],
		["error", "translated:chat.requestFailed"],
		["error", "translated:chat.requestFailed"],
	]);
});

it("silences stale and aborted operations, including late warnings", async () => {
	const { host, scope, reject } = setup();
	await reject({ code: "stale" });
	const late = reject({ code: "unknown_outcome" });
	scope.abort();
	await late;
	await reject({ code: "offline" });
	expect(host.notify).not.toHaveBeenCalled();
});
