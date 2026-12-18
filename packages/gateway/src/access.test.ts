import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { accessTo, canWorkIn } from "./access.ts";
import { DeviceStore, OWNER_ID } from "./devices.ts";

const lookup = {
	sessionFolder: (id: string) => ({ a: "/srv/a", b: "/srv/b/sub" })[id],
	terminalFolder: (id: string) => ({ t: "/srv/b" })[id],
	deviceUser: (id: string) => ({ mine: "u1", theirs: "u2" })[id],
};
const member = { id: "u1", name: "Mia", createdAt: 0, projects: ["/srv/a"] };
const admin = { id: "u2", name: "Ada", createdAt: 0, admin: true };

test("a member works in their projects and only looks at the rest", () => {
	expect(canWorkIn(member, "/srv/a/pkg")).toBe(true);
	expect(canWorkIn(member, "/srv/ab")).toBe(false);
	expect(accessTo(member, "sessions.prompt", { sessionId: "a" }, lookup).allow).toBe(true);
	expect(accessTo(member, "sessions.prompt", { sessionId: "b" }, lookup)).toMatchObject({
		allow: false,
		reason: "project",
	});
	expect(accessTo(member, "interactions.respond", { sessionId: "b" }, lookup).allow).toBe(false);
	expect(accessTo(member, "sessions.undoEdits", { sessionId: "a" }, lookup).allow).toBe(true);
	expect(accessTo(member, "sessions.undoEdits", { sessionId: "b" }, lookup).allow).toBe(false);
	expect(accessTo(member, "sessions.attach", { sessionId: "b" }, lookup).allow).toBe(true);
	expect(accessTo(member, "fs.readFile", { path: "/srv/b/x" }, lookup).allow).toBe(true);
	expect(accessTo(member, "fs.writeFile", { path: "/srv/b/x" }, lookup).allow).toBe(false);
	expect(accessTo(member, "fs.rename", { from: "/srv/a/x", to: "/srv/b/x" }, lookup).allow).toBe(false);
	expect(accessTo(member, "sessions.create", { cwd: "/srv/a" }, lookup).allow).toBe(true);
	expect(accessTo(member, "terminal.write", { terminalId: "t" }, lookup).allow).toBe(false);
});

test("settings, providers and people are for administrators", () => {
	for (const method of ["settings.update", "providers.save", "users.update", "users.remove", "auth.login"] as const)
		expect(accessTo(member, method, {}, lookup)).toMatchObject({ allow: false, reason: "admin" });
	expect(accessTo(admin, "users.remove", { userId: "u1" }, lookup).allow).toBe(true);
	expect(accessTo(admin, "sessions.prompt", { sessionId: "b" }, lookup).allow).toBe(true);
	expect(accessTo(member, "users.rename", { userId: "u1" }, lookup).allow).toBe(true);
	expect(accessTo(member, "users.rename", { userId: "u2" }, lookup).allow).toBe(false);
	expect(accessTo(member, "devices.revoke", { deviceId: "mine" }, lookup).allow).toBe(true);
	expect(accessTo(member, "devices.revoke", { deviceId: "theirs" }, lookup).allow).toBe(false);
	expect(accessTo(member, "devices.createPairing", {}, lookup).allow).toBe(true);
	expect(accessTo(member, "devices.createPairing", { newUser: { name: "x", admin: true } }, lookup).allow).toBe(false);
});

test("a pairing makes its person when it is used, and removing them revokes their devices", () => {
	const home = mkdtempSync(join(tmpdir(), "argonium-users-"));
	const devices = new DeviceStore(home);
	expect(devices.users.list()).toMatchObject([{ id: OWNER_ID, admin: true, unnamed: true }]);
	const { code } = devices.createPairing("Phone", { newUser: { name: "Mia", projects: ["/srv/a"] } });
	expect(devices.users.list()).toHaveLength(1);
	const paired = devices.redeem(code)!;
	const mia = devices.users.list()[1]!;
	expect(mia).toMatchObject({ name: "Mia", projects: ["/srv/a"] });
	expect(devices.userOf(paired.device)).toBe(mia.id);
	expect(new DeviceStore(home).users.get(mia.id)?.name).toBe("Mia");
	devices.users.rename(OWNER_ID, "Ada");
	expect(devices.users.get(OWNER_ID)).not.toHaveProperty("unnamed");
	expect(devices.removeUser(OWNER_ID)).toBe(false);
	expect(devices.removeUser(mia.id)).toBe(true);
	expect(devices.list()).toHaveLength(0);
});

test("only administrators can persist permissions across projects", () => {
	const params = { sessionId: "a", response: { decision: "allow_always" } };
	expect(accessTo(member, "interactions.respond", params, lookup).allow).toBe(false);
	expect(accessTo(admin, "interactions.respond", params, lookup).allow).toBe(true);
	expect(
		accessTo(member, "interactions.respond", { ...params, response: { decision: "allow_session" } }, lookup).allow,
	).toBe(true);
});
