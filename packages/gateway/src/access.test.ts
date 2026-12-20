import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { accessTo, roleOf } from "./access.ts";
import { DeviceStore, OWNER_ID } from "./devices.ts";

const lookup = {
	deviceUser: (id: string) => ({ mine: "u1", theirs: OWNER_ID })[id],
};
const member = { id: "u1", name: "Mia", createdAt: 0, projects: ["/srv/a"] };
const admin = { id: "u2", name: "Ada", createdAt: 0, admin: true };

const creator = { ...admin, id: OWNER_ID };

test("members use the shared transcript API, including inside their assigned projects", () => {
	expect(roleOf(creator)).toBe("owner");
	expect(roleOf(admin)).toBe("admin");
	expect(roleOf(member)).toBe("member");
	for (const method of [
		"sessions.list",
		"sessions.open",
		"sessions.attach",
		"sessions.create",
		"sessions.prompt",
		"sessions.setPermissionMode",
		"sessions.undoEdits",
		"interactions.respond",
		"extensions.call",
		"terminal.attach",
		"terminal.create",
		"fs.readFile",
		"fs.downloadFile",
		"fs.search",
		"git.diff",
		"files.upload",
		"sessions.permissionRules",
		"sessions.jobLog",
		"sessions.setShared",
		"projects.list",
	] as const) {
		const params = { sessionId: "a", cwd: "/srv/a", path: "/srv/a/file" };
		expect(accessTo(member, method, params, lookup).allow, method).toBe(false);
		expect(accessTo(admin, method, params, lookup).allow, method).toBe(true);
	}
	expect(accessTo(member, "collaboration.read", { sessionId: "a" }, lookup).allow).toBe(true);
	expect(accessTo(undefined, "users.list", {}, lookup).allow).toBe(false);
});

test("only the creator manages identities, gateway policy, and provider credentials", () => {
	for (const method of [
		"git.write",
		"users.update",
		"users.remove",
		"settings.update",
		"providers.add",
		"settings.prompt.get",
		"settings.prompt.save",
		"auth.login",
		"plugins.enable",
		"plugins.change",
		"plugins.list",
		"providers.accountUsage",
		"providers.checkin",
		"accounts.add",
		"accounts.remove",
		"aiServices.save",
		"skydive.offer",
		"browser.status",
		"browser.launch",
		"browser.stop",
	] as const) {
		expect(accessTo(creator, method, {}, lookup).allow).toBe(true);
		for (const person of [admin, member]) expect(accessTo(person, method, {}, lookup).allow).toBe(false);
	}
	for (const person of [admin, member]) {
		expect(accessTo(person, "devices.createPairing", { newUser: { name: "Eve" } }, lookup).allow).toBe(false);
		expect(accessTo(person, "devices.createPairing", { userId: OWNER_ID }, lookup).allow).toBe(false);
		expect(accessTo(person, "devices.createPairing", {}, lookup).allow).toBe(true);
		expect(accessTo(person, "users.rename", { userId: person.id }, lookup).allow).toBe(true);
		expect(accessTo(person, "users.rename", { userId: OWNER_ID }, lookup).allow).toBe(false);
		expect(accessTo(person, "devices.revoke", { deviceId: "theirs" }, lookup).allow).toBe(false);
	}
	expect(accessTo(member, "devices.revoke", { deviceId: "mine" }, lookup).allow).toBe(true);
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
	const old = devices.createPairing("Old", { userId: mia.id });
	expect(devices.removeUser(mia.id)).toBe(true);
	expect(devices.redeem(old.code)).toBeUndefined();
	expect(devices.users.update(OWNER_ID, { admin: false })).toBe(false);
	expect(devices.list()).toHaveLength(0);
});

test("administrators can approve project access, but only creators can change gateway grants", () => {
	for (const [scope, decision] of [
		["session", "allow_session"],
		["project", "allow_project"],
		["gateway", "allow_always"],
	]) {
		for (const person of [member, admin, creator]) {
			const ok = person === creator || (person === admin && scope !== "gateway");
			expect(accessTo(person, "interactions.respond", { response: { decision } }, lookup).allow).toBe(ok);
			expect(accessTo(person, "sessions.revokePermission", { scope }, lookup).allow).toBe(ok);
		}
	}
});
