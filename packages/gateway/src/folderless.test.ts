import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, test } from "vitest";
import { canRead, policyFor } from "./exec/policy.ts";
import {
	chatRoot,
	checkProjectPath,
	createChatFolder,
	folderInfo,
	removeChatFolder,
	sharedWith,
} from "./folderless.ts";

const scratch = mkdtempSync(join(tmpdir(), "argonium-chat-"));
const home = join(scratch, "gateway");
afterAll(() => rmSync(scratch, { recursive: true, force: true }));

function create() {
	mkdirSync(home, { recursive: true });
	return {
		...createChatFolder(chatRoot(home, undefined, {})),
		conversationId: 1,
		createdAt: 1,
		modifiedAt: 1,
		firstMessage: "",
		messageCount: 0,
	};
}

test("managed chats cannot expose gateway data or become projects or nested chat roots", () => {
	const record = create();
	const sessions = { chat: record };
	expect(canRead(policyFor({ home, mode: "workspace-write", cwd: record.cwd }), join(home, "token"))).toBe(false);
	expect(() => chatRoot(home, "relative", sessions)).toThrow();
	expect(() => chatRoot(home, join(home, "private"), sessions)).toThrow();
	expect(() => chatRoot(home, record.cwd, sessions)).toThrow();
	expect(() => checkProjectPath(join(record.cwd, "nested"), sessions)).toThrow();
	expect(sharedWith({ chat: record, copy: { ...record, archived: true } }, "chat", record.cwd)).toBe(1);
});

test("a file added after preview survives default cleanup", async () => {
	const record = create();
	expect(await folderInfo(record, 0)).toMatchObject({ empty: true });
	const file = join(record.cwd, "keep");
	writeFileSync(file, "content");
	await removeChatFolder(record, false);
	expect(readFileSync(file, "utf8")).toBe("content");
});

test("cleanup refuses a replacement directory even with confirmation", async () => {
	const record = create();
	renameSync(record.cwd, `${record.cwd}-old`);
	mkdirSync(record.cwd);
	await expect(removeChatFolder(record, true)).rejects.toThrow();
	expect(existsSync(record.cwd)).toBe(true);
});

test.skipIf(process.platform === "win32")("preview and cleanup do not follow symlinks", async () => {
	const record = create();
	writeFileSync(join(home, "data"), "keep");
	symlinkSync(home, join(record.cwd, "link"));
	expect(await folderInfo(record, 0)).toMatchObject({ files: 1 });
	await removeChatFolder(record, true);
	expect(readFileSync(join(home, "data"), "utf8")).toBe("keep");
});
